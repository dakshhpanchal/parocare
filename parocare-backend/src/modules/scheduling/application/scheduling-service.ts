import { createHash } from 'node:crypto';

import type {
  AffectedVisit,
  AuthorizeSensitive,
  CaregiverLookup,
  ClientLookup,
  FutureVisits,
  StaffNames,
} from '../../../shared/application/ports.js';
import { authorize, type Kind, type Records } from '../../../shared/application/records.js';
import { retryWhenBusy } from '../../../shared/application/retry-busy.js';
import { hasPermission, Permission as P } from '../../../shared/auth/permissions.js';
import {
  addDays,
  daysBetween,
  MINUTES_PER_DAY,
  weekStart,
} from '../../../shared/eligibility/dates.js';
import type { Eligibility } from '../../../shared/eligibility/policy.js';
import { missingPairs, type MissingPair } from '../../../shared/eligibility/travel.js';
import {
  BusyError,
  ConcurrentModificationError,
  ConflictError,
  DomainError,
  ValidationError,
} from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { AgencyClock, AgencyTime } from '../../../shared/time/agency-clock.js';
import { clockText, dayText, elapsedMinutes } from '../../../shared/time/zoned.js';
import {
  assertDuration,
  assertTimes,
  editedFields,
  hasStarted,
  isOver,
  OVERRIDABLE,
  termsChanged,
  type Scope,
  type Visit,
  type VisitChangeEntry,
  type VisitEdit,
  type VisitSeries,
  type VisitTerms,
} from '../domain/visit.js';
import { engagementOn, type Board, type Problem } from './board.js';
import type { VisitChange } from './ports.js';
import type { Generated, SeriesGenerator } from './series-generator.js';
import { OPEN, type Assignment, type Via, type VisitEditor } from './visit-editor.js';
import type { VisitNotices } from './visit-notices.js';

export type VisitView = Visit & {
  clientName: string;
  caregiverName: string | null;
  locationLabel: string;
  address: string;
  scheduledMinutes: number;
  started: boolean;
  /** Its time is up, so it can be neither covered nor called off. */
  ended: boolean;
  /** The client's priority: EP0 is never missed. */
  priority: 'EP0' | 'EP1';
  problems: Problem[];
  /** Things to check that never block, such as a tight drive from the visit before. */
  warnings: Problem[];
};

/** Every new visit says what it is for. Older ones may not. */
type NewTerms = VisitTerms & { service: string };

export type CreateVisit = NewTerms & {
  clientId: string;
  date: string;
  caregiverId: string | null;
  overrideReason: string | null;
};

export type CreateSeries = NewTerms & {
  clientId: string;
  caregiverId: string | null;
  weekdays: number[];
  startsOn: string;
  endsOn: string | null;
};

export type UpdateVisit = VisitTerms & {
  date: string;
  caregiverId: string | null;
  scope: Scope;
  overrideReason: string | null;
  /** Needed to change a published visit. */
  changeReason: string | null;
  /** The token of the `TimeImpact` that was confirmed, when linked visits have other times. */
  confirmedTimes: string | null;
  version: number;
};

/** Visits of a series that all have the same times now. */
export type TimeGroup = {
  startMinute: number;
  endMinute: number;
  visits: number;
  from: string;
  /** Null while the series keeps adding such visits. */
  to: string | null;
};

/** Compare just the fields edited on the chosen visit. Keep both ends of a changed range. */
function proposal(before: Visit, after: VisitEdit): Partial<VisitEdit> {
  const changed = editedFields(before, after);
  if ('startMinute' in changed || 'endMinute' in changed) {
    assertTimes(after);
    changed.startMinute = after.startMinute;
    changed.endMinute = after.endMinute;
  }
  return changed;
}

export type TimeImpact = {
  groups: TimeGroup[];
  affected: Array<
    Pick<Visit, 'date' | 'startMinute' | 'endMinute'> & {
      visitId: string;
      before: string | null;
      after: string | null;
    }
  >;
  lostAssignments: Array<
    Pick<Visit, 'date' | 'startMinute' | 'endMinute'> & {
      visitId: string;
      caregiverName: string;
      reason: string;
    }
  >;
  /** Null for uniform times with no lost assignments. */
  token: string | null;
};

export type CheckVisit = Pick<Visit, 'clientId' | 'date' | 'startMinute' | 'endMinute'> & {
  visitId: string | null;
  locationId?: string | null;
  caregiverId: string;
};

export type CheckResult = Eligibility & {
  engagement: 'employee' | 'contractor' | null;
  overridable: boolean;
};

export type BulkResult = {
  unreachable: string[];
  changed: number;
  leftOpen: Array<{ date: string; reason: string }>;
};

export type PublishSummary = {
  weekStart: string;
  ready: number;
  remainingDrafts: number;
  open: number;
  alreadyPublished: number;
  caregivers: number;
  /** Being told by email and in the app by publishing now, by name. */
  notified: string[];
  /** Has a working account and visits this week that were published before. */
  publishedEarlier: string[];
  /** Has visits this week, but no working sign-in account, so someone has to phone them. */
  unreachable: string[];
  conflicts: Array<{ visitId: string; date: string; clientName: string; message: string }>;
};

const FIELD_OF = {
  date: 'date',
  time: 'startMinute',
  caregiver: 'caregiverId',
  service: 'service',
  location: 'locationId',
  instructions: 'instructions',
} as const;
type ChangedField = keyof typeof FIELD_OF;
export const CHANGED_FIELDS = Object.keys(FIELD_OF) as ChangedField[];

function inOrder(a: Visit, b: Visit): number {
  return a.date.localeCompare(b.date) || a.startMinute - b.startMinute || a.id.localeCompare(b.id);
}

const nameOf = (person: { name: string }) => person.name;

const MAX_SERIES_DAYS = 2 * 366;

export class SchedulingService implements FutureVisits {
  constructor(
    private readonly editor: VisitEditor,
    private readonly seriesKind: Kind<VisitSeries>,
    private readonly generator: SeriesGenerator,
    private readonly notices: VisitNotices,
    private readonly records: Records,
    private readonly clients: ClientLookup,
    private readonly caregivers: CaregiverLookup,
    private readonly clock: AgencyClock,
    private readonly authorizeSensitive: AuthorizeSensitive,
    private readonly staffNames: StaffNames,
    private readonly historicalMinutes: (
      tenantId: string,
      ids: string[],
    ) => Promise<Map<string, number>>,
  ) {}

  // VisitEditor still decides whether an override is necessary. Only serialize
  // requests that could actually use an administrative override.
  private async checkOverride(actor: ActorContext) {
    const permission = P.scheduling.assignments.override;
    if (hasPermission(actor.permissions, permission)) {
      await this.authorizeSensitive(actor, permission);
    }
  }

  async week(actor: ActorContext, date: string | null) {
    authorize(actor, P.scheduling.visits.read);
    const now = await this.clock.snapshot(actor.tenantId);
    const from = weekStart(date ?? now.date);
    const to = addDays(from, 6);
    const visits = await this.editor.kind.store.list(actor.tenantId, {
      between: { field: 'date', from, to },
    });
    visits.sort(inOrder);
    const board = await this.editor.board(actor.tenantId, {
      from,
      to,
      clientIds: visits.map((visit) => visit.clientId),
    });
    return {
      weekStart: from,
      today: now.date,
      visits: await this.views(actor.tenantId, visits, board, now),
    };
  }

  async get(actor: ActorContext, id: string): Promise<VisitView> {
    authorize(actor, P.scheduling.visits.read);
    return this.view(await this.records.require(this.editor.kind, actor.tenantId, id));
  }

  /** A client's visits, newest first. */
  async forClientPage(
    actor: ActorContext,
    clientId: string,
    query: { page: number; pageSize: number },
  ) {
    authorize(actor, P.scheduling.visits.read);
    const result = await this.editor.kind.store.page(actor.tenantId, {
      ...query,
      where: { clientId },
      orderBy: 'date',
      direction: 'desc',
    });
    const now = await this.clock.snapshot(actor.tenantId);
    const upcoming = result.items.filter((visit) => visit.date >= now.date || !isOver(visit, now));
    const board = upcoming.length > 0 ? await this.boardFor(upcoming) : null;
    return {
      totalItems: result.totalItems,
      items: await this.views(actor.tenantId, result.items, board, now),
    };
  }

  /** People who can be put on a visit, for the form. */
  async people(actor: ActorContext) {
    authorize(actor, P.scheduling.assignments.read);
    const { date } = await this.clock.now(actor.tenantId);
    const facts = await this.caregivers.facts(actor.tenantId);
    return facts
      .filter((item) => item.active)
      .map((item) => ({ id: item.id, name: item.name, engagement: engagementOn(item, date) }));
  }

  async check(actor: ActorContext, input: CheckVisit): Promise<CheckResult> {
    authorize(actor, P.scheduling.assignments.read);
    const board = await this.editor.board(actor.tenantId, {
      from: input.date,
      to: input.date,
      clientIds: [input.clientId],
      visitIds: input.visitId ? [input.visitId] : [],
    });
    const caregiver = board.caregivers.get(input.caregiverId);
    const result = board.check({ ...input, id: input.visitId }, input.caregiverId);
    const blocks = result.findings.filter((finding) => finding.severity === 'block');
    return {
      ...result,
      engagement: caregiver ? engagementOn(caregiver, input.date) : null,
      overridable:
        blocks.length > 0 && blocks.every((finding) => OVERRIDABLE.includes(finding.code)),
    };
  }

  create(actor: ActorContext, input: CreateVisit): Promise<VisitView> {
    authorize(actor, P.scheduling.visits.create);
    const { caregiverId, overrideReason, ...terms } = input;
    if (caregiverId) {
      authorize(actor, P.scheduling.assignments.assign);
    }
    assertTimes(terms);
    return this.records.run(async () => {
      if (caregiverId && overrideReason) await this.checkOverride(actor);
      await this.assertBookable(actor.tenantId, input);
      await this.clock.holdTimezone(actor.tenantId);
      const now = await this.clock.snapshot(actor.tenantId);
      assertDuration(input, now.timezone);
      if (input.date < now.date) {
        throw new ValidationError('Choose today or a later date');
      }
      const visit = this.records.build<Visit>(actor, {
        ...terms,
        seriesId: null,
        seriesDate: null,
        isException: false,
        status: 'scheduled',
        publishedAt: null,
        escalatedAt: null,
        cancelReason: null,
        extraTravelAgreed: false,
        moveNote: null,
        coverOwnerId: null,
        ...OPEN,
      });
      if (caregiverId) {
        await this.editor.lockCaregiver(actor.tenantId, caregiverId);
        const board = await this.boardFor([visit]);
        Object.assign(
          visit,
          this.editor.decide(actor, board, visit, caregiverId, 'assign', overrideReason),
        );
        this.editor.assertNotOver(visit, await this.clock.snapshot(actor.tenantId));
      }
      await this.editor.kind.store.insert(visit);
      await this.records.note(actor, 'scheduling.visit.created', 'Visit', visit.id);
      if (visit.overrideReason) {
        await this.records.note(
          actor,
          'scheduling.assignment.overridden',
          'Visit',
          visit.id,
          visit.overrideCodes,
        );
      }
      return this.view(visit);
    });
  }

  createSeries(actor: ActorContext, input: CreateSeries): Promise<Generated & { id: string }> {
    authorize(actor, P.scheduling.series.create);
    if (input.caregiverId) {
      authorize(actor, P.scheduling.assignments.assign);
    }
    assertTimes(input);
    if (input.endsOn !== null && input.endsOn < input.startsOn) {
      throw new ValidationError('The end date is before the start date');
    }
    if (input.endsOn !== null && daysBetween(input.startsOn, input.endsOn) > MAX_SERIES_DAYS) {
      throw new ValidationError(
        'A series can run for up to two years; leave the end blank instead',
      );
    }
    return this.records.run(async () => {
      await this.assertBookable(actor.tenantId, input);
      await this.clock.holdTimezone(actor.tenantId);
      const { date: today } = await this.clock.now(actor.tenantId);
      if (input.startsOn < today) {
        throw new ValidationError('Choose today or a later date');
      }
      if (input.caregiverId) {
        await this.assertSeriesCaregiver(actor.tenantId, input.caregiverId, input.startsOn);
      }
      return this.startSeries(actor, input);
    });
  }

  update(
    actor: ActorContext,
    id: string,
    input: UpdateVisit,
  ): Promise<{ visit: VisitView } & BulkResult> {
    authorize(actor, P.scheduling.visits.update);
    const {
      scope,
      version,
      overrideReason,
      changeReason,
      confirmedTimes,
      caregiverId,
      date,
      ...terms
    } = input;
    return retryWhenBusy(() =>
      this.records.run(async () => {
        // Read first to learn the series, which is always locked before its visits.
        const seen = await this.records.require(this.editor.kind, actor.tenantId, id);
        // An edit can reuse the previous reason on this visit or any series member.
        if (caregiverId && (overrideReason || seen.overrideReason || scope !== 'this')) {
          await this.checkOverride(actor);
        }
        const parts = scope === 'this' ? null : await this.lockSeries(actor, seen);
        const from = parts ? (await this.clock.now(actor.tenantId)).date : null;
        const held =
          parts && from
            ? await this.lockUpcoming(actor.tenantId, parts, id, from)
            : [await this.editor.lock(actor.tenantId, id)];
        await this.clock.holdTimezone(actor.tenantId);
        const now = await this.clock.snapshot(actor.tenantId);
        const { date: today } = now;
        // A different local day changes which rows belong in the lock set.
        if (from && from !== today) throw new BusyError();
        const visit = this.pick(held, id, version, today);
        await this.editor.assertLocation(actor.tenantId, visit.clientId, input.locationId);
        const asked = { ...terms, date, caregiverId };
        const changed = proposal(visit, asked);
        // Older visits can be 24 hours long or have no service. They stay as they are until
        // someone changes that, so that they can still be opened, moved or reassigned.
        if ('startMinute' in changed || 'date' in changed) assertDuration(input, now.timezone);
        if (visit.service && !terms.service) {
          throw new ValidationError('Enter the service');
        }
        if ('caregiverId' in changed) {
          authorize(actor, P.scheduling.assignments.assign);
          if (caregiverId) {
            this.editor.assertNotOver(visit, now);
            this.editor.assertNotOver({ ...terms, date }, now);
          }
        }
        // Saving it would only mark it as edited on its own, and later series changes skip those.
        if (!parts && Object.keys(changed).length === 0) {
          return { visit: await this.view(visit), changed: 0, leftOpen: [], unreachable: [] };
        }
        let result: BulkResult = { changed: 1, leftOpen: [], unreachable: [] };
        if (!parts) {
          if (date < today) {
            throw new ValidationError('Choose today or a later date');
          }
          result.unreachable = await this.updateOne(
            actor,
            visit,
            { ...terms, date },
            caregiverId,
            overrideReason,
            changeReason,
          );
        } else {
          if ('date' in changed) {
            throw new ValidationError('Only a single visit can move to another date');
          }
          if (Object.keys(changed).length === 0) {
            throw new ValidationError(
              'Nothing was changed. Only what you change here is applied to the other visits',
            );
          }
          if (changed.caregiverId) {
            await this.assertSeriesCaregiver(actor.tenantId, changed.caregiverId, visit.date);
          }
          result = await this.updateMany(
            actor,
            { parts, held, visit },
            scope === 'all' ? null : visit.date,
            changed,
            changeReason,
            confirmedTimes,
          );
        }
        // Read again: withdrawing its offers can have escalated it.
        const after = await this.records.require(this.editor.kind, actor.tenantId, id);
        return { visit: await this.view(after), ...result };
      }),
    );
  }

  cancel(
    actor: ActorContext,
    id: string,
    input: { reason: string; scope: Scope; version: number },
  ): Promise<BulkResult> {
    authorize(actor, P.scheduling.visits.cancel);
    return retryWhenBusy(() =>
      this.records.run(async () => {
        const seen = await this.records.require(this.editor.kind, actor.tenantId, id);
        const { date: today } = await this.clock.now(actor.tenantId);
        const parts = input.scope === 'this' ? null : await this.lockSeries(actor, seen);
        const held = parts
          ? await this.lockUpcoming(actor.tenantId, parts, id, today)
          : [await this.editor.lock(actor.tenantId, id)];
        const visit = this.pick(held, id, input.version, today);
        const patch = { status: 'cancelled' as const, cancelReason: input.reason.trim() };
        const from = input.scope === 'all' ? today : visit.date;
        const targets = held.filter((target) => target.date >= from);
        const batch: VisitChange[] = [];
        for (const target of targets) {
          const fields = parts ? patch : { ...patch, isException: visit.seriesId !== null };
          await this.editor.save(actor, target, fields, 'cancelled', batch);
        }
        const unreachable = await this.notices.changedTogether(actor, batch);
        for (const part of parts ?? []) {
          await this.endSeries(actor, part, addDays(from, -1));
        }
        return { changed: targets.length, leftOpen: [], unreachable };
      }),
    );
  }

  /** Preview the same field changes and eligibility decisions as a series save. */
  async timeImpact(
    actor: ActorContext,
    id: string,
    input: {
      startMinute: number;
      endMinute: number;
      scope: Exclude<Scope, 'this'>;
      caregiverId?: string | null | undefined;
      locationId?: string | undefined;
      service?: string | null;
      instructions?: string | null;
      version?: number;
      date?: string;
    },
  ): Promise<TimeImpact> {
    authorize(actor, P.scheduling.series.update);
    const { tenantId } = actor;
    const visit = await this.records.require(this.editor.kind, tenantId, id);
    const { root, later } = await this.partsOf(tenantId, visit);
    const parts = [root, ...later];
    const now = await this.clock.snapshot(tenantId);
    const visits = await this.editor.kind.store.list(tenantId, {
      where: { seriesId: parts.map((part) => part.id), status: 'scheduled' },
      between: { field: 'date', from: now.date },
    });
    const from = input.scope === 'all' ? now.date : visit.date;
    if (input.version !== undefined && visit.version !== input.version)
      throw new ConcurrentModificationError('Visit', id);
    if (input.date !== undefined && input.date !== visit.date)
      throw new ValidationError('Only a single visit can move to another date');
    const targets = this.targetsOf(visits, visit, from, now);
    const changed = proposal(visit, {
      date: visit.date,
      startMinute: input.startMinute,
      endMinute: input.endMinute,
      locationId: input.locationId ?? visit.locationId,
      caregiverId:
        input.caregiverId === undefined
          ? visit.caregiverId
          : input.caregiverId === 'open'
            ? null
            : input.caregiverId,
      service: input.service === undefined ? visit.service : input.service,
      instructions: input.instructions === undefined ? visit.instructions : input.instructions,
    });
    if ('caregiverId' in changed) authorize(actor, P.scheduling.assignments.assign);
    if (changed.caregiverId)
      await this.assertSeriesCaregiver(tenantId, changed.caregiverId, visit.date);
    if (changed.locationId)
      await this.editor.assertLocation(tenantId, visit.clientId, changed.locationId);
    const plan = await this.planSeries(actor, targets, changed, now);
    return this.impactOf(
      visit,
      this.partsFrom(parts, from),
      targets,
      from,
      input.scope,
      plan,
      changed,
    );
  }

  /** What was changed about a visit once it had been published, and why, newest first. */
  async history(actor: ActorContext, id: string) {
    authorize(actor, P.scheduling.visits.read);
    const { tenantId } = actor;
    const visit = await this.records.require(this.editor.kind, tenantId, id);
    const entries = await this.editor.history(tenantId, id);
    const seen = entries.flatMap((entry) => [entry.before, entry.after]);
    const known = (values: Array<string | null | undefined>) =>
      [...new Set(values)].filter((value): value is string => typeof value === 'string');
    const people = await this.caregivers.facts(tenantId, known(seen.map((s) => s.caregiverId)));
    const places = await this.clients.locations(tenantId, known(seen.map((s) => s.locationId)));
    const staff = await this.staffNames(
      tenantId,
      entries.map((entry) => entry.createdBy),
    );
    const text = (field: ChangedField, values: VisitChangeEntry['before']): string | null => {
      switch (field) {
        case 'time':
          return `${clockText(values.startMinute as number)}–${clockText(values.endMinute as number)}${
            (values.endMinute as number) > MINUTES_PER_DAY ? ' (next day)' : ''
          }`;
        case 'caregiver':
          return people.find((person) => person.id === values.caregiverId)?.name ?? null;
        case 'location':
          return places.find((place) => place.id === values.locationId)?.label ?? null;
        default:
          return values[field] ?? null;
      }
    };
    return Promise.all(
      entries.map(async (entry) => ({
        id: entry.id,
        reason: entry.reason,
        at: await this.clock.text(visit.tenantId, entry.createdAt),
        by: staff.get(entry.createdBy) ?? null,
        changes: CHANGED_FIELDS.filter((field) => FIELD_OF[field] in entry.after).map((field) => ({
          field,
          before: text(field, entry.before),
          after: text(field, entry.after),
        })),
      })),
    );
  }

  async publishSummary(actor: ActorContext, date: string): Promise<PublishSummary> {
    authorize(actor, P.scheduling.publication.publish);
    return (await this.publishable(actor.tenantId, date)).summary;
  }

  publish(actor: ActorContext, date: string): Promise<PublishSummary> {
    authorize(actor, P.scheduling.publication.publish);
    return retryWhenBusy(() =>
      this.records.run(async () => {
        const first = await this.publishable(actor.tenantId, date);
        const locked = new Set([...first.ready, ...first.unowned].map((visit) => visit.id));
        // Held still, then judged again on what is there now.
        await this.editor.kind.store.lockAll(actor.tenantId, [...locked]);
        await this.clock.holdTimezone(actor.tenantId);
        const {
          summary,
          ready: publishing,
          unowned,
        } = await this.publishable(actor.tenantId, date, locked);
        if (summary.conflicts.length > 0) {
          throw new ConflictError(
            'PUBLISH_CONFLICTS',
            `Resolve ${summary.conflicts.length} conflicts before publishing`,
          );
        }
        // A visit published before ownership was introduced may still need a finder.
        // Do not republish or re-notify it, or overwrite a concurrent handover.
        for (const visit of unowned.filter((item) => locked.has(item.id))) {
          await this.setCoverOwner(actor, visit.id, await this.editor.coverOwnerFor(actor, visit));
        }
        const now = this.records.now();
        for (const visit of publishing) {
          if (!visit.caregiverId) {
            // Coverage also needs to take responsibility for newly published open visits.
            await this.editor.save(actor, visit, { publishedAt: now }, 'published');
            continue;
          }
          // Written directly: the week gets one message, not one per visit.
          await this.records.change(
            this.editor.kind,
            actor,
            visit.id,
            visit.version,
            { publishedAt: now },
            'published',
          );
        }
        const told = publishing.filter((visit) => visit.caregiverId);
        await this.notices.published(actor.tenantId, told.sort(inOrder));
        return summary;
      }),
    );
  }

  // --- for other modules -------------------------------------------------------------------

  /** Coverage proposes; this commits. The visit is published so the caregiver is told. */
  async commitAssignment(
    actor: ActorContext,
    visitId: string,
    caregiverId: string,
    via: Via,
    version: number,
    overrideReason: string | null = null,
  ): Promise<Visit> {
    return this.records.run(async () => {
      if (overrideReason) await this.checkOverride(actor);
      const visit = await this.editor.lock(actor.tenantId, visitId);
      if (visit.version !== version) throw new ConcurrentModificationError('Visit', visitId);
      await this.clock.holdTimezone(actor.tenantId);
      this.editor.assertOngoing(visit, await this.clock.snapshot(actor.tenantId));
      if (visit.caregiverId) {
        throw new ConflictError('ALREADY_COVERED', 'Someone is already assigned to this visit');
      }
      await this.editor.lockCaregiver(actor.tenantId, caregiverId);
      const board = await this.boardFor([visit]);
      this.assertClientActive(board, visit.clientId);
      const assignment = this.editor.decide(actor, board, visit, caregiverId, via, overrideReason);
      const current = await this.clock.snapshot(actor.tenantId);
      this.editor.assertOngoing(visit, current);
      if (via === 'offer' && hasStarted(visit, current))
        throw new ValidationError('This visit has already started');
      return this.editor.save(
        actor,
        visit,
        {
          ...assignment,
          publishedAt: visit.publishedAt ?? this.records.now(),
          isException: visit.seriesId !== null,
        },
        'assigned',
      );
    });
  }

  /** Takes the caregiver, who called in, off the visit and leaves it open. */
  async release(actor: ActorContext, visitId: string, now: AgencyTime): Promise<Visit> {
    return this.records.run(async () => {
      const visit = await this.editor.lock(actor.tenantId, visitId);
      this.editor.assertOngoing(visit, now);
      return this.editor.save(
        actor,
        visit,
        { ...OPEN, isException: visit.seriesId !== null },
        'released',
        undefined,
        visit.caregiverId,
      );
    });
  }

  async escalate(actor: ActorContext, visitId: string): Promise<void> {
    const visit = await this.editor.lock(actor.tenantId, visitId);
    if (visit.status === 'scheduled' && !visit.caregiverId && !visit.escalatedAt) {
      await this.records.change(
        this.editor.kind,
        actor,
        visit.id,
        visit.version,
        { escalatedAt: this.records.now() },
        'escalated',
      );
    }
  }

  async clearEscalation(actor: ActorContext, visitId: string): Promise<void> {
    const visit = await this.editor.lock(actor.tenantId, visitId);
    if (visit.escalatedAt) {
      await this.records.change(
        this.editor.kind,
        actor,
        visit.id,
        visit.version,
        { escalatedAt: null },
        'escalationCleared',
      );
    }
  }

  /** Says who is finding cover for a visit, or that nobody is. */
  async setCoverOwner(actor: ActorContext, visitId: string, userId: string | null): Promise<void> {
    const visit = await this.editor.lock(actor.tenantId, visitId);
    if (visit.coverOwnerId !== userId) {
      await this.records.change(
        this.editor.kind,
        actor,
        visit.id,
        visit.version,
        { coverOwnerId: userId },
        'coverOwnerChanged',
      );
    }
  }

  /** The uncovered visits someone is finding cover for, locked. */
  async lockCoverOf(tenantId: string, userId: string): Promise<Visit[]> {
    const { store } = this.editor.kind;
    const now = await this.clock.snapshot(tenantId);
    const mine = (visit: Visit) =>
      visit.coverOwnerId === userId &&
      visit.status === 'scheduled' &&
      !visit.caregiverId &&
      !isOver(visit, now);
    const found = await store.list(tenantId, {
      where: { coverOwnerId: userId, status: 'scheduled' },
    });
    const ids = found.filter(mine).map((visit) => visit.id);
    return (await store.lockAll(tenantId, ids)).filter(mine);
  }

  /** Moves a visit along as it is worked. */
  async progress(
    actor: ActorContext,
    visitId: string,
    status: 'in_progress' | 'completed',
  ): Promise<void> {
    const visit = await this.editor.lock(actor.tenantId, visitId);
    await this.records.change(
      this.editor.kind,
      actor,
      visit.id,
      visit.version,
      { status },
      status === 'completed' ? 'completed' : 'started',
    );
  }

  /** Every visit dated in a range, in order. */
  async inRange(tenantId: string, from: string, to: string): Promise<Visit[]> {
    const visits = await this.editor.kind.store.list(tenantId, {
      between: { field: 'date', from, to },
    });
    return visits.sort(inOrder);
  }

  lockVisit(tenantId: string, id: string): Promise<Visit> {
    return this.editor.lock(tenantId, id);
  }

  boardFor(visits: readonly Visit[]): Promise<Board> {
    const dates = visits.map((visit) => visit.date).sort();
    return this.editor.board(visits[0]?.tenantId as string, {
      from: dates[0] as string,
      to: dates.at(-1) as string,
      clientIds: visits.map((visit) => visit.clientId),
      visitIds: visits.map((visit) => visit.id),
    });
  }

  async find(tenantId: string, id: string): Promise<Visit | null> {
    return this.editor.kind.store.find(tenantId, id);
  }

  /** Upcoming visits with nobody on them, or with something wrong. */
  /** Records that the client was told about long travel before this visit, and agreed to pay it. */
  setExtraTravel(
    actor: ActorContext,
    id: string,
    input: { agreed: boolean; version: number },
  ): Promise<VisitView> {
    authorize(actor, P.scheduling.visits.update);
    return this.records.run(async () => {
      const visit = await this.editor.lock(actor.tenantId, id);
      if (visit.status === 'cancelled') {
        throw new ValidationError('This visit was cancelled.');
      }
      const changed = await this.records.change(this.editor.kind, actor, id, input.version, {
        extraTravelAgreed: input.agreed,
      });
      return this.view(changed);
    });
  }

  /** Keeps what the family agreed beside a visit that moved. */
  async noteMove(actor: ActorContext, id: string, note: string): Promise<VisitView> {
    const visit = await this.editor.lock(actor.tenantId, id);
    const changed = await this.records.change(this.editor.kind, actor, id, visit.version, {
      moveNote: note,
    });
    return this.view(changed);
  }

  /** Area pairs without a drive time that the next four weeks' visits use. */
  async missingTravel(
    actor: ActorContext,
  ): Promise<Array<MissingPair & { firstAreaName: string; secondAreaName: string }>> {
    authorize(actor, P.agency.settings.read);
    const { date: today } = await this.clock.now(actor.tenantId);
    const visits = await this.editor.kind.store.list(actor.tenantId, {
      where: { status: 'scheduled' },
      between: { field: 'date', from: today, to: addDays(today, 28) },
    });
    if (visits.length === 0) {
      return [];
    }
    const { travel } = await this.boardFor(visits);
    const legs = visits.map((visit) => ({
      visitId: visit.id,
      caregiverId: visit.caregiverId,
      date: visit.date,
      startMinute: visit.startMinute,
      locationId: visit.locationId,
    }));
    return missingPairs(legs, travel).map((pair) => ({
      ...pair,
      firstAreaName: travel.areaName(pair.firstAreaId) ?? '',
      secondAreaName: travel.areaName(pair.secondAreaId) ?? '',
    }));
  }

  async needingCover(tenantId: string): Promise<VisitView[]> {
    const now = await this.clock.snapshot(tenantId);
    const found = await this.editor.kind.store.list(tenantId, {
      where: { status: 'scheduled' },
      // Also last night's, which can still be running.
      between: { field: 'date', from: addDays(now.date, -1), to: addDays(now.date, 28) },
    });
    const visits = found
      .filter((visit) => visit.date >= now.date || !isOver(visit, now))
      .sort(inOrder);
    if (visits.length === 0) {
      return [];
    }
    const views = await this.views(tenantId, visits, await this.boardFor(visits), now);
    return views.filter((visit) => !visit.caregiverId || visit.problems.length > 0);
  }

  /** Every visit planned or made at these addresses. */
  async atLocations(tenantId: string, locationIds: readonly string[]): Promise<Visit[]> {
    return locationIds.length === 0
      ? []
      : this.editor.kind.store.list(tenantId, { where: { locationId: [...locationIds] } });
  }

  /** A caregiver's own visits: only those published, and only theirs. */
  ownVisits(tenantId: string, caregiverId: string, from: string, to: string): Promise<Visit[]> {
    return this.editor.kind.store
      .list(tenantId, {
        where: { caregiverId, status: ['scheduled', 'in_progress', 'completed'] },
        between: { field: 'date', from, to },
        orderBy: 'date',
      })
      .then((visits) => visits.filter((visit) => visit.publishedAt).sort(inOrder));
  }

  /** Clients this caregiver has already visited. */
  async knownClients(tenantId: string, clientId: string): Promise<Set<string>> {
    const visits = await this.editor.kind.store.list(tenantId, {
      where: { clientId, status: 'completed' },
    });
    return new Set(visits.map((visit) => visit.caregiverId).filter((id) => id !== null));
  }

  forClient(tenantId: string, clientId: string, fromDate: string): Promise<AffectedVisit[]> {
    return this.affected(tenantId, { clientId }, fromDate);
  }

  forCaregiver(tenantId: string, caregiverId: string, fromDate: string, toDate: string) {
    // Also the evening before, whose visit may run past midnight.
    return this.affected(tenantId, { caregiverId }, addDays(fromDate, -1), toDate).then((items) =>
      items.filter((item) => item.date >= fromDate || item.endMinute > 1440),
    );
  }

  extendSeries(tenantId: string, seriesId: string): Promise<void> {
    return this.generator.extend(tenantId, seriesId);
  }

  async views(
    tenantId: string,
    visits: readonly Visit[],
    board: Board | null,
    current?: AgencyTime,
  ): Promise<VisitView[]> {
    const clients = await this.clients.facts(
      tenantId,
      visits.map((visit) => visit.clientId),
    );
    const places = await this.clients.locations(
      tenantId,
      visits.map((visit) => visit.locationId),
    );
    const people = await this.caregivers.facts(tenantId, [
      ...new Set(visits.map((visit) => visit.caregiverId).filter((id) => id !== null)),
    ]);
    const now = current ?? (await this.clock.snapshot(tenantId));
    // A reviewed historical booking can retain its interval after a timezone change.
    const recorded = await this.historicalMinutes(
      tenantId,
      visits.filter((v) => v.date < now.date).map((v) => v.id),
    );
    return visits.map((visit) => {
      const ended = isOver(visit, now);
      // A day gone by is history, not a problem to solve.
      const current = visit.date >= now.date || !ended;
      const place = places.find((item) => item.id === visit.locationId);
      const client = clients.find((item) => item.id === visit.clientId);
      return {
        ...visit,
        clientName: client?.name ?? '',
        priority: client?.priority ?? 'EP1',
        caregiverName: people.find((item) => item.id === visit.caregiverId)?.name ?? null,
        locationLabel: place?.label ?? '',
        address: place?.address ?? '',
        scheduledMinutes: recorded.get(visit.id) ?? elapsedMinutes(now.timezone, visit),
        started: hasStarted(visit, now),
        ended,
        problems: board && current ? board.problems(visit) : [],
        warnings: board && current ? board.warnings(visit) : [],
      };
    });
  }

  // --- internals ---------------------------------------------------------------------------

  private async view(visit: Visit): Promise<VisitView> {
    const [view] = await this.views(visit.tenantId, [visit], await this.boardFor([visit]));
    return view as VisitView;
  }

  private async assertBookable(
    tenantId: string,
    input: { clientId: string; locationId: string },
  ): Promise<void> {
    // Held so the client's status cannot change while visits are added.
    if (!(await this.clients.lock(tenantId, input.clientId))) {
      throw new ValidationError('Unknown client');
    }
    const [client] = await this.clients.facts(tenantId, [input.clientId]);
    if (!client?.active) {
      throw new ValidationError(
        `Visits cannot be added while the client is ${client?.statusLabel}`,
      );
    }
    await this.editor.assertLocation(tenantId, input.clientId, input.locationId);
  }

  private assertClientActive(board: Board, clientId: string): void {
    const client = board.client(clientId);
    if (!client?.active) {
      throw new ValidationError(`The client is ${client?.statusLabel ?? 'unknown'}`);
    }
  }

  /** As for one visit, but it may be open visits of the series that the saved caregiver would fill. */
  private assertSeriesAssignable(board: Board, clientId: string): void {
    const client = board.client(clientId);
    if (!client?.active) {
      throw new ValidationError(
        `Nobody can be assigned while the client is ${client?.statusLabel ?? 'unknown'}, and this change would assign a caregiver to visits that are open or have someone else. Change the visits one at a time instead`,
      );
    }
  }

  private async assertSeriesCaregiver(tenantId: string, id: string, date: string): Promise<void> {
    const [person] = await this.caregivers.facts(tenantId, [id]);
    if (!person) {
      throw new ValidationError('Unknown caregiver');
    }
    if (engagementOn(person, date) === 'contractor') {
      throw new ConflictError(
        'OFFER_REQUIRED',
        'Contractors must accept an offer before they are assigned',
      );
    }
  }

  private async startSeries(
    actor: ActorContext,
    input: CreateSeries,
  ): Promise<Generated & { id: string; series: VisitSeries }> {
    const series = await this.records.create(this.seriesKind, actor, {
      clientId: input.clientId,
      locationId: input.locationId,
      caregiverId: input.caregiverId,
      weekdays: [...new Set(input.weekdays)].sort(),
      startMinute: input.startMinute,
      endMinute: input.endMinute,
      service: input.service,
      instructions: input.instructions,
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      generatedThrough: null,
      rootId: null,
    });
    const generated = await this.generator.generate(actor, series);
    await this.generator.scheduleExtension(actor.tenantId, series.id, this.records.now());
    return { id: series.id, series, ...generated };
  }

  /**
   * Every part of the series a visit belongs to, in order and locked: "this and future" splits
   * one arrangement into several. The first part is locked first, so nobody can split another
   * off meanwhile.
   */
  private async lockSeries(actor: ActorContext, visit: Visit): Promise<VisitSeries[]> {
    authorize(actor, P.scheduling.series.update);
    const { store } = this.seriesKind;
    const { root, later } = await this.partsOf(actor.tenantId, visit, (id) =>
      store.lock(actor.tenantId, id),
    );
    const parts = await store.lockAll(
      actor.tenantId,
      later.map((part) => part.id),
    );
    return [root, ...parts].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  }

  private async partsOf(
    tenantId: string,
    visit: Visit,
    first = (id: string) => this.seriesKind.store.find(tenantId, id),
  ): Promise<{ root: VisitSeries; later: VisitSeries[] }> {
    const { store } = this.seriesKind;
    const own = visit.seriesId ? await store.find(tenantId, visit.seriesId) : null;
    const root = own ? await first(own.rootId ?? own.id) : null;
    if (!root) {
      throw new ValidationError('This visit is not part of a series');
    }
    return { root, later: await store.list(tenantId, { where: { rootId: root.id } }) };
  }

  /** The parts of a series that have days from this one on. */
  private partsFrom(parts: readonly VisitSeries[], from: string): VisitSeries[] {
    return parts.filter((part) => part.endsOn === null || part.endsOn >= from);
  }

  /**
   * The visits a series change applies to. Those edited on their own are left alone, except the
   * one being edited now, and so are those already over.
   */
  private targetsOf(
    visits: readonly Visit[],
    chosen: Visit,
    from: string,
    now: AgencyTime,
  ): Visit[] {
    return [
      chosen,
      ...visits.filter(
        (visit) =>
          visit.id !== chosen.id && visit.date >= from && !visit.isException && !isOver(visit, now),
      ),
    ].sort(inOrder);
  }

  /** Show all existing ranges, including any that already match the proposed one. */
  private impactOf(
    chosen: Visit,
    parts: readonly VisitSeries[],
    targets: readonly Visit[],
    from: string,
    scope: Exclude<Scope, 'this'>,
    {
      affected,
      lostAssignments,
      removesAssignment,
    }: Pick<TimeImpact, 'affected' | 'lostAssignments'> & { removesAssignment: boolean },
    changed: Partial<VisitEdit>,
  ): TimeImpact {
    const found = new Map<string, TimeGroup>();
    const add = (
      { startMinute, endMinute }: Pick<VisitTerms, 'startMinute' | 'endMinute'>,
      visits: number,
      first: string,
      last: string | null,
    ) => {
      const key = `${startMinute}-${endMinute}`;
      const group = found.get(key) ?? { startMinute, endMinute, visits: 0, from: first, to: last };
      group.visits += visits;
      group.from = first < group.from ? first : group.from;
      group.to = last === null || group.to === null ? null : last > group.to ? last : group.to;
      found.set(key, group);
    };
    for (const target of targets) {
      add(target, 1, target.date, target.date);
    }
    for (const part of parts) {
      // It still has to make visits, which would get the new times as well.
      if (part.endsOn === null || (part.generatedThrough ?? '') < part.endsOn) {
        add(part, 0, part.startsOn < from ? from : part.startsOn, part.endsOn);
      }
    }
    const groups = [...found.values()].sort(
      (a, b) => a.from.localeCompare(b.from) || a.startMinute - b.startMinute,
    );
    if ((!('startMinute' in changed) || groups.length <= 1) && !removesAssignment) {
      return { groups, affected, lostAssignments, token: null };
    }
    const seen = targets.map((visit) => [
      visit.id,
      visit.version,
      visit.caregiverId,
      visit.date,
      visit.startMinute,
      visit.endMinute,
    ]);
    const future = parts
      .map((part) => [
        part.id,
        part.startsOn,
        part.endsOn,
        part.generatedThrough,
        part.startMinute,
        part.endMinute,
      ])
      .sort();
    return {
      groups,
      affected,
      lostAssignments,
      token: createHash('sha256')
        .update(
          JSON.stringify([
            chosen.id,
            scope,
            changed,
            affected,
            groups,
            seen,
            future,
            lostAssignments,
          ]),
        )
        .digest('hex'),
    };
  }

  /** Visits whose times differ get one range only when someone saw which ones, and agreed. */
  private async confirmTimes(
    actor: ActorContext,
    visit: Visit,
    next: Pick<VisitTerms, 'startMinute' | 'endMinute'> | null,
    { groups, token }: TimeImpact,
    confirmed: string | null,
  ): Promise<void> {
    if (!token) {
      if (confirmed) {
        throw new ConflictError(
          'TIMES_DIFFER',
          'The series changed. Review the times again before saving.',
        );
      }
      return;
    }
    const range = (item: NonNullable<typeof next>) =>
      `${clockText(item.startMinute)}–${clockText(item.endMinute)}`;
    const described = groups.map(
      (group) =>
        `${range(group)} (${group.visits} ${group.visits === 1 ? 'visit' : 'visits'}, ${dayText(group.from)}${
          group.to === group.from ? '' : group.to ? ` to ${dayText(group.to)}` : ' onwards'
        })`,
    );
    if (confirmed !== token) {
      throw new ConflictError(
        'TIMES_DIFFER',
        next
          ? `Nothing was saved yet. Review the times and affected assignments again. Current times: ${described.join(', ')}. Confirm to give all of them ${range(next)}`
          : 'Nothing was saved. Review the affected visits and assignments again before confirming.',
      );
    }
    await this.records.note(
      actor,
      next ? 'scheduling.series.timesReplaced' : 'scheduling.series.assignmentsReviewed',
      'Visit',
      visit.id,
      described,
    );
  }

  /**
   * The visits of these parts still to come, by the day they are on now, and the chosen visit.
   * One that was moved counts where it is, not where the series first put it.
   */
  private async lockUpcoming(
    tenantId: string,
    parts: readonly VisitSeries[],
    chosenId: string,
    today: string,
  ): Promise<Visit[]> {
    const { store } = this.editor.kind;
    const found = await store.list(tenantId, {
      where: { seriesId: parts.map((part) => part.id), status: 'scheduled' },
      between: { field: 'date', from: today },
    });
    const locked = await store.lockAll(tenantId, [...found.map((visit) => visit.id), chosenId]);
    return locked
      .filter(
        (visit) => visit.id === chosenId || (visit.status === 'scheduled' && visit.date >= today),
      )
      .sort(inOrder);
  }

  /** The visit someone is changing, if it is still as they saw it and can be changed. */
  private pick(held: readonly Visit[], id: string, version: number, today: string): Visit {
    const visit = held.find((item) => item.id === id);
    if (visit?.version !== version) {
      throw new ConcurrentModificationError('Visit', id);
    }
    this.editor.assertEditable(visit, today);
    return visit;
  }

  private async endSeries(actor: ActorContext, series: VisitSeries, last: string): Promise<void> {
    const fresh = await this.records.require(this.seriesKind, actor.tenantId, series.id);
    if (fresh.endsOn === null || fresh.endsOn > last) {
      await this.records.change(
        this.seriesKind,
        actor,
        series.id,
        fresh.version,
        { endsOn: last },
        'ended',
      );
    }
  }

  private async updateOne(
    actor: ActorContext,
    visit: Visit,
    terms: VisitTerms & { date: string },
    caregiverId: string | null,
    overrideReason: string | null,
    changeReason: string | null,
  ): Promise<string[]> {
    const next = { ...visit, ...terms };
    const changedTerms = termsChanged(visit, next);
    const sameCaregiver = caregiverId === visit.caregiverId;
    let assignment: Partial<Assignment> = {};
    if (!caregiverId) {
      assignment = OPEN;
    } else if (!sameCaregiver || changedTerms) {
      if (sameCaregiver && visit.assignedAs === 'contractor') {
        throw new ConflictError(
          'OFFER_REQUIRED',
          'The contractor accepted different details. Make the visit open and send a new offer.',
        );
      }
      await this.editor.lockCaregiver(actor.tenantId, caregiverId);
      const board = await this.boardFor([visit, next]);
      if (!sameCaregiver) {
        this.assertClientActive(board, visit.clientId);
      }
      // An override already given for this person still stands for the same problems.
      const reason = overrideReason ?? (sameCaregiver ? visit.overrideReason : null);
      assignment = this.editor.decide(actor, board, next, caregiverId, 'assign', reason);
      if (
        !sameCaregiver ||
        visit.date !== next.date ||
        visit.startMinute !== next.startMinute ||
        visit.endMinute !== next.endMinute
      ) {
        const current = await this.clock.snapshot(actor.tenantId);
        this.editor.assertNotOver(visit, current);
        this.editor.assertNotOver(next, current);
      }
    }
    const patch = {
      ...terms,
      ...assignment,
      isException: visit.isException || visit.seriesId !== null,
    };
    const batch: VisitChange[] = [];
    await this.editor.saveEdit(actor, visit, patch, changeReason, batch);
    return this.notices.changedTogether(actor, batch);
  }

  /** Use the same sequential eligibility decisions for review and save. Only the local board changes. */
  private async planSeries(
    actor: ActorContext,
    targets: Visit[],
    changed: Partial<VisitEdit>,
    now: AgencyTime,
  ) {
    const board = await this.boardFor(targets);
    if (changed.caregiverId && targets[0]) {
      this.assertSeriesAssignable(board, targets[0].clientId);
    }
    const changes = [];
    const result: BulkResult = { changed: 0, leftOpen: [], unreachable: [] };
    for (const target of targets) {
      const next: Visit = { ...target, ...changed };
      const { caregiverId } = next;
      const samePerson = caregiverId === target.caregiverId;
      if ('startMinute' in changed) assertDuration(next, now.timezone);
      let reason: string | null = null;
      let assignment: Partial<Assignment> = {};
      if (!samePerson || (caregiverId && termsChanged(target, next))) {
        assignment = OPEN;
        if (caregiverId) {
          if (!samePerson || 'startMinute' in changed) {
            this.editor.assertNotOver(target, now);
            this.editor.assertNotOver(next, now);
          }
          try {
            assignment = this.editor.decide(
              actor,
              board,
              next,
              caregiverId,
              'assign',
              // A reason given for one person says nothing about another.
              samePerson ? target.overrideReason : null,
            );
          } catch (error) {
            if (!(error instanceof DomainError)) {
              throw error;
            }
            reason = error.message;
            result.leftOpen.push({ date: target.date, reason: error.message });
          }
        }
      }
      const proposed = { ...next, ...assignment };
      board.put(proposed);
      changes.push({ target, assignment, reason, proposed });
    }
    const lostAssignments = changes.flatMap(({ target, proposed, reason }) =>
      target.caregiverId && !proposed.caregiverId
        ? [
            {
              visitId: target.id,
              date: target.date,
              startMinute: target.startMinute,
              endMinute: target.endMinute,
              caregiverName: board.caregivers.get(target.caregiverId)?.name ?? 'Assigned caregiver',
              reason: reason ?? 'Making this visit open',
            },
          ]
        : [],
    );
    const name = (id: string | null) =>
      id ? (board.caregivers.get(id)?.name ?? 'Assigned caregiver') : null;
    const affected = changes.map(({ target, proposed }) => ({
      visitId: target.id,
      date: target.date,
      startMinute: target.startMinute,
      endMinute: target.endMinute,
      before: name(target.caregiverId),
      after: name(proposed.caregiverId),
    }));
    const removesAssignment = changes.some(
      ({ target, proposed }) =>
        target.caregiverId !== null && target.caregiverId !== proposed.caregiverId,
    );
    return { changes, result, lostAssignments, affected, removesAssignment };
  }

  /**
   * Applies what was changed about one visit to the rest of its series, and nothing else: parts
   * and visits that differ in other ways stay different. From a date on, a part already running
   * is split there, so what came before keeps its own history. Null means the entire series.
   */
  private async updateMany(
    actor: ActorContext,
    { parts, held, visit }: { parts: VisitSeries[]; held: Visit[]; visit: Visit },
    splitOn: string | null,
    changed: Partial<VisitEdit>,
    changeReason: string | null,
    confirmedTimes: string | null,
  ): Promise<BulkResult> {
    const names = held
      .map((target) => ('caregiverId' in changed ? changed.caregiverId : target.caregiverId))
      .filter((id): id is string => typeof id === 'string');
    for (const id of [...new Set(names)].sort()) {
      await this.editor.lockCaregiver(actor.tenantId, id);
    }
    const now = await this.clock.snapshot(actor.tenantId);

    const from = splitOn ?? now.date;
    const targets = this.targetsOf(held, visit, from, now);
    const running = this.partsFrom(parts, from);
    const plan = await this.planSeries(actor, targets, changed, now);
    const { changes, result } = plan;
    const { startMinute, endMinute } = changed;
    const range =
      startMinute !== undefined && endMinute !== undefined ? { startMinute, endMinute } : null;
    const impact = this.impactOf(
      visit,
      running,
      targets,
      from,
      splitOn === null ? 'all' : 'future',
      plan,
      changed,
    );
    await this.confirmTimes(actor, visit, range, impact, confirmedTimes);
    const newSeries = new Map<string, string>();
    for (const part of running) {
      const next = { ...part, ...changed };
      if (splitOn === null || part.startsOn >= from) {
        await this.records.change(this.seriesKind, actor, part.id, part.version, changed);
        continue;
      }
      const later = await this.records.create(this.seriesKind, actor, {
        clientId: part.clientId,
        locationId: next.locationId,
        caregiverId: next.caregiverId,
        weekdays: part.weekdays,
        startMinute: next.startMinute,
        endMinute: next.endMinute,
        service: next.service,
        instructions: next.instructions,
        startsOn: from,
        endsOn: part.endsOn,
        generatedThrough: part.generatedThrough,
        rootId: part.rootId ?? part.id,
      });
      newSeries.set(part.id, later.id);
      await this.endSeries(actor, part, addDays(from, -1));
      await this.generator.scheduleExtension(actor.tenantId, later.id, this.records.now());
    }
    const seriesOf = (target: Visit) =>
      (target.date >= from && newSeries.get(target.seriesId ?? '')) || target.seriesId;

    const batch: VisitChange[] = [];
    for (const { target, assignment } of changes) {
      const next = { ...target, ...changed, ...assignment, seriesId: seriesOf(target) };
      const patch = { ...changed, seriesId: next.seriesId, ...assignment };
      if (Object.keys(editedFields(target, { ...target, ...patch })).length === 0) {
        await this.moveSeries(actor, target, next.seriesId);
        continue;
      }
      if (
        next.caregiverId &&
        ('startMinute' in changed || next.caregiverId !== target.caregiverId)
      ) {
        const current = await this.clock.snapshot(actor.tenantId);
        this.editor.assertNotOver(target, current);
        this.editor.assertNotOver(next, current);
      }
      await this.editor.saveEdit(actor, target, patch, changeReason, batch);
      result.changed += 1;
    }
    const chosen = new Set(targets.map((target) => target.id));
    for (const other of held.filter((item) => !chosen.has(item.id))) {
      // Unchanged, but part of the later series from here on.
      await this.moveSeries(actor, other, seriesOf(other));
    }
    result.unreachable = await this.notices.changedTogether(actor, batch);
    return result;
  }

  private async moveSeries(
    actor: ActorContext,
    visit: Visit,
    seriesId: string | null,
  ): Promise<void> {
    if (seriesId !== visit.seriesId) {
      await this.records.change(
        this.editor.kind,
        actor,
        visit.id,
        visit.version,
        { seriesId },
        'movedSeries',
      );
    }
  }

  /** Who publishing tells now, whose visits were published before, and who has to be phoned. */
  private async audience(
    tenantId: string,
    publishing: readonly Visit[],
    week: readonly Visit[],
  ): Promise<Pick<PublishSummary, 'notified' | 'publishedEarlier' | 'unreachable' | 'caregivers'>> {
    const now = new Set(publishing.map((visit) => visit.caregiverId));
    const included = new Set(publishing.map((visit) => visit.id));
    const everyone = week
      .filter((visit) => visit.publishedAt || included.has(visit.id))
      .map((visit) => visit.caregiverId)
      .filter((id) => id !== null);
    const people = await this.notices.audience(tenantId, [...new Set(everyone)]);
    const names = (told: boolean) =>
      people.filter((person) => person.reachable && now.has(person.id) === told).map(nameOf);
    const notified = names(true);
    return {
      notified,
      publishedEarlier: names(false),
      unreachable: people.filter((person) => !person.reachable).map(nameOf),
      caregivers: notified.length,
    };
  }

  private async publishable(
    tenantId: string,
    date: string,
    locked?: ReadonlySet<string>,
  ): Promise<{ summary: PublishSummary; ready: Visit[]; unowned: Visit[] }> {
    const from = weekStart(date);
    const to = addDays(from, 6);
    const now = await this.clock.snapshot(tenantId);
    const { date: today } = now;
    if (to < today) {
      throw new ValidationError('That week is over');
    }
    const visits = await this.editor.kind.store.list(tenantId, {
      between: { field: 'date', from, to },
    });
    // Keep earlier published visits in the audience, without publishing past drafts.
    const week = visits.filter((visit) => visit.status !== 'cancelled');
    const scheduled = week.filter((visit) => visit.status === 'scheduled' && visit.date >= today);
    const board = await this.editor.board(tenantId, { from, to });
    const views = await this.views(tenantId, scheduled, board, now);
    // Keep the whole week for the audience and conflict checks, but only count
    // drafts in this operation's lock set as ready to publish.
    const scope = views.filter((visit) => visit.publishedAt || !locked || locked.has(visit.id));
    const pending = scope.filter((visit) => !visit.publishedAt);
    const assigned = pending.filter((visit) => visit.caregiverId);
    return {
      ready: pending,
      unowned: views.filter(
        (visit) => visit.publishedAt && !visit.ended && !visit.caregiverId && !visit.coverOwnerId,
      ),
      summary: {
        weekStart: from,
        ready: assigned.length,
        remainingDrafts: views.length - scope.length,
        open: scope.filter((visit) => !visit.caregiverId).length,
        alreadyPublished: week.filter((visit) => visit.publishedAt && visit.caregiverId).length,
        ...(await this.audience(tenantId, assigned, week)),
        conflicts: pending
          .filter((visit) => visit.problems.length > 0)
          .map((visit) => ({
            visitId: visit.id,
            date: visit.date,
            clientName: visit.clientName,
            message: visit.problems.map((problem) => problem.message).join('. '),
          })),
      },
    };
  }

  private async affected(
    tenantId: string,
    where: { clientId: string } | { caregiverId: string },
    from: string,
    to?: string,
  ): Promise<Array<AffectedVisit & { endMinute: number }>> {
    const visits = await this.editor.kind.store.list(tenantId, {
      where: { ...where, status: 'scheduled' },
      between: { field: 'date', from, ...(to ? { to } : {}) },
    });
    visits.sort(inOrder);
    const clients = await this.clients.facts(
      tenantId,
      visits.map((visit) => visit.clientId),
    );
    return visits.map((visit) => ({
      visitId: visit.id,
      date: visit.date,
      startMinute: visit.startMinute,
      endMinute: visit.endMinute,
      clientName: clients.find((client) => client.id === visit.clientId)?.name ?? '',
    }));
  }
}
