'use client';

import { Permission, useCan } from '@parocare/permissions';
import {
  Alert,
  Button,
  Details,
  Dialog,
  SelectField,
  StatusBadge,
  TextAreaField,
  TextField,
} from '@parocare/ui';
import { useState } from 'react';
import { toast } from 'sonner';

import { useRecord, useWrite, type Data } from '../../records/api';
import { addDays, dayLabel, durationText, timeRange, wallText } from '../../records/clock-text';
import { Loaded } from '../../records/query-state';
import { ACTIONS, type Detail } from './model';

type Evidence = Data<'/api/v1/schedule/visits/{id}/evidence'>;

const toMinute = (time: string) => {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return hour * 60 + minute;
};

/** Minutes between two wall times, or null while either is incomplete. */
function span(startDate: string, start: string, endDate: string, end: string): number | null {
  if (!startDate || !start || !endDate || !end) return null;
  const at = (date: string, time: string) =>
    Date.parse(`${date}T00:00:00Z`) / 60_000 + toMinute(time);
  return at(endDate, end) - at(startDate, start);
}

/** The fields start from the clock records, so the form waits for them. */
function Form({ detail, close }: { detail: Detail; close: () => void }) {
  const evidence = useRecord<Evidence>(`/schedule/visits/${detail.visit.id}/evidence`);
  return (
    <Loaded query={evidence} what="clock records">
      {(data) => <Decision detail={detail} evidence={data} close={close} />}
    </Loaded>
  );
}

function Decision({
  detail,
  evidence,
  close,
}: {
  detail: Detail;
  evidence: Evidence;
  close: () => void;
}) {
  const canCorrect = useCan(Permission.verification.clock.correct);
  const write = useWrite();
  const { visit } = detail;
  const clocked = (type: 'in' | 'out') => evidence.clock.find((item) => item.type === type)?.at;
  const recordedIn = clocked('in');
  const recordedOut = clocked('out');
  const assigned = visit.caregiverId !== null;
  const actions = [
    ...(canCorrect && assigned ? [{ value: 'corrected', label: 'Record the actual times' }] : []),
    ...(recordedIn && recordedOut
      ? [{ value: 'accepted', label: 'Accept the clocked times' }]
      : []),
    // A clock-in by mistake may still be marked not worked by someone who may correct times.
    ...(!recordedIn || canCorrect ? [{ value: 'notWorked', label: 'Not worked' }] : []),
  ];
  const [action, setAction] = useState(actions[0]?.value ?? '');
  const startText =
    recordedIn ??
    `${visit.date} ${String(Math.floor(visit.startMinute / 60)).padStart(2, '0')}:${String(visit.startMinute % 60).padStart(2, '0')}`;
  const [startDate, setStartDate] = useState(startText.slice(0, 10));
  const [start, setStart] = useState(startText.slice(11, 16));
  const [endDate, setEndDate] = useState(
    recordedOut?.slice(0, 10) ?? (visit.endMinute > 1440 ? addDays(visit.date, 1) : visit.date),
  );
  const [end, setEnd] = useState(recordedOut?.slice(11, 16) ?? '');
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const changed = (recorded: string | undefined, date: string, time: string) =>
    Boolean(time) && (!recorded || recorded !== `${date} ${time}`);
  const startChanged = changed(recordedIn, startDate, start);
  const endChanged = changed(recordedOut, endDate, end);
  const minutes = span(startDate, start, endDate, end);
  const scheduled = visit.endMinute - visit.startMinute;
  const longer = minutes !== null && minutes > scheduled ? minutes - scheduled : 0;

  async function save() {
    if (action !== 'accepted' && reason.trim().length < 3) {
      setProblem('Say why, in a few words, so the change can be checked later.');
      return;
    }
    if (action === 'corrected' && (!start || !end)) {
      setProblem('Enter both times');
      return;
    }
    if (action === 'corrected' && minutes !== null && minutes <= 0) {
      setProblem('The end must be after the start.');
      return;
    }
    setProblem(null);
    try {
      await write.mutateAsync({
        method: 'POST',
        path: `/verification/visits/${visit.id}/review`,
        body:
          action === 'corrected'
            ? {
                action,
                reason,
                start: { date: startDate, minute: toMinute(start) },
                end: { date: endDate, minute: toMinute(end) },
                version: visit.version,
              }
            : { action, reason: reason.trim() || 'Accepted as clocked', version: visit.version },
      });
      toast.success('Decision recorded');
      close();
    } catch {
      // Shown below.
    }
  }

  const badge = (isChanged: boolean, recorded: string | undefined) =>
    isChanged ? (
      <StatusBadge tone="warning">Corrected</StatusBadge>
    ) : recorded ? (
      <StatusBadge tone="success">As clocked</StatusBadge>
    ) : null;

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {problem ? <Alert>{problem}</Alert> : null}
      {write.error ? <Alert>{write.error.message}</Alert> : null}
      <Details
        items={[
          ['Scheduled', `${dayLabel(visit.date)} · ${timeRange(visit)}`],
          ['Clocked in', recordedIn ? wallText(recordedIn) : 'No clock-in'],
          ['Clocked out', recordedOut ? wallText(recordedOut) : 'No clock-out'],
          ['Issues', detail.outcome.exceptions.map((item) => item.message).join('. ')],
        ]}
      />
      {!assigned ? (
        <Alert>
          Nobody was assigned to this visit. To record times, first assign the caregiver who did it
          on the schedule.
        </Alert>
      ) : null}
      {actions.length === 0 ? (
        <Alert>You may not record a decision for this visit.</Alert>
      ) : (
        <>
          <SelectField
            label="Decision"
            value={action}
            onChange={(event) => setAction(event.target.value)}
            options={actions}
          />
          {action === 'notWorked' && recordedIn ? (
            <p className="text-muted-foreground">
              The clock-in stays on record as evidence. The visit will count as not worked: no pay
              and no billing.
            </p>
          ) : null}
          {action === 'corrected' ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-2 rounded-md border p-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Start time</span>
                  {badge(startChanged, recordedIn)}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextField
                    label="Start date"
                    type="date"
                    value={startDate}
                    onChange={(event) => setStartDate(event.target.value)}
                  />
                  <TextField
                    label="Actual start"
                    type="time"
                    value={start}
                    onChange={(event) => setStart(event.target.value)}
                  />
                </div>
                {recordedIn && startChanged ? (
                  <p className="text-xs text-muted-foreground">
                    The phone recorded {recordedIn}. That record is kept; this correction is added
                    beside it.
                  </p>
                ) : null}
              </div>
              <div className="flex flex-col gap-2 rounded-md border p-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">End time</span>
                  {badge(endChanged, recordedOut)}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextField
                    label="End date"
                    type="date"
                    value={endDate}
                    onChange={(event) => setEndDate(event.target.value)}
                  />
                  <TextField
                    label="Actual end"
                    type="time"
                    value={end}
                    onChange={(event) => setEnd(event.target.value)}
                  />
                </div>
              </div>
              {minutes !== null && minutes > 0 ? (
                <p className="text-sm">
                  {durationText(minutes)} worked, {durationText(scheduled)} scheduled.
                </p>
              ) : null}
              {longer > 0 ? (
                <Alert>
                  This is {durationText(longer)} longer than scheduled. Pay and the client&apos;s
                  invoice will use these times.
                </Alert>
              ) : null}
            </div>
          ) : null}
          <TextAreaField
            label={action === 'accepted' ? 'Note (optional)' : 'Reason (required)'}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <p className="text-muted-foreground">
            The original clock times stay in the history. This decision is added beside them.
          </p>
        </>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
        {actions.length > 0 ? (
          <Button type="submit" loading={write.isPending}>
            Save decision
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function History({ detail }: { detail: Detail }) {
  if (detail.history.length === 0) {
    return null;
  }
  return (
    <section aria-label="Earlier decisions" className="flex flex-col gap-1">
      <p className="font-medium">Earlier decisions</p>
      <ul className="flex flex-col gap-1">
        {detail.history.map((item) => (
          <li key={`${item.at}${item.reason}`} className="rounded-md border p-2">
            {ACTIONS[item.action]}
            {item.actualStart
              ? `: ${wallText(item.actualStart)} to ${wallText(item.actualEnd)}`
              : ''}{' '}
            · {item.reason} <span className="text-muted-foreground">({wallText(item.at)})</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ReviewDialog({ visitId, label }: { visitId: string; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      title="Review visit"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button size="small" aria-label={`Review ${label}`}>
          Review
        </Button>
      }
    >
      {open ? <Body visitId={visitId} close={() => setOpen(false)} /> : null}
    </Dialog>
  );
}

function Body({ visitId, close }: { visitId: string; close: () => void }) {
  const detail = useRecord<Detail>(`/verification/visits/${visitId}`);
  return (
    <Loaded query={detail}>
      {(data) => (
        <>
          <Form key={data.visit.version + data.history.length} detail={data} close={close} />
          <History detail={data} />
        </>
      )}
    </Loaded>
  );
}
