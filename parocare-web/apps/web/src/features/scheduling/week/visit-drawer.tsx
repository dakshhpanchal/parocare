'use client';

import { Can, Permission, useCan } from '@parocare/permissions';
import { Button, Details, Drawer, StatusBadge } from '@parocare/ui';
import Link from 'next/link';
import { z } from 'zod';

import { toast } from 'sonner';

import { useRecord, useWrite } from '../../records/api';
import {
  dayLabel,
  hoursText,
  minuteOf,
  placeText,
  timeRange,
  wallText,
} from '../../records/clock-text';
import { FormDialog } from '../../records/form-dialog';
import { required } from '../../records/values';
import {
  clientPaused,
  makeOpen,
  TONE_LABELS,
  toneOf,
  withPhoneList,
  type Change,
  type Evidence,
  type Visit,
} from './model';

const reasonSchema = z.object({ reason: required('a reason', 500) });
const cancelSchema = z.object({
  reason: required('a reason', 500),
  scope: z.enum(['this', 'future', 'all']),
});
const callOffSchema = z
  .object({
    reason: required('a reason', 500),
    when: z.enum(['now', 'earlier']),
    date: z.string(),
    time: z.string(),
  })
  .superRefine(({ when, date, time }, context) => {
    if (when === 'earlier' && !date) {
      context.addIssue({ code: 'custom', path: ['date'], message: 'Choose a date' });
    }
    if (when === 'earlier' && !time) {
      context.addIssue({ code: 'custom', path: ['time'], message: 'Choose a time' });
    }
  });
type CallOff = z.infer<typeof callOffSchema>;

const FIELD_LABELS: Record<Change['changes'][number]['field'], string> = {
  date: 'Date',
  time: 'Time',
  caregiver: 'Caregiver',
  service: 'Service',
  location: 'Location',
  instructions: 'Instructions',
};

const tones = {
  assigned: 'info',
  open: 'warning',
  problem: 'error',
  done: 'success',
  cancelled: 'neutral',
} as const;

function Worked({ visit }: { visit: Visit }) {
  const evidence = useRecord<Evidence>(`/schedule/visits/${visit.id}/evidence`);
  if (!evidence.data) {
    return null;
  }
  const { clock, actualMinutes, notes } = evidence.data;
  const at = (type: 'in' | 'out') => clock.find((item) => item.type === type)?.at ?? '';
  const where = (type: 'in' | 'out') =>
    placeText(clock.find((item) => item.type === type)?.location);
  return (
    <>
      <Details
        items={[
          ['Clocked in', wallText(at('in'))],
          ['Where', where('in')],
          ['Clocked out', wallText(at('out'))],
          ['Where', where('out')],
          ['Scheduled', hoursText(visit.scheduledMinutes)],
          ['Actual', actualMinutes === null ? '' : `${actualMinutes} min`],
        ]}
      />
      {notes.length > 0 ? (
        <ul aria-label="Visit notes" className="flex flex-col gap-2">
          {notes.map((note) => (
            <li key={note.id} className="rounded-md border p-3">
              <p className="whitespace-pre-wrap break-words">{note.body}</p>
              <p className="text-xs text-muted-foreground">{wallText(note.at)}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** What was changed once the visit was published, and why. */
function Changes({ visit }: { visit: Visit }) {
  const changes = useRecord<Change[]>(`/schedule/visits/${visit.id}/changes`);
  if (!changes.data?.length) {
    return null;
  }
  return (
    <section aria-labelledby="changes" className="flex flex-col gap-2">
      <h3 id="changes" className="font-medium">
        Changes
      </h3>
      <ul className="flex flex-col gap-2">
        {changes.data.map((entry) => (
          <li key={entry.id} className="rounded-md border p-3">
            <p className="break-words">{entry.reason}</p>
            {entry.changes.map(({ field, before, after }) => (
              <p key={field} className="text-muted-foreground break-words">
                {FIELD_LABELS[field]}: {before ?? 'None'} → {after ?? 'None'}
              </p>
            ))}
            <p className="text-xs text-muted-foreground">
              {wallText(entry.at)}
              {entry.by ? ` by ${entry.by}` : ''}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MakeOpen({ visit }: { visit: Visit }) {
  const write = useWrite();
  const done = 'The visit is open';
  if (visit.published) {
    return (
      <FormDialog
        title="Make open"
        description={`${visit.caregiverName ?? 'The caregiver'} will be taken off this published visit. Check Notifications for any phone follow-up.`}
        trigger={<Button variant="outline">Make open</Button>}
        schema={reasonSchema}
        initial={{ reason: '' }}
        fields={[{ name: 'reason', label: 'Reason', type: 'textarea' }]}
        write={({ reason }) => makeOpen(visit, reason)}
        done={(answer) => withPhoneList(done, answer)}
        submit="Make open"
      />
    );
  }
  return (
    <Button
      variant="outline"
      loading={write.isPending}
      onClick={() =>
        void write
          .mutateAsync(makeOpen(visit, null))
          .then(() => toast.success(done))
          .catch((error: Error) => toast.error(error.message))
      }
    >
      Make open
    </Button>
  );
}

type VisitDrawerProps = {
  visit: Visit;
  today: string;
  onClose: () => void;
  onEdit: (visit: Visit) => void;
  onDuplicate: (visit: Visit) => void;
};

/**
 * Long drives are billed to the client only when the office told them first. This records that.
 */
function ExtraTravel({ visit }: { visit: Visit }) {
  const write = useWrite();
  const agreed = visit.extraTravelAgreed;
  return (
    <Can need={Permission.scheduling.visits.update}>
      <div className="flex flex-col gap-1 rounded-md border p-3">
        <p>
          {agreed
            ? 'The client was told about the longer drive. Travel above normal is billed.'
            : 'If the drive here is longer than normal, tell the client first. Only then is the extra billed.'}
        </p>
        <div>
          <Button
            variant="outline"
            size="small"
            loading={write.isPending}
            onClick={() =>
              void write
                .mutateAsync({
                  method: 'POST',
                  path: `/schedule/visits/${visit.id}/extra-travel`,
                  body: { agreed: !agreed, version: visit.version },
                })
                .then(() => toast.success(agreed ? 'Extra travel won’t be billed' : 'Saved'))
                .catch((error: Error) => toast.error(error.message))
            }
          >
            {agreed ? 'Undo: client wasn’t told' : 'Client was told about extra travel'}
          </Button>
        </div>
      </div>
    </Can>
  );
}

export function VisitDrawer({ visit, today, onClose, onEdit, onDuplicate }: VisitDrawerProps) {
  const canClock = useCan(Permission.verification.clock.read);
  const tone = toneOf(visit);
  const editable = visit.status === 'scheduled' && visit.date >= today;
  const ongoing = visit.status === 'scheduled' && !visit.ended;
  const scopes = [
    { value: 'this', label: 'This occurrence' },
    ...(visit.seriesId
      ? [
          { value: 'future', label: 'This and future' },
          { value: 'all', label: 'Entire series' },
        ]
      : []),
  ];

  return (
    <Drawer
      title="Visit details"
      description={`${dayLabel(visit.date)} · ${timeRange(visit)}`}
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <div className="flex flex-wrap gap-2">
        <StatusBadge tone={tones[tone]}>{TONE_LABELS[tone]}</StatusBadge>
        {visit.status === 'scheduled' ? (
          <StatusBadge>{visit.published ? 'Published' : 'Draft'}</StatusBadge>
        ) : null}
        {visit.escalated ? <StatusBadge tone="error">Escalated</StatusBadge> : null}
      </div>
      {visit.problems.length > 0 ? (
        <ul aria-label="Problems" className="rounded-md border border-border-strong bg-muted p-3">
          {visit.problems.map((problem) => (
            <li key={`${problem.code}${problem.message}`}>{problem.message}</li>
          ))}
        </ul>
      ) : null}
      {visit.warnings.length > 0 ? (
        <section
          aria-label="Travel warnings"
          className="rounded-md border border-warning bg-muted p-3"
        >
          <h3 className="font-medium">Check travel</h3>
          <ul className="list-disc pl-5">
            {visit.warnings.map((warning) => (
              <li key={`${warning.code}${warning.message}`}>{warning.message}</li>
            ))}
          </ul>
        </section>
      ) : null}
      <Details
        items={[
          ['Client', visit.clientName],
          ['Location', `${visit.locationLabel}, ${visit.address}`],
          [
            'Caregiver',
            visit.caregiverName
              ? `${visit.caregiverName} (${visit.assignedAs ?? ''})`
              : 'Open, needs assignment',
          ],
          ['Service', visit.service],
          ['Instructions', visit.instructions],
          ['Series', visit.seriesId ? 'Part of a weekly series' : 'Single visit'],
          ['Priority', visit.priority === 'EP0' ? 'EP0: never miss' : 'EP1: can be moved'],
          ...(visit.moveNote ? ([['Moved', visit.moveNote]] as Array<[string, string]>) : []),
          ...(visit.overrideReason
            ? ([['Override', visit.overrideReason]] as Array<[string, string]>)
            : []),
          ...(visit.cancelReason
            ? ([['Cancelled', visit.cancelReason]] as Array<[string, string]>)
            : []),
        ]}
      />
      {visit.status !== 'cancelled' ? <ExtraTravel visit={visit} /> : null}
      {canClock && (visit.status === 'in_progress' || visit.status === 'completed') ? (
        <Worked visit={visit} />
      ) : null}
      <Changes visit={visit} />
      {visit.status === 'scheduled' && visit.ended ? (
        <p>This visit has ended. You can’t record a call-off or assign a caregiver.</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {editable ? (
          <Can need={Permission.scheduling.visits.update}>
            <Button onClick={() => onEdit(visit)}>Edit visit</Button>
            {ongoing && visit.caregiverId ? (
              <Can need={Permission.scheduling.assignments.assign}>
                <MakeOpen visit={visit} />
              </Can>
            ) : null}
          </Can>
        ) : null}
        {ongoing && !clientPaused(visit) && (!visit.caregiverId || visit.problems.length > 0) ? (
          <Can need={Permission.coverage.suggestions.read}>
            <Button asChild variant="outline">
              <Link href={`/coverage/${visit.id}`}>Find cover</Link>
            </Button>
          </Can>
        ) : null}
        <Can need={Permission.scheduling.visits.create}>
          <Button variant="outline" onClick={() => onDuplicate(visit)}>
            Duplicate
          </Button>
        </Can>
        {ongoing && visit.caregiverId ? (
          <Can need={Permission.coverage.callOffs.create}>
            <FormDialog
              title="Record call-off"
              description={`${visit.caregiverName ?? ''} cannot come. The visit becomes open, and they can’t be put back on it for this date.`}
              trigger={<Button variant="outline">Record call-off</Button>}
              schema={callOffSchema}
              key={visit.started ? 'started' : 'upcoming'}
              initial={
                {
                  reason: '',
                  when: visit.started ? 'earlier' : 'now',
                  date: today,
                  time: '',
                } as CallOff
              }
              notice={
                visit.started ? (
                  <p>
                    This visit has started. Enter the actual date and time of the call in agency
                    time.
                  </p>
                ) : null
              }
              fields={({ when }) => [
                { name: 'reason', label: 'Reason', type: 'textarea' },
                ...(visit.started
                  ? []
                  : ([
                      {
                        name: 'when',
                        label: 'When was the call received?',
                        type: 'select',
                        options: [
                          { value: 'now', label: 'Just now' },
                          { value: 'earlier', label: 'Earlier' },
                        ],
                      },
                    ] as const)),
                ...(when === 'earlier'
                  ? ([
                      { name: 'date', label: 'Date received', type: 'date' },
                      { name: 'time', label: 'Time received', type: 'time' },
                    ] as const)
                  : []),
              ]}
              write={({ reason, when, date, time }) => ({
                method: 'POST',
                path: `/coverage/visits/${visit.id}/call-off`,
                body: {
                  reason,
                  received: when === 'now' ? null : { date, minute: minuteOf(time) },
                  version: visit.version,
                },
              })}
              done="Call-off recorded"
              submit="Record call-off"
            />
          </Can>
        ) : null}
        {editable ? (
          <Can need={Permission.scheduling.visits.cancel}>
            <FormDialog
              title="Cancel visit"
              description="It stays in the history as cancelled."
              trigger={<Button variant="destructive">Cancel visit</Button>}
              schema={cancelSchema}
              initial={{ reason: '', scope: 'this' as 'this' | 'future' | 'all' }}
              fields={({ scope }) => [
                { name: 'reason', label: 'Reason', type: 'textarea' },
                {
                  name: 'scope',
                  label: 'Cancel',
                  type: 'select',
                  options: scopes,
                  ...(scope === 'this'
                    ? {}
                    : {
                        hint: 'Also visits that were moved or changed. Past ones stay as they are',
                      }),
                },
              ]}
              write={(values) => ({
                method: 'POST',
                path: `/schedule/visits/${visit.id}/cancel`,
                body: { ...values, version: visit.version },
              })}
              done={(answer) => {
                const { changed } = answer as { changed: number };
                return withPhoneList(
                  changed === 1 ? 'Visit cancelled' : `${changed} visits cancelled`,
                  answer,
                );
              }}
              submit="Confirm cancellation"
            />
          </Can>
        ) : null}
      </div>
    </Drawer>
  );
}
