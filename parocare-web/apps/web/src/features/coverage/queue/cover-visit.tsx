'use client';

import { useSession } from '@parocare/auth';
import { Can, Permission, useCan } from '@parocare/permissions';
import {
  Alert,
  Button,
  Details,
  EmptyState,
  NoAccessState,
  PageHeader,
  StatusBadge,
  type StatusTone,
} from '@parocare/ui';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';

import { useRecord, useWrite, type Data } from '../../records/api';
import {
  dayLabel,
  endsNextDay,
  hoursText,
  timeRange,
  timesInWords,
  timesProblem,
  timeText,
  toMinutes,
  wallText,
} from '../../records/clock-text';
import { FormDialog } from '../../records/form-dialog';
import { Loaded } from '../../records/query-state';
import { blankToNull, optional, required } from '../../records/values';

type Result = Data<'/api/v1/coverage/visits/{id}/suggestions'>;
type Suggestion = Result['suggestions'][number];
type Offer = Data<'/api/v1/coverage/visits/{id}/offers'>[number];
type CallOff = Data<'/api/v1/coverage/visits/{id}/call-offs'>[number];
type Staff = Data<'/api/v1/coverage/staff'>;

const outcomes: Record<Suggestion['outcome'], { label: string; tone: StatusTone }> = {
  eligible: { label: 'Suitable', tone: 'success' },
  warning: { label: 'Check first', tone: 'warning' },
  blocked: { label: 'Not eligible', tone: 'error' },
};
const engagementLabels = {
  employee: 'Employee',
  contractor: 'Contractor',
} as const;
type LatestOffer = NonNullable<Suggestion['offer']>;
const offerStatuses: Record<LatestOffer['status'], { label: string; tone: StatusTone }> = {
  pending: { label: 'Waiting', tone: 'info' },
  accepted: { label: 'Accepted', tone: 'success' },
  declined: { label: 'Declined', tone: 'neutral' },
  expired: { label: 'No response', tone: 'warning' },
  confirmed: { label: 'Confirmed', tone: 'success' },
  withdrawn: { label: 'Withdrawn', tone: 'neutral' },
  ended: { label: 'Ended', tone: 'neutral' },
};
const isLive = (offer: LatestOffer | null) =>
  offer?.status === 'pending' || offer?.status === 'accepted';

const offerSchema = z.object({
  hours: z.string().refine((value) => {
    const minutes = Number(value) * 60;
    return Number.isInteger(minutes) && minutes >= 1 && minutes <= 10_080;
  }, 'Enter the hours to answer, up to 168'),
  message: optional(500),
});
const reasonSchema = z.object({ reason: required('a reason', 500) });

/** What came of asking this person, so that nobody asks them twice by accident. */
function OfferState({ offer }: { offer: LatestOffer }) {
  const { status, deadlineText, respondedText } = offer;
  return (
    <p className="flex flex-wrap items-center gap-2">
      <StatusBadge tone={offerStatuses[status].tone}>
        {`Offer: ${offerStatuses[status].label.toLowerCase()}`}
      </StatusBadge>
      <span className="text-muted-foreground">
        {status === 'pending' ? `Answer by ${deadlineText}` : (respondedText ?? '')}
      </span>
    </p>
  );
}

function Person({ person, result }: { person: Suggestion; result: Result }) {
  const { visit, defaultDeadlineMinutes } = result;
  const canOverride = useCan(Permission.scheduling.assignments.override);
  const write = useWrite();
  const open = visit.status === 'scheduled' && !visit.caregiverId && !visit.ended;
  const overridable =
    person.outcome === 'blocked' &&
    person.concerns
      .filter((item) => item.severity === 'block')
      .every((item) => ['credentialMissing', 'credentialExpired'].includes(item.code));
  const assign = async () => {
    try {
      await write.mutateAsync({
        method: 'POST',
        path: `/coverage/visits/${visit.id}/assign`,
        body: { version: visit.version, caregiverId: person.caregiverId, overrideReason: null },
      });
      toast.success(`${person.name} assigned`);
    } catch {
      // Shown below.
    }
  };

  return (
    <li className="flex flex-col gap-2 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{person.name}</span>
        <StatusBadge tone={outcomes[person.outcome].tone}>
          {outcomes[person.outcome].label}
        </StatusBadge>
        <span className="text-muted-foreground">
          {person.engagement ? engagementLabels[person.engagement] : 'No engagement'}
          {person.phone ? ` · ${person.phone}` : ''}
        </span>
      </div>
      {person.reasons.length > 0 ? <p>{person.reasons.join(' · ')}</p> : null}
      <p className="text-muted-foreground">
        {person.areas.length > 0 ? `Areas: ${person.areas.join(', ')}` : 'No main area set'}
        {person.travelMinutes === null
          ? ' · Drive time unknown'
          : ` · About ${person.travelMinutes} min drive ${
              person.travelFrom === 'previousVisit'
                ? 'from their previous visit'
                : 'from their area'
            }`}
      </p>
      {person.concerns.length > 0 ? (
        <ul className="text-muted-foreground">
          {person.concerns.map((concern) => (
            <li key={`${concern.code}${concern.message}`}>{concern.message}</li>
          ))}
        </ul>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Week: {hoursText(person.weeklyMinutesBefore)} → {hoursText(person.weeklyMinutesAfter)}
        {person.preferredWeeklyMinutes === null
          ? ''
          : ` (prefers ${hoursText(person.preferredWeeklyMinutes)})`}
        {person.sameDay.length > 0
          ? ` · Also that day: ${person.sameDay.map(timeRange).join(', ')}`
          : ' · No other visits that day'}
      </p>
      {person.offer ? <OfferState offer={person.offer} /> : null}
      {write.error ? <Alert>{write.error.message}</Alert> : null}
      {open && person.outcome !== 'blocked' && person.engagement === 'employee' ? (
        <Can need={Permission.scheduling.assignments.assign}>
          <div>
            <Button
              size="small"
              loading={write.isPending}
              aria-label={`Assign ${person.name}`}
              onClick={() => void assign()}
            >
              Assign
            </Button>
          </div>
        </Can>
      ) : null}
      {open && overridable && person.engagement === 'employee' && canOverride ? (
        <div>
          <FormDialog
            title={`Override and assign ${person.name}`}
            description="The reason is recorded."
            trigger={
              <Button variant="outline" size="small" aria-label={`Override for ${person.name}`}>
                Override
              </Button>
            }
            schema={reasonSchema}
            initial={{ reason: '' }}
            fields={[{ name: 'reason', label: 'Reason', type: 'textarea' }]}
            write={({ reason }) => ({
              method: 'POST',
              path: `/coverage/visits/${visit.id}/assign`,
              body: {
                version: visit.version,
                caregiverId: person.caregiverId,
                overrideReason: reason,
              },
            })}
            done={`${person.name} assigned`}
            submit="Override and assign"
          />
        </div>
      ) : null}
      {open &&
      person.outcome !== 'blocked' &&
      !visit.started &&
      // FD-7: contractors are only offered; employees may be assigned or offered.
      (person.engagement === 'contractor' || person.canSignIn) &&
      !isLive(person.offer) ? (
        person.canSignIn ? (
          <Can need={Permission.coverage.offers.create}>
            <div>
              <FormDialog
                title={`Offer to ${person.name}`}
                trigger={
                  <Button
                    size="small"
                    aria-label={`Send ${person.offer ? 'another offer' : 'offer'} to ${person.name}`}
                  >
                    {person.offer ? 'Send another offer' : 'Send offer'}
                  </Button>
                }
                schema={offerSchema}
                initial={{
                  hours: defaultDeadlineMinutes === null ? '' : String(defaultDeadlineMinutes / 60),
                  message: '',
                }}
                fields={[
                  { name: 'hours', label: 'Hours to answer' },
                  { name: 'message', label: 'Message', type: 'textarea' },
                ]}
                write={({ hours, message }) => ({
                  method: 'POST',
                  path: `/coverage/visits/${visit.id}/offers`,
                  body: {
                    version: visit.version,
                    caregiverId: person.caregiverId,
                    deadlineMinutes: Math.round(Number(hours) * 60),
                    message: blankToNull(message),
                  },
                })}
                done="Offer created"
                submit="Send offer"
              />
            </div>
          </Can>
        ) : (
          <p className="text-muted-foreground">No sign-in account, so please phone them.</p>
        )
      ) : null}
    </li>
  );
}

function Offers({ visitId, mayConfirm }: { visitId: string; mayConfirm: boolean }) {
  const offers = useRecord<Offer[]>(`/coverage/visits/${visitId}/offers`);
  const write = useWrite();
  const [pending, setPending] = useState<{ id: string; action: 'confirm' | 'withdraw' } | null>(
    null,
  );
  const act = async (id: string, action: 'confirm' | 'withdraw') => {
    setPending({ id, action });
    try {
      await write.mutateAsync({ method: 'POST', path: `/coverage/offers/${id}/${action}` });
      toast.success(action === 'confirm' ? 'Visit covered' : 'Offer withdrawn');
    } catch {
      // Shown below.
    } finally {
      setPending(null);
    }
  };
  if (!offers.data?.length) {
    return null;
  }
  return (
    <section aria-labelledby="offers" className="flex flex-col gap-2">
      <h2 id="offers" className="text-lg font-semibold">
        Offer history
      </h2>
      {write.error ? <Alert>{write.error.message}</Alert> : null}
      <ul className="divide-y rounded-lg border bg-card">
        {offers.data.map((offer) => (
          <li key={offer.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{offer.caregiverName}</span>
              <StatusBadge tone={offerStatuses[offer.status].tone}>
                {offer.status === 'pending' && !offer.canAnswer
                  ? 'Cannot answer — no account access'
                  : offerStatuses[offer.status].label}
              </StatusBadge>
              {offer.endedText ? (
                <StatusBadge tone={offerStatuses.ended.tone}>
                  {offerStatuses.ended.label}
                </StatusBadge>
              ) : null}
              <span className="text-muted-foreground">
                {offer.closedReason ??
                  (offer.status === 'pending' && !offer.canAnswer
                    ? 'Find another caregiver'
                    : `Answer by ${offer.deadlineText}`)}
              </span>
              <span className="w-full text-xs text-muted-foreground">
                Created {offer.sentText}
                {offer.respondedText
                  ? ` · ${offer.status === 'declined' ? 'Declined' : 'Answered'} ${offer.respondedText}`
                  : ''}
                {offer.endedText ? ` · Recorded as ended ${offer.endedText}` : ''}
              </span>
            </div>
            <div className="flex gap-2">
              {offer.status === 'accepted' && mayConfirm ? (
                <Can need={Permission.coverage.offers.confirm}>
                  <Button
                    size="small"
                    loading={pending?.id === offer.id && pending.action === 'confirm'}
                    disabled={write.isPending}
                    aria-label={`Confirm ${offer.caregiverName}`}
                    onClick={() => void act(offer.id, 'confirm')}
                  >
                    Confirm
                  </Button>
                </Can>
              ) : null}
              {offer.status === 'accepted' || offer.status === 'pending' ? (
                <Can need={Permission.coverage.offers.create}>
                  <Button
                    variant="outline"
                    size="small"
                    loading={pending?.id === offer.id && pending.action === 'withdraw'}
                    disabled={write.isPending}
                    aria-label={`Withdraw offer to ${offer.caregiverName}`}
                    onClick={() => void act(offer.id, 'withdraw')}
                  >
                    Withdraw
                  </Button>
                </Can>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Who called off, when the call came in and when it was entered. A mistake is corrected here. */
function CallOffs({ visitId }: { visitId: string }) {
  const callOffs = useRecord<CallOff[]>(`/coverage/visits/${visitId}/call-offs`);
  if (!callOffs.data?.length) {
    return null;
  }
  return (
    <section aria-labelledby="call-offs" className="flex flex-col gap-2">
      <h2 id="call-offs" className="text-lg font-semibold">
        Call-offs
      </h2>
      <ul className="divide-y rounded-lg border bg-card">
        {callOffs.data.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
            <div className="flex flex-col gap-1">
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{item.caregiverName}</span>
                {item.correctedText ? <StatusBadge>Recorded by mistake</StatusBadge> : null}
                <span className="break-words">{item.reason}</span>
              </p>
              <p className="text-xs text-muted-foreground">
                {item.receivedText
                  ? `Call received ${wallText(item.receivedText)}`
                  : 'Time of the call wasn’t recorded'}
                {` · Entered ${wallText(item.recordedText)}${item.recordedBy ? ` by ${item.recordedBy}` : ''}`}
              </p>
              {item.correctedText ? (
                <p className="text-xs break-words text-muted-foreground">
                  Corrected {wallText(item.correctedText)}
                  {item.correctedBy ? ` by ${item.correctedBy}` : ''}: {item.correctionReason}
                </p>
              ) : null}
            </div>
            {item.correctedText ? null : (
              <Can need={Permission.coverage.callOffs.create}>
                <FormDialog
                  title="Correct call-off"
                  description={`Use this if ${item.caregiverName} did not call off. It stays in the history as a mistake, and they can be chosen again. Nobody is put back on the visit by this.`}
                  trigger={
                    <Button
                      variant="outline"
                      size="small"
                      aria-label={`Correct call-off by ${item.caregiverName}`}
                    >
                      Correct
                    </Button>
                  }
                  schema={reasonSchema}
                  initial={{ reason: '' }}
                  fields={[{ name: 'reason', label: 'What was wrong', type: 'textarea' }]}
                  write={({ reason }) => ({
                    method: 'POST',
                    path: `/coverage/call-offs/${item.id}/correction`,
                    body: { reason, version: item.version },
                  })}
                  done="Call-off corrected"
                  submit="Correct call-off"
                />
              </Can>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

const ownerSchema = z.object({ userId: z.string() });

/** One named person looks for cover, so that it is never everyone's job and nobody's. */
function Owner({ result }: { result: Result }) {
  const { visit, owner } = result;
  const { user } = useSession();
  const mayChange = useCan(Permission.coverage.offers.create);
  const staff = useRecord<Staff>('/coverage/staff', mayChange);
  const people = staff.data ?? [];
  const me = people.some((person) => person.id === user?.id) ? user?.id : undefined;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3">
      {owner ? (
        <p>{owner.name} is finding cover</p>
      ) : visit.published ? (
        <Alert>
          This published visit needs someone to take responsibility. Refresh or choose a colleague
          now.
        </Alert>
      ) : (
        <p>Nobody is responsible for finding cover</p>
      )}
      {mayChange && staff.data ? (
        <FormDialog
          title="Who is finding cover?"
          description="They are told, unless it is you."
          trigger={
            <Button variant="outline" size="small">
              {owner ? 'Hand over' : 'Choose someone'}
            </Button>
          }
          schema={ownerSchema}
          initial={{ userId: owner?.id ?? me ?? (visit.published ? people[0]?.id : '') ?? '' }}
          fields={[
            {
              name: 'userId',
              label: 'Responsible',
              type: 'select',
              options: [
                ...(visit.published ? [] : [{ value: '', label: 'Nobody' }]),
                ...people.map(({ id, name }) => ({
                  value: id,
                  label: id === me ? `${name} (you)` : name,
                })),
              ],
            },
          ]}
          write={({ userId }) => ({
            method: 'PUT',
            path: `/coverage/visits/${visit.id}/owner`,
            body: { userId: blankToNull(userId), version: visit.version },
          })}
          done="Saved"
        />
      ) : null}
    </div>
  );
}

const moveSchema = (visit: Result['visit']) =>
  z
    .object({
      date: z.iso.date('Choose a date'),
      start: z.string().regex(/^\d{2}:\d{2}$/, 'Choose a start time'),
      end: z.string().regex(/^\d{2}:\d{2}$/, 'Choose an end time'),
      nextDay: z.boolean(),
      familyAgreement: required('what the family agreed', 400),
    })
    .superRefine(({ start, end, nextDay }, context) => {
      const times = toMinutes(start, end, nextDay);
      // An older visit can be 24 hours long. It can still move while its times stay.
      const same = times.startMinute === visit.startMinute && times.endMinute === visit.endMinute;
      const problem = same ? null : timesProblem(times);
      if (problem) {
        context.addIssue({ code: 'custom', path: ['end'], message: problem });
      }
    });

/** The times typed so far in words, once they make sense. */
function typedTimes(start: string, end: string, nextDay: boolean): { hint?: string } {
  const times = toMinutes(start, end, nextDay);
  return start && end && !timesProblem(times) ? { hint: timesInWords(times) } : {};
}

/** EP1 visits only: moved to another day once the family has agreed. */
function MoveVisit({ visit }: { visit: Result['visit'] }) {
  return (
    <Can need={Permission.scheduling.visits.update}>
      <div>
        <FormDialog
          title="Move to another day"
          description={`${visit.clientName} is EP1, so this visit can move if the family agrees. Nobody will be assigned; find cover for the new time afterwards if needed.`}
          trigger={<Button variant="outline">Move to another day</Button>}
          schema={moveSchema(visit)}
          initial={{
            date: visit.date,
            start: timeText(visit.startMinute),
            end: timeText(visit.endMinute),
            nextDay: endsNextDay(visit),
            familyAgreement: '',
          }}
          fields={({ start, end, nextDay }) => [
            { name: 'date', label: 'New date', type: 'date' },
            { name: 'start', label: 'Start', type: 'time' },
            { name: 'end', label: 'End', type: 'time', ...typedTimes(start, end, nextDay) },
            { name: 'nextDay', label: 'Ends next day', type: 'checkbox' },
            {
              name: 'familyAgreement',
              label: 'What the family agreed',
              type: 'textarea',
              hint: 'Who you spoke to and what they agreed. For example: Spoke to his daughter Amy, Tuesday works',
            },
          ]}
          write={(values) => ({
            method: 'POST',
            path: `/coverage/visits/${visit.id}/move`,
            body: {
              date: values.date,
              ...toMinutes(values.start, values.end, values.nextDay),
              familyAgreement: values.familyAgreement,
              version: visit.version,
            },
          })}
          done="Visit moved"
          submit="Move visit"
        />
      </div>
    </Can>
  );
}

function Cover({ id }: { id: string }) {
  const result = useRecord<Result>(`/coverage/visits/${id}/suggestions`);
  const canOffers = useCan(Permission.coverage.offers.read);
  const canCallOffs = useCan(Permission.coverage.callOffs.read);
  return (
    <Loaded query={result}>
      {(data) => {
        const { visit, suggestions } = data;
        const possible = suggestions.filter((item) => item.outcome !== 'blocked');
        const blocked = suggestions.filter((item) => item.outcome === 'blocked');
        const paused = visit.problems.find((problem) => problem.code === 'clientNotActive');
        return (
          <>
            <PageHeader
              title="Cover visit"
              description={`${dayLabel(visit.date)} · ${timeRange(visit)} · ${visit.clientName}`}
            />
            <Details
              items={[
                [
                  'Priority',
                  visit.priority === 'EP0'
                    ? 'EP0: never miss. Cover it, it can’t be moved'
                    : 'EP1: can move to another day if the family agrees',
                ],
                ['Location', visit.address],
                ['Service', visit.service],
                ['Caregiver', visit.caregiverName ?? 'Open'],
                ['Problems', visit.problems.map((problem) => problem.message).join('. ')],
                ['Moved', visit.moveNote],
              ]}
            />
            {!visit.caregiverId && <ReviewChange version={visit.version} />}
            {visit.escalated ? <StatusBadge tone="error">Escalated</StatusBadge> : null}
            {visit.ended && visit.status === 'scheduled' ? (
              <Alert>This visit has ended. Nobody can be assigned or offered the visit.</Alert>
            ) : null}
            {paused ? (
              <Alert>
                {paused.message}, so nobody can be assigned or offered this visit. Cancel the visit,
                or make the client active again when care resumes.
              </Alert>
            ) : null}
            {visit.priority === 'EP1' && !visit.caregiverId && visit.status !== 'cancelled' ? (
              <MoveVisit visit={visit} />
            ) : null}
            {visit.caregiverId && visit.problems.length > 0 ? (
              <Alert>
                {visit.caregiverName} is still assigned. Record a call-off or make the visit open
                from the schedule before covering it.
              </Alert>
            ) : null}
            {visit.caregiverId && visit.problems.length === 0 ? (
              <Alert tone="success">Covered by {visit.caregiverName}</Alert>
            ) : null}
            {visit.status === 'scheduled' && !visit.ended && !visit.caregiverId ? (
              <Owner result={data} />
            ) : null}
            {canCallOffs ? <CallOffs visitId={id} /> : null}
            {canOffers ? (
              <Offers visitId={id} mayConfirm={!paused && !visit.started && !visit.ended} />
            ) : null}
            {paused || visit.ended ? null : (
              <section aria-labelledby="suggestions" className="flex flex-col gap-2">
                <h2 id="suggestions" className="text-lg font-semibold">
                  Eligible caregivers
                </h2>
                {possible.length === 0 ? (
                  <EmptyState title="Nobody is eligible" />
                ) : (
                  <ul className="flex flex-col gap-2">
                    {possible.map((person) => (
                      <Person
                        key={`${person.caregiverId}-${visit.version}`}
                        person={person}
                        result={data}
                      />
                    ))}
                  </ul>
                )}
              </section>
            )}
            {!visit.ended && blocked.length > 0 ? (
              <details open>
                <summary className="cursor-pointer font-medium">
                  Not eligible — why ({blocked.length})
                </summary>
                <ul className="mt-2 flex flex-col gap-2">
                  {blocked.map((person) => (
                    <Person
                      key={`${person.caregiverId}-${visit.version}`}
                      person={person}
                      result={data}
                    />
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        );
      }}
    </Loaded>
  );
}

/** A refreshed version closes action forms opened against the old details. */
function ReviewChange({ version }: { version: number }) {
  const [reviewed, setReviewed] = useState(version);
  return reviewed === version ? null : (
    <Alert>
      This visit changed. Review the updated details before assigning or sending an offer.
      <Button variant="outline" onClick={() => setReviewed(version)}>
        Reviewed
      </Button>
    </Alert>
  );
}

export function CoverVisit({ id }: { id: string }) {
  const canRead = useCan(Permission.coverage.suggestions.read);
  return (
    <>
      <Link href="/coverage" className="text-primary underline">
        Back to coverage
      </Link>
      {canRead ? <Cover id={id} /> : <NoAccessState />}
    </>
  );
}
