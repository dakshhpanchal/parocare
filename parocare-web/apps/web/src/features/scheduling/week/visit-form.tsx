'use client';

import { ApiError } from '@parocare/api';
import { Permission, useCan } from '@parocare/permissions';
import { Alert, Button, CheckboxField, SelectField, TextAreaField, TextField } from '@parocare/ui';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { api } from '../../../lib/api';

import { API, useRecord, useRecordPage, useWrite, type Data } from '../../records/api';
import {
  dayLabel,
  endsNextDay,
  timesInWords,
  timesProblem,
  timeText,
  toMinutes,
} from '../../records/clock-text';
import { useMounted } from '../../records/draft';
import { blankToNull, formatDate } from '../../records/values';
import {
  clientPaused,
  withPhoneList,
  type Check,
  type EditResult,
  type TimeImpact,
  type Person,
  type Visit,
} from './model';

type Client = Data<'/api/v1/clients'>[number];
type Location = Data<'/api/v1/clients/{id}/locations'>[number];
type Bulk = Partial<EditResult>;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export type VisitDraft = {
  clientId: string;
  locationId: string;
  date: string;
  start: string;
  end: string;
  nextDay: boolean;
  service: string;
  instructions: string;
  caregiverId: string;
};

export function draftOf(visit: Visit): VisitDraft {
  return {
    clientId: visit.clientId,
    locationId: visit.locationId,
    date: visit.date,
    start: timeText(visit.startMinute),
    end: timeText(visit.endMinute),
    nextDay: endsNextDay(visit),
    service: visit.service ?? '',
    instructions: visit.instructions ?? '',
    caregiverId: visit.caregiverId ?? '',
  };
}

export function emptyDraft(date: string): VisitDraft {
  return {
    clientId: '',
    locationId: '',
    date,
    start: '09:00',
    end: '11:00',
    nextDay: false,
    service: '',
    instructions: '',
    caregiverId: '',
  };
}

type VisitFormProps = {
  initial: VisitDraft;
  /** The visit being edited, or null for a new one. */
  visit: Visit | null;
  onDone: () => void;
};

export function VisitForm({ initial, visit, onDone }: VisitFormProps) {
  const [draft, setDraft] = useState(initial);
  const [repeat, setRepeat] = useState(false);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [endsOn, setEndsOn] = useState('');
  const mounted = useMounted();
  const [checking, setChecking] = useState(false);
  const [impact, setImpact] = useState<TimeImpact | null>(null);
  const [scope, setScope] = useState('this');
  const [override, setOverride] = useState('');
  const [reason, setReason] = useState('');
  // Also when only other visits of the series are published, which the API then says.
  const [reasonNeeded, setReasonNeeded] = useState(visit?.published ?? false);
  const [check, setCheck] = useState<Check | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  // One key per form, so a retry after a lost reply cannot create a second visit.
  const key = useRef(crypto.randomUUID());
  const canAssign = useCan(Permission.scheduling.assignments.assign);
  const paused = visit !== null && clientPaused(visit);
  const canOverride = useCan(Permission.scheduling.assignments.override);
  const canSeries = useCan(Permission.scheduling.series.create);
  const canEditSeries = useCan(Permission.scheduling.series.update);
  const clients = useRecordPage<Client>('/clients', {
    pageSize: 100,
    direction: 'asc',
    status: 'active',
  });
  const locations = useRecord<Location[]>(
    `/clients/${draft.clientId}/locations`,
    draft.clientId !== '',
  );
  const people = useRecord<Person[]>('/schedule/people');
  const write = useWrite();

  const set = (patch: Partial<VisitDraft>) => {
    setDraft({ ...draft, ...patch });
    setCheck(null);
    setOverride('');
  };
  const places = locations.data ?? [];
  const locationId =
    draft.locationId || (places.find((place) => place.isPrimary) ?? places[0])?.id || '';

  const times = toMinutes(draft.start, draft.end, draft.nextDay);
  const sameTimes =
    visit !== null &&
    times.startMinute === visit.startMinute &&
    times.endMinute === visit.endMinute;
  // An older visit can be 24 hours long. It can still be edited while its times stay.
  const timeProblem = !draft.start || !draft.end || sameTimes ? null : timesProblem(times);
  const body = () => ({
    locationId,
    ...times,
    service: blankToNull(draft.service),
    instructions: blankToNull(draft.instructions),
  });

  /** Asks the API about the caregiver. True if there is nothing to show first. */
  async function checked(): Promise<boolean> {
    const unchanged =
      sameTimes && draft.caregiverId === visit.caregiverId && draft.date === visit.date;
    if (!draft.caregiverId || unchanged) {
      return true;
    }
    const result = await api.post<Check>(`${API}/schedule/check`, {
      visitId: visit?.id ?? null,
      clientId: draft.clientId,
      locationId: locationId || null,
      date: draft.date,
      ...times,
      caregiverId: draft.caregiverId,
    });
    setCheck(result);
    return result.outcome === 'eligible' && result.engagement !== 'contractor';
  }

  async function save(confirmedTimes: string | null) {
    const overrideReason = blankToNull(override);
    const caregiverId = draft.caregiverId || null;
    const result = (await write.mutateAsync(
      visit
        ? {
            method: 'PUT',
            path: `/schedule/visits/${visit.id}`,
            body: {
              ...body(),
              date: draft.date,
              caregiverId,
              scope,
              confirmedTimes,
              overrideReason,
              changeReason: blankToNull(reason),
              version: visit.version,
            },
          }
        : repeat
          ? {
              method: 'POST',
              path: '/schedule/series',
              idempotencyKey: key.current,
              body: {
                ...body(),
                clientId: draft.clientId,
                caregiverId,
                weekdays,
                startsOn: draft.date,
                endsOn: blankToNull(endsOn),
              },
            }
          : {
              method: 'POST',
              path: '/schedule/visits',
              idempotencyKey: key.current,
              body: {
                ...body(),
                clientId: draft.clientId,
                date: draft.date,
                caregiverId,
                overrideReason,
              },
            },
    )) as Bulk;
    const left = result.leftOpen ?? [];
    if (left.length > 0) {
      toast.warning(
        `${left.length} ${left.length === 1 ? 'visit was' : 'visits were'} left open. ${
          left[0] ? `${dayLabel(left[0].date)}: ${left[0].reason}` : ''
        }`,
      );
    }
    const changed = result.changed ?? 0;
    const message = !visit
      ? repeat
        ? 'Series created'
        : 'Visit created'
      : scope === 'this'
        ? 'Visit saved'
        : `${changed} ${changed === 1 ? 'visit' : 'visits'} changed`;
    toast.success(withPhoneList(message, result));
    onDone();
  }

  async function submit(confirmed: boolean, confirmedTimes: string | null = null) {
    if (checking || write.isPending) return;
    const problem = !draft.clientId
      ? 'Choose a client'
      : !locationId
        ? 'This client has no service location yet'
        : !draft.date || !draft.start || !draft.end
          ? 'Enter the date and times'
          : (timeProblem ??
            (!draft.service.trim() && (!visit || visit.service)
              ? 'Enter the service'
              : repeat && weekdays.length === 0
                ? 'Choose the days it repeats on'
                : null));
    setMissing(problem);
    if (problem) {
      return;
    }
    write.reset();
    setChecking(true);
    try {
      if (!confirmed && !(await checked())) return;
      if (!mounted.current) return;
      if (visit && scope !== 'this' && !confirmedTimes) {
        const preview = await api.post<TimeImpact>(
          `${API}/schedule/visits/${visit.id}/time-impact`,
          {
            ...body(),
            scope,
            caregiverId: draft.caregiverId || null,
            date: draft.date,
            version: visit.version,
          },
        );
        if (!mounted.current) return;
        if (preview.token !== null) {
          setImpact(preview);
          return;
        }
      }
      await save(confirmedTimes);
    } catch (error) {
      setImpact(null);
      if (error instanceof ApiError && error.code === 'CHANGE_REASON_REQUIRED') {
        setReasonNeeded(true);
      }
      setMissing(error instanceof Error ? error.message : 'Something went wrong');
    } finally {
      setChecking(false);
    }
  }

  if (impact) {
    return (
      <section aria-label="Review series times" className="flex flex-col gap-3">
        <h3 className="font-semibold">
          {!sameTimes && impact.groups.length > 1
            ? 'These visits have different times'
            : 'Review assignment changes'}
        </h3>
        <p>{scope === 'all' ? 'Entire series' : 'This and future'} · Current times</p>
        <ul className="flex flex-col gap-2">
          {impact.groups.map((group) => (
            <li key={group.startMinute + '-' + group.endMinute} className="rounded-md border p-3">
              <strong>{timesInWords(group)}</strong>
              <p>
                {formatDate(group.from)}
                {group.to === null
                  ? ' onwards'
                  : group.to === group.from
                    ? ''
                    : ` to ${formatDate(group.to)}`}
                {' · '}
                {group.visits} {group.visits === 1 ? 'visit' : 'visits'} scheduled
                {!sameTimes &&
                group.startMinute === times.startMinute &&
                group.endMinute === times.endMinute
                  ? ' (already at the new time)'
                  : ''}
              </p>
            </li>
          ))}
        </ul>
        <details>
          <summary>Affected visits ({impact.affected.length})</summary>
          <ul>
            {impact.affected.map((item) => (
              <li key={item.visitId}>
                {formatDate(item.date)} · {timesInWords(item)} · {item.before ?? 'Open'} →{' '}
                {item.after ?? 'Open'}
              </li>
            ))}
          </ul>
        </details>
        {impact.lostAssignments.length > 0 && (
          <div role="alert">
            <strong>These visits will become open and need coverage</strong>
            <ul>
              {impact.lostAssignments.map((item) => (
                <li key={item.visitId}>
                  {formatDate(item.date)} · {timesInWords(item)} · {item.caregiverName} —{' '}
                  {item.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
        {sameTimes ? (
          <p>Existing visit times will stay the same.</p>
        ) : (
          <p>
            All affected visits, including future repeats, will use{' '}
            <strong>{timesInWords(times)}</strong>.
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={checking} onClick={() => setImpact(null)}>
            Back to editing
          </Button>
          <Button loading={checking} onClick={() => void submit(true, impact.token)}>
            {sameTimes ? 'Confirm series changes' : 'Apply this time range'}
          </Button>
        </div>
      </section>
    );
  }

  const blocked = check?.outcome === 'blocked';
  const offerOnly = check?.engagement === 'contractor' && !repeat;
  const mayOverride = blocked && check.overridable && canOverride && !repeat && scope === 'this';

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(false);
      }}
    >
      {missing ? <Alert>{missing}</Alert> : null}
      <fieldset disabled={checking} className="flex min-w-0 flex-col gap-3">
        <SelectField
          label="Client"
          disabled={visit !== null}
          value={draft.clientId}
          onChange={(event) => set({ clientId: event.target.value, locationId: '' })}
          options={[
            ...(visit
              ? [{ value: visit.clientId, label: visit.clientName }]
              : [
                  { value: '', label: 'Choose a client' },
                  ...(clients.data?.items ?? []).map((client) => ({
                    value: client.id,
                    label: client.name,
                  })),
                ]),
          ]}
        />
        <SelectField
          label="Service location"
          value={locationId}
          onChange={(event) => set({ locationId: event.target.value })}
          options={places.map((place) => ({
            value: place.id,
            label: `${place.label}, ${place.addressLine1}`,
          }))}
        />
        <fieldset className="flex min-w-0 flex-col gap-3">
          <legend className="font-medium">Visit time range</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <TextField
              label={repeat ? 'Starts on' : 'Date'}
              type="date"
              value={draft.date}
              onChange={(event) => set({ date: event.target.value })}
            />
            <TextField
              label="Start time"
              type="time"
              value={draft.start}
              onChange={(event) => set({ start: event.target.value })}
            />
            <TextField
              label="End time"
              type="time"
              value={draft.end}
              onChange={(event) => set({ end: event.target.value })}
            />
          </div>
          <CheckboxField
            label="Ends next day"
            checked={draft.nextDay}
            onChange={(event) => set({ nextDay: event.target.checked })}
          />
          {draft.start && draft.end ? (
            <p aria-live="polite" className="text-muted-foreground">
              {timeProblem ?? timesInWords(times)}
            </p>
          ) : null}
        </fieldset>
        <TextField
          label="Service"
          {...(visit && !visit.service
            ? { hint: 'This older visit has none. Add it if you know it' }
            : {})}
          value={draft.service}
          onChange={(event) => set({ service: event.target.value })}
        />
        <TextAreaField
          label="Instructions for the caregiver"
          value={draft.instructions}
          onChange={(event) => set({ instructions: event.target.value })}
        />
        <SelectField
          label="Caregiver"
          disabled={!canAssign || paused || visit?.ended}
          hint={
            visit?.ended
              ? 'This visit has ended. Nobody can be assigned.'
              : paused
                ? 'Nobody can be assigned while the client isn’t active'
                : undefined
          }
          value={draft.caregiverId}
          onChange={(event) => set({ caregiverId: event.target.value })}
          options={[
            { value: '', label: 'Leave open' },
            ...(people.data ?? []).map((person) => ({
              value: person.id,
              label: `${person.name}${
                person.engagement ? ` (${person.engagement})` : ' (no engagement)'
              }`,
            })),
          ]}
        />
        {visit === null && canSeries ? (
          <fieldset className="flex flex-col rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">Repeat</legend>
            <CheckboxField
              label="Repeat every week"
              checked={repeat}
              onChange={(event) => setRepeat(event.target.checked)}
            />
            {repeat ? (
              <>
                <div className="flex flex-wrap gap-4">
                  {WEEKDAYS.map((label, day) => (
                    <CheckboxField
                      key={label}
                      label={label}
                      checked={weekdays.includes(day)}
                      onChange={(event) =>
                        setWeekdays(
                          event.target.checked
                            ? [...weekdays, day]
                            : weekdays.filter((item) => item !== day),
                        )
                      }
                    />
                  ))}
                </div>
                <TextField
                  label="Ends on"
                  type="date"
                  hint="Leave blank if ongoing"
                  value={endsOn}
                  onChange={(event) => setEndsOn(event.target.value)}
                />
              </>
            ) : null}
          </fieldset>
        ) : null}
        {visit?.seriesId && canEditSeries ? (
          <SelectField
            label="Apply changes to"
            value={scope}
            onChange={(event) => setScope(event.target.value)}
            options={[
              { value: 'this', label: 'This occurrence' },
              { value: 'future', label: 'This and future' },
              { value: 'all', label: 'Entire series (completed visits stay as they are)' },
            ]}
            hint={
              scope === 'this'
                ? undefined
                : 'Changing either time applies the whole time range. Other visits edited on their own stay as they are.'
            }
          />
        ) : null}
        {reasonNeeded ? (
          <TextAreaField
            label="Reason for the change"
            hint="Needed because it is already published. Kept in the visit’s history"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        ) : null}
        {check && (check.findings.length > 0 || offerOnly) ? (
          <section
            aria-label="Checks"
            className="flex flex-col gap-2 rounded-md border border-border-strong bg-muted p-3"
          >
            <p className="font-medium">{blocked ? 'Assignment blocked' : 'Check before saving'}</p>
            <ul className="flex flex-col gap-1">
              {check.findings.map((finding) => (
                <li key={`${finding.code}${finding.message}`}>
                  <strong>{finding.severity === 'block' ? 'Blocked' : 'Warning'}:</strong>{' '}
                  {finding.message}
                </li>
              ))}
              {offerOnly ? (
                <li>
                  <strong>Contractor:</strong> leave the visit open and send an offer from Coverage.
                </li>
              ) : null}
            </ul>
            {mayOverride && !offerOnly ? (
              <TextField
                label="Override reason"
                value={override}
                onChange={(event) => setOverride(event.target.value)}
              />
            ) : null}
          </section>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onDone}>
            Cancel
          </Button>
          {check && !offerOnly && (!blocked || mayOverride) ? (
            <Button
              variant={blocked ? 'destructive' : 'primary'}
              disabled={blocked && !override.trim()}
              loading={checking}
              onClick={() => void submit(true)}
            >
              {blocked ? 'Override and save' : 'Save anyway'}
            </Button>
          ) : (
            <Button type="submit" loading={checking} disabled={Boolean(check) && !repeat}>
              {visit ? 'Save visit' : repeat ? 'Create series' : 'Create visit'}
            </Button>
          )}
        </div>
      </fieldset>
    </form>
  );
}
