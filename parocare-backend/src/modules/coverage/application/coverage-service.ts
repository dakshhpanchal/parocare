import type {
  CallOffLookup,
  CaregiverFacts,
  CaregiverLookup,
} from '../../../shared/application/ports.js';
import { authorize, type Kind, type Records } from '../../../shared/application/records.js';
import { hasPermission, Permission as P } from '../../../shared/auth/permissions.js';
import { addDays } from '../../../shared/eligibility/dates.js';
import type { Finding } from '../../../shared/eligibility/policy.js';
import {
  AuthorizationError,
  ConcurrentModificationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { Notifier, StaffDirectory } from '../../../shared/notifications/ports.js';
import type { Outbox } from '../../../shared/outbox/outbox.js';
import type { AgencyClock } from '../../../shared/time/agency-clock.js';
import {
  elapsedMinutes,
  resolvedRange,
  timeText,
  toInstant,
  visitText,
  type WallTime,
} from '../../../shared/time/zoned.js';
import { engagementOn, type Board, type Problem } from '../../scheduling/application/board.js';
import type { VisitChange } from '../../scheduling/application/ports.js';
import type {
  SchedulingService,
  VisitView,
} from '../../scheduling/application/scheduling-service.js';
import { HORIZON_DAYS } from '../../scheduling/application/series-generator.js';
import { hasStarted, isOver, termsChanged, type Visit } from '../../scheduling/domain/visit.js';
import { effectiveStatus, isLive, type CallOff, type Offer } from '../domain/coverage.js';

export const OFFER_LINK_LOST = 'coverage.offer.linkLost';
export const OFFER_DEADLINE = 'coverage.offer.deadlineReached';

const NOT_QUALIFIED: ReadonlyArray<Finding['code']> = [
  'credentialMissing',
  'credentialExpired',
  'skillMissing',
  'notEngaged',
];
const NOT_AVAILABLE: ReadonlyArray<Finding['code']> = [
  'unavailable',
  'availabilityUnknown',
  'timeOff',
  'doubleBooked',
  'calledOff',
  'notEngaged',
];

export type QueueStatus = 'uncovered' | 'offered' | 'accepted' | 'escalated' | 'problem';

/** Someone on staff who can find cover. */
export type CoverOwner = { id: string; name: string };

export type QueueItem = {
  visit: VisitView;
  priority: 'EP0' | 'EP1';
  reason: string;
  status: QueueStatus;
  pendingOffers: number;
  acceptedOffers: number;
  owner: CoverOwner | null;
};

/** The latest offer to someone for this visit, so nobody is asked twice by accident. */
export type LatestOffer = {
  status: Offer['status'] | 'ended';
  deadlineText: string;
  respondedText: string | null;
};

export type CallOffView = Pick<CallOff, 'id' | 'version' | 'reason' | 'correctionReason'> & {
  caregiverName: string;
  /** Null for older ones: only when they were entered is known. */
  receivedText: string | null;
  recordedText: string;
  recordedBy: string | null;
  correctedText: string | null;
  correctedBy: string | null;
};

export type Suggestion = {
  caregiverId: string;
  name: string;
  phone: string | null;
  engagement: 'employee' | 'contractor' | null;
  outcome: 'eligible' | 'warning' | 'blocked';
  reasons: string[];
  concerns: Array<{ severity: Finding['severity']; code: string; message: string }>;
  knownToClient: boolean;
  weeklyMinutesBefore: number;
  weeklyMinutesAfter: number;
  preferredWeeklyMinutes: number | null;
  /** Their other visits that day, so the knock-on effect is visible. */
  sameDay: Array<{ startMinute: number; endMinute: number }>;
  canSignIn: boolean;
  /** The areas the caregiver mainly covers, by name. */
  areas: string[];
  /** Estimated drive to the visit: from their previous visit that day, else from their nearest area. */
  travelMinutes: number | null;
  travelFrom: 'previousVisit' | 'area' | null;
  /** Null when nobody asked them, or when the reader may not see offers. */
  offer: LatestOffer | null;
};

export type OfferView = Offer & {
  canAnswer: boolean;
  caregiverName: string;
  deadlineText: string;
  /** When it was sent and, if so, answered, in the agency's time. */
  sentText: string;
  respondedText: string | null;
  /** When a confirmed offer stopped holding. */
  endedText: string | null;
};

export type OwnOffer = {
  id: string;
  status: Offer['status'];
  date: string;
  startMinute: number;
  endMinute: number;
  service: string | null;
  city: string;
  message: string | null;
  deadlineText: string;
  /** It was confirmed, but the visit is no longer theirs. */
  ended: boolean;
};

export class CoverageService {
  constructor(
    private readonly callOffs: Kind<CallOff>,
    private readonly offers: Kind<Offer>,
    private readonly scheduling: SchedulingService,
    private readonly caregivers: CaregiverLookup,
    private readonly cities: (
      tenantId: string,
      locationIds: string[],
    ) => Promise<Map<string, string>>,
    private readonly records: Records,
    private readonly clock: AgencyClock,
    private readonly notifier: Notifier,
    private readonly staff: () => StaffDirectory,
    private readonly outbox: Outbox,
    private readonly defaultDeadline: (tenantId: string) => Promise<number | null>,
  ) {}

  async queue(actor: ActorContext): Promise<QueueItem[]> {
    authorize(actor, P.coverage.callOffs.read);
    const now = this.records.now();
    const visits = await this.scheduling.needingCover(actor.tenantId);
    const where = { visitId: visits.map((visit) => visit.id) };
    const offers = await this.offers.store.list(actor.tenantId, { where });
    const pending = offers.filter((offer) => offer.status === 'pending');
    const responders = pending.length
      ? await this.responders(
          actor.tenantId,
          await this.caregivers.facts(
            actor.tenantId,
            pending.map((item) => item.caregiverId),
          ),
        )
      : new Set<string>();
    const callOffs = await this.callOffs.store.list(actor.tenantId, {
      where: { ...where, correctedAt: null },
    });
    const owners = await this.finders(actor.tenantId);
    // EP0 clients are never missed, so their visits come first; otherwise soonest first.
    const ordered = [...visits].sort(
      (a, b) => Number(a.priority !== 'EP0') - Number(b.priority !== 'EP0'),
    );
    return ordered.map((visit) => {
      const live = offers.filter(
        (offer) =>
          offer.visitId === visit.id &&
          isLive(offer, now) &&
          (offer.status === 'accepted' || responders.has(offer.caregiverId)),
      );
      const accepted = live.filter((offer) => offer.status === 'accepted').length;
      const callOff = callOffs.filter((item) => item.visitId === visit.id).at(-1);
      const status: QueueStatus = visit.caregiverId
        ? 'problem'
        : accepted
          ? 'accepted'
          : visit.escalatedAt
            ? 'escalated'
            : live.length
              ? 'offered'
              : 'uncovered';
      const problems = visit.problems.map((problem: Problem) => problem.message).join('. ');
      return {
        visit,
        priority: visit.priority,
        status,
        reason:
          [callOff && !visit.caregiverId ? `Call-off: ${callOff.reason}` : '', problems]
            .filter(Boolean)
            .join('. ') || 'Unassigned',
        pendingOffers: live.length - accepted,
        acceptedOffers: accepted,
        owner: owners.find((person) => person.id === visit.coverOwnerId) ?? null,
      };
    });
  }

  /** Answered to scheduling: who may not be put on these visits because they called off. */
  readonly standing: CallOffLookup = async (tenantId, { from, to, visitIds }) => {
    const where = { correctedAt: null };
    const found = [
      ...(await this.callOffs.store.list(tenantId, {
        where,
        between: { field: 'visitDate', from, to },
      })),
      ...(await this.callOffs.store.list(tenantId, {
        where: { ...where, visitId: [...visitIds] },
      })),
    ];
    return [...new Map(found.map((item) => [item.id, item])).values()].flatMap(
      ({ visitId, caregiverId, visitDate }) =>
        visitDate ? [{ visitId, caregiverId, date: visitDate }] : [],
    );
  };

  /**
   * The caregiver cannot come. The visit becomes open; nobody else is moved, and whoever records
   * it is finding cover until someone else takes over.
   */
  callOff(
    actor: ActorContext,
    visitId: string,
    input: {
      reason: string;
      /**
       * When the caregiver got in touch, in the agency's time. Null is just now, which is not
       * enough once the visit has started.
       */
      received: WallTime | null;
      version: number;
    },
  ): Promise<CallOff> {
    authorize(actor, P.coverage.callOffs.create);
    return this.records.run(async () => {
      const visit = await this.scheduling.lockVisit(actor.tenantId, visitId);
      if (!visit.caregiverId) {
        throw new ValidationError('Nobody is assigned to this visit');
      }
      if (visit.version !== input.version) {
        throw new ConcurrentModificationError('Visit', visitId);
      }
      const current = await this.clock.snapshot(actor.tenantId);
      const now = current.instant;
      if (visit.status === 'in_progress') {
        throw new ValidationError(
          'The caregiver has clocked in to this visit, so a call-off can’t be recorded for it',
        );
      }
      if (isOver(visit, current)) {
        throw new ValidationError('This visit is over, so a call-off can’t be recorded for it');
      }
      if (!input.received && hasStarted(visit, current)) {
        throw new ValidationError('This visit has started. Enter when the call came in');
      }
      const receivedAt = input.received ? toInstant(current.timezone, input.received) : now;
      if (receivedAt > now) {
        throw new ValidationError('The time the call was received can’t be in the future');
      }
      const earliest = this.earliestCall(visit, current.timezone);
      if (receivedAt < earliest) {
        throw new ValidationError(
          earliest.getTime() === visit.createdAt.getTime()
            ? 'The call can’t have come in before this visit was created. Check the date and time'
            : `The call can’t have come in more than ${HORIZON_DAYS / 7} weeks before the visit. Check the date`,
        );
      }
      const callOff = await this.records.create(this.callOffs, actor, {
        visitId,
        caregiverId: visit.caregiverId,
        reason: input.reason.trim(),
        receivedAt,
        visitDate: visit.date,
        correctedAt: null,
        correctedBy: null,
        correctionReason: null,
      });
      await this.endConfirmed(actor, visitId, null, 'Called off');
      await this.scheduling.release(actor, visitId, current);
      // Scheduling sets the owner of published visits on release.
      if (!visit.publishedAt) await this.takeOn(actor, visitId);
      await this.tellOffice(
        actor.tenantId,
        'Call-off recorded',
        `${this.when(visit)} now needs cover.`,
        visitId,
        actor.actorId,
      );
      return callOff;
    });
  }

  /**
   * A call-off that should not have been recorded. It stays in the history with why it was wrong,
   * and no longer keeps the caregiver off the visit. Nobody is put back by this: the office
   * assigns or offers again, and everything is checked as usual.
   */
  correctCallOff(
    actor: ActorContext,
    callOffId: string,
    input: { reason: string; version: number },
  ): Promise<void> {
    authorize(actor, P.coverage.callOffs.create);
    return this.records.run(async () => {
      const found = await this.records.require(this.callOffs, actor.tenantId, callOffId);
      const visit = await this.scheduling.lockVisit(actor.tenantId, found.visitId);
      const callOff = await this.callOffs.store.lock(actor.tenantId, callOffId);
      if (callOff?.correctedAt) {
        throw new ValidationError('This call-off was already corrected');
      }
      await this.records.change(
        this.callOffs,
        actor,
        callOffId,
        input.version,
        {
          correctedAt: this.records.now(),
          correctedBy: actor.actorId,
          correctionReason: input.reason.trim(),
        },
        'corrected',
      );
      await this.tellOffice(
        actor.tenantId,
        'Call-off corrected',
        `The call-off for ${this.when(visit)} was recorded by mistake.`,
        visit.id,
        actor.actorId,
      );
    });
  }

  async callOffsFor(actor: ActorContext, visitId: string): Promise<CallOffView[]> {
    authorize(actor, P.coverage.callOffs.read);
    const { tenantId } = actor;
    const items = await this.callOffs.store.list(tenantId, {
      where: { visitId },
      direction: 'desc',
    });
    const people = await this.caregivers.facts(
      tenantId,
      items.map((item) => item.caregiverId),
    );
    const staff = await this.staff().contacts(
      tenantId,
      items.flatMap((item) => [item.createdBy, item.correctedBy]).filter((id) => id !== null),
    );
    const nameOf = (id: string | null) => staff.find((person) => person.id === id)?.name ?? null;
    return Promise.all(
      items.map(async (item) => ({
        id: item.id,
        version: item.version,
        reason: item.reason,
        caregiverName: people.find((person) => person.id === item.caregiverId)?.name ?? '',
        receivedText: await this.textOf(tenantId, item.receivedAt),
        recordedText: await this.clock.text(tenantId, item.createdAt),
        recordedBy: nameOf(item.createdBy),
        correctedText: await this.textOf(tenantId, item.correctedAt),
        correctedBy: nameOf(item.correctedBy),
        correctionReason: item.correctionReason,
      })),
    );
  }

  /** Staff who can be responsible for finding cover. */
  async staffForCover(actor: ActorContext): Promise<CoverOwner[]> {
    authorize(actor, P.coverage.callOffs.read);
    return this.finders(actor.tenantId);
  }

  /** Hands finding cover to someone, or takes it on. */
  setOwner(
    actor: ActorContext,
    visitId: string,
    input: { userId: string | null; version: number },
  ): Promise<void> {
    authorize(actor, P.coverage.offers.create);
    return this.records.run(async () => {
      const visit = await this.scheduling.lockVisit(actor.tenantId, visitId);
      if (visit.version !== input.version) {
        throw new ConcurrentModificationError('Visit', visitId);
      }
      if (visit.status !== 'scheduled' || visit.caregiverId) {
        throw new ValidationError('This visit doesn’t need cover');
      }
      const { userId } = input;
      if (!userId && visit.publishedAt) {
        throw new ValidationError('Choose someone to take over this published visit');
      }
      if (userId && !(await this.canFind(actor.tenantId, userId))) {
        throw new ValidationError('Choose someone who can find cover');
      }
      if (
        userId &&
        visit.coverOwnerId &&
        !(await this.canFind(actor.tenantId, visit.coverOwnerId))
      ) {
        const [owner] = await this.staff().contacts(actor.tenantId, [userId]);
        await this.notifyHandover(
          actor.tenantId,
          visit.coverOwnerId,
          owner?.name ?? 'A colleague',
          [visit],
        );
      }
      await this.scheduling.setCoverOwner(actor, visitId, userId);
      if (userId && userId !== actor.actorId && userId !== visit.coverOwnerId) {
        await this.tellOwner(visit, userId);
      }
    });
  }

  private async responders(tenantId: string, people: readonly CaregiverFacts[]) {
    const users = new Set(await this.staff().holders(tenantId, P.selfService.offers.respond));
    return new Set(
      people
        .filter((person) => person.active && person.userId && users.has(person.userId))
        .map((person) => person.id),
    );
  }

  async suggestions(
    actor: ActorContext,
    visitId: string,
  ): Promise<{
    visit: VisitView;
    suggestions: Suggestion[];
    defaultDeadlineMinutes: number | null;
    owner: CoverOwner | null;
  }> {
    authorize(actor, P.coverage.suggestions.read);
    const visit = await this.scheduling.find(actor.tenantId, visitId);
    if (!visit) {
      throw new NotFoundError('Visit', visitId);
    }
    const board = await this.scheduling.boardFor([visit]);
    const known = await this.scheduling.knownClients(actor.tenantId, visit.clientId);
    const offers = await this.latestOffers(actor, visitId);
    // Nobody can be put on a visit while its client is not receiving care.
    const people = board.client(visit.clientId)?.active ? [...board.caregivers.values()] : [];
    const responders = await this.responders(actor.tenantId, people);
    const suggestions = people
      .filter(
        (person) => engagementOn(person, visit.date) !== 'contractor' || responders.has(person.id),
      )
      .filter((person) => person.active && person.id !== visit.caregiverId)
      .map((person): Suggestion => {
        const { findings, outcome } = board.check(visit, person.id);
        const before = board.weeklyMinutes(person.id, visit.date, visit.id);
        const found = new Set(findings.map((finding) => finding.code));
        const none = (codes: ReadonlyArray<Finding['code']>) =>
          !codes.some((code) => found.has(code));
        const reasons = [
          none(NOT_QUALIFIED) ? 'Qualified' : '',
          none(NOT_AVAILABLE) ? 'Available' : '',
          known.has(person.id) ? 'Known to client' : '',
        ].filter(Boolean);
        const area = board.travel.areaOf(visit.locationId);
        if (area && person.areaIds.includes(area)) {
          reasons.push('In their area');
        }
        const trip = this.estimate(board, person, visit, area);
        return {
          caregiverId: person.id,
          name: person.name,
          phone: person.phone,
          engagement: engagementOn(person, visit.date),
          outcome,
          reasons,
          concerns: findings,
          knownToClient: known.has(person.id),
          weeklyMinutesBefore: before,
          weeklyMinutesAfter: before + elapsedMinutes(board.timezone, visit),
          preferredWeeklyMinutes: person.preferredWeeklyMinutes,
          sameDay: board
            .othersOf(person.id, visit.id)
            .filter((other) => other.date === visit.date)
            .map(({ startMinute, endMinute }) => ({ startMinute, endMinute })),
          canSignIn: responders.has(person.id),
          areas: person.areaIds
            .map((id) => board.travel.areaName(id))
            .filter((name): name is string => name !== null),
          ...trip,
          offer: offers.get(person.id) ?? null,
        };
      });
    const rank = { eligible: 0, warning: 1, blocked: 2 };
    suggestions.sort(
      (a, b) =>
        rank[a.outcome] - rank[b.outcome] ||
        Number(b.knownToClient) - Number(a.knownToClient) ||
        (a.travelMinutes ?? Infinity) - (b.travelMinutes ?? Infinity) ||
        a.name.localeCompare(b.name),
    );
    const [view] = await this.scheduling.views(actor.tenantId, [visit], board);
    return {
      visit: view as VisitView,
      suggestions,
      defaultDeadlineMinutes: await this.defaultDeadline(actor.tenantId),
      owner:
        (await this.finders(actor.tenantId)).find((person) => person.id === visit.coverOwnerId) ??
        null,
    };
  }

  private async latestOffers(
    actor: ActorContext,
    visitId: string,
  ): Promise<Map<string, LatestOffer>> {
    if (
      !hasPermission(actor.permissions, P.coverage.offers.read) &&
      !hasPermission(actor.permissions, P.coverage.offers.create)
    ) {
      return new Map();
    }
    // Oldest first, so the latest to each person is what remains.
    const offers = await this.offers.store.list(actor.tenantId, { where: { visitId } });
    const latest = new Map(offers.map((offer) => [offer.caregiverId, offer]));
    const views = [...latest.values()].map(async (offer): Promise<[string, LatestOffer]> => [
      offer.caregiverId,
      {
        status: offer.endedAt ? 'ended' : effectiveStatus(offer, this.records.now()),
        deadlineText: await this.clock.text(actor.tenantId, offer.deadlineAt),
        respondedText: await this.textOf(actor.tenantId, offer.respondedAt),
      },
    ]);
    return new Map(await Promise.all(views));
  }

  /** The drive to a visit: from the caregiver's previous visit that day, or their nearest area. */
  private estimate(
    board: Board,
    person: CaregiverFacts,
    visit: Visit,
    area: string | null,
  ): Pick<Suggestion, 'travelMinutes' | 'travelFrom'> {
    const start = resolvedRange(board.timezone, visit).startMinute;
    const before = board
      .othersOf(person.id, visit.id)
      .filter((other) => other.date === visit.date)
      .map((other) => ({
        locationId: other.locationId,
        end: resolvedRange(board.timezone, other).endMinute,
      }))
      .filter((other) => other.end <= start)
      .sort((a, b) => b.end - a.end)[0];
    if (before) {
      return {
        travelMinutes: board.travel.between(board.travel.areaOf(before.locationId), area),
        travelFrom: 'previousVisit',
      };
    }
    const options = person.areaIds
      .map((home) => board.travel.between(home, area))
      .filter((minutes): minutes is number => minutes !== null);
    return options.length > 0
      ? { travelMinutes: Math.min(...options), travelFrom: 'area' }
      : { travelMinutes: null, travelFrom: null };
  }

  /** Puts an employee on an open visit. */
  assign(
    actor: ActorContext,
    visitId: string,
    input: { version: number; caregiverId: string; overrideReason: string | null },
  ): Promise<Visit> {
    authorize(actor, P.scheduling.assignments.assign);
    return this.scheduling.commitAssignment(
      actor,
      visitId,
      input.caregiverId,
      'assign',
      input.version,
      input.overrideReason,
    );
  }

  async offersFor(actor: ActorContext, visitId: string): Promise<OfferView[]> {
    authorize(actor, P.coverage.offers.read);
    const offers = await this.offers.store.list(actor.tenantId, {
      where: { visitId },
      direction: 'desc',
    });
    const people = await this.caregivers.facts(
      actor.tenantId,
      offers.map((offer) => offer.caregiverId),
    );
    const responders = await this.responders(actor.tenantId, people);
    const now = this.records.now();
    return Promise.all(
      offers.map(async (offer) => ({
        ...offer,
        canAnswer: effectiveStatus(offer, now) === 'pending' && responders.has(offer.caregiverId),
        status: effectiveStatus(offer, now),
        caregiverName: people.find((person) => person.id === offer.caregiverId)?.name ?? '',
        deadlineText: await this.clock.text(actor.tenantId, offer.deadlineAt),
        sentText: await this.clock.text(actor.tenantId, offer.createdAt),
        respondedText: await this.textOf(actor.tenantId, offer.respondedAt),
        endedText: await this.textOf(actor.tenantId, offer.endedAt),
      })),
    );
  }

  sendOffer(
    actor: ActorContext,
    visitId: string,
    input: {
      version: number;
      caregiverId: string;
      deadlineMinutes: number;
      message: string | null;
    },
  ): Promise<Offer> {
    authorize(actor, P.coverage.offers.create);
    return this.records.run(async () => {
      const visit = await this.scheduling.lockVisit(actor.tenantId, visitId);
      if (visit.version !== input.version) throw new ConcurrentModificationError('Visit', visitId);
      if (!(await this.caregivers.lock(actor.tenantId, input.caregiverId)))
        throw new ValidationError('Unknown caregiver');
      const board = await this.scheduling.boardFor([visit]);
      const person = board.caregivers.get(input.caregiverId);
      if (!person) {
        throw new ValidationError('Unknown caregiver');
      }
      if (engagementOn(person, visit.date) !== 'contractor') {
        throw new ValidationError('Offers are for contractors. Employees are assigned directly.');
      }
      // Hold access through creation, so deactivation cannot slip between the check and the offer.
      if (
        !person.userId ||
        !(await this.staff().holds(actor.tenantId, person.userId, P.selfService.offers.respond))
      ) {
        throw new ValidationError(
          `${person.name} needs an active sign-in account that can answer offers`,
        );
      }
      const now = this.records.now();
      await this.assertOpen(visit, now);
      if (!board.client(visit.clientId)?.active) {
        throw new ValidationError('The client is not active');
      }
      this.assertEligible(board.check(visit, person.id).findings);
      const start = await this.startOf(visit);
      const deadlineAt = new Date(now.getTime() + input.deadlineMinutes * 60_000);
      if (deadlineAt > start) {
        throw new ValidationError('The deadline must be before the visit starts');
      }
      const existing = await this.offers.store.list(actor.tenantId, {
        where: { visitId, caregiverId: person.id, status: ['pending', 'accepted'] },
      });
      for (const offer of existing) {
        if (isLive(offer, now)) {
          throw new ConflictError('OFFER_EXISTS', `${person.name} already has an offer`);
        }
        await this.close(actor, offer, 'expired', 'No response by the deadline');
      }
      const offer = await this.records.create(this.offers, actor, {
        visitId,
        caregiverId: person.id,
        message: input.message,
        deadlineAt,
        status: 'pending',
        respondedAt: null,
        closedReason: null,
        endedAt: null,
      });
      // A new offer gives the search another chance before it is escalated again.
      await this.scheduling.clearEscalation(actor, visitId);
      await this.takeOn(actor, visitId);
      await this.outbox.publish({
        tenantId: actor.tenantId,
        type: OFFER_DEADLINE,
        payload: { offerId: offer.id },
        occurredAt: deadlineAt,
      });
      await this.tellCaregiver(
        person,
        actor.tenantId,
        'Can you cover a visit?',
        `${this.when(visit)}. Please answer by ${await this.clock.text(actor.tenantId, deadlineAt)}.`,
      );
      return offer;
    });
  }

  /**
   * Moves an uncovered EP1 visit to another day once the family has agreed. EP0 visits are
   * never moved: they must be covered.
   */
  move(
    actor: ActorContext,
    visitId: string,
    input: {
      date: string;
      startMinute: number;
      endMinute: number;
      familyAgreement: string;
      version: number;
    },
  ): Promise<VisitView> {
    authorize(actor, P.scheduling.visits.update);
    return this.records.run(async () => {
      const visit = await this.scheduling.find(actor.tenantId, visitId);
      if (!visit) {
        throw new NotFoundError('Visit', visitId);
      }
      const [view] = await this.scheduling.views(actor.tenantId, [visit], null);
      if (view?.priority === 'EP0') {
        throw new ValidationError(
          `${view.clientName} is an EP0 client, so this visit can’t be moved. Find someone to cover it.`,
        );
      }
      if (visit.caregiverId) {
        throw new ValidationError(
          'Someone is already assigned to this visit, so it doesn’t need moving.',
        );
      }
      const note = input.familyAgreement.trim();
      if (!note) {
        throw new ValidationError('Write down what the family agreed to.');
      }
      if (input.date === visit.date && input.startMinute === visit.startMinute) {
        throw new ValidationError('Pick a different day or time.');
      }
      await this.scheduling.update(actor, visitId, {
        locationId: visit.locationId,
        service: visit.service,
        instructions: visit.instructions,
        startMinute: input.startMinute,
        endMinute: input.endMinute,
        date: input.date,
        caregiverId: null,
        scope: 'this',
        overrideReason: null,
        changeReason: note,
        confirmedTimes: null,
        version: input.version,
      });
      const dated = `${visit.date} ${timeText(visit.startMinute)}`;
      return this.scheduling.noteMove(actor, visitId, `Moved from ${dated}. ${note}`.slice(0, 500));
    });
  }

  withdraw(actor: ActorContext, offerId: string): Promise<void> {
    authorize(actor, P.coverage.offers.create);
    return this.records.run(async () => {
      const { offer, visit } = await this.lockOffer(actor.tenantId, offerId);
      if (!isLive(offer, this.records.now())) {
        throw new ValidationError('This offer is already closed');
      }
      await this.close(actor, offer, 'withdrawn', 'Withdrawn by the office');
      await this.tellWithdrawn(visit, offer.caregiverId);
      await this.escalateIfDry(actor, visit, actor.actorId);
    });
  }

  /** Gives the visit to whoever accepted, after checking again that they still can. */
  confirm(actor: ActorContext, offerId: string): Promise<void> {
    authorize(actor, P.coverage.offers.confirm);
    return this.records.run(async () => {
      const { offer, visit } = await this.lockOffer(actor.tenantId, offerId);
      if (offer.status !== 'accepted') {
        throw new ValidationError('Only an accepted offer can be confirmed');
      }
      await this.assertOpen(visit, this.records.now());
      // Nobody has the visit, so an earlier confirmation can't still count.
      await this.endConfirmed(actor, visit.id, null, 'Taken off the visit');
      // Closed first, so assigning does not withdraw the offer being confirmed.
      await this.close(actor, offer, 'confirmed', null);
      await this.scheduling.commitAssignment(
        actor,
        visit.id,
        offer.caregiverId,
        'offer',
        visit.version,
      );
    });
  }

  // --- the caregiver's side ----------------------------------------------------------------

  async ownOffers(actor: ActorContext, caregiverId: string): Promise<OwnOffer[]> {
    authorize(actor, P.selfService.offers.respond);
    const offers = await this.offers.store.list(actor.tenantId, {
      where: { caregiverId },
      direction: 'desc',
    });
    const { date: today } = await this.clock.now(actor.tenantId);
    const found: Array<{ offer: Offer; visit: Visit }> = [];
    for (const offer of offers.slice(0, 100)) {
      const visit = await this.scheduling.find(actor.tenantId, offer.visitId);
      if (visit && visit.date >= today) {
        found.push({ offer, visit });
      }
    }
    const cities = await this.cities(
      actor.tenantId,
      found.map(({ visit }) => visit.locationId),
    );
    return Promise.all(
      found.map(async ({ offer, visit }) => ({
        id: offer.id,
        status: effectiveStatus(offer, this.records.now()),
        date: visit.date,
        startMinute: visit.startMinute,
        endMinute: visit.endMinute,
        service: visit.service,
        // Who and where exactly stays private until the visit is theirs.
        city: cities.get(visit.locationId) ?? '',
        message: offer.message,
        deadlineText: await this.clock.text(actor.tenantId, offer.deadlineAt),
        ended: offer.endedAt !== null,
      })),
    );
  }

  respond(
    actor: ActorContext,
    caregiverId: string,
    offerId: string,
    answer: 'accepted' | 'declined',
  ): Promise<Offer['status']> {
    authorize(actor, P.selfService.offers.respond);
    return this.records.run(async () => {
      const { offer, visit } = await this.lockOffer(actor.tenantId, offerId, caregiverId);
      // The route's lookup may precede a wait on the visit. The caregiver and offer
      // are now locked, so the account link cannot change under this decision.
      const current = await this.caregivers.findByUser(actor.tenantId, actor.actorId);
      if (!current?.active || current.id !== caregiverId || offer.caregiverId !== caregiverId) {
        throw new NotFoundError('Offer', offerId);
      }
      if (
        !(await this.staff().holds(actor.tenantId, actor.actorId, P.selfService.offers.respond))
      ) {
        throw new AuthorizationError(P.selfService.offers.respond);
      }
      // A repeat is safe only for the currently authorized caregiver.
      if (offer.status === answer) return answer;
      const now = this.records.now();
      const status = effectiveStatus(offer, now);
      if (status === 'expired') {
        throw new ConflictError('OFFER_EXPIRED', 'The deadline for this offer has passed');
      }
      if (status !== 'pending') {
        throw new ConflictError('OFFER_CLOSED', `This offer is ${status}`);
      }
      await this.records.change(
        this.offers,
        actor,
        offer.id,
        offer.version,
        { status: answer, respondedAt: now },
        answer,
      );
      const [person] = await this.caregivers.facts(actor.tenantId, [caregiverId]);
      const name = person?.name ?? 'A caregiver';
      await this.tellOffice(
        actor.tenantId,
        answer === 'accepted' ? 'Offer accepted' : 'Offer declined',
        answer === 'accepted'
          ? `${name} accepted ${this.when(visit)}. Confirm it to finish.`
          : `${name} declined ${this.when(visit)}.`,
        visit.id,
      );
      if (answer === 'declined') {
        await this.escalateIfDry(actor, visit);
      }
      return answer;
    });
  }

  // --- events ------------------------------------------------------------------------------

  /** The deadline came. Silence never means yes. */
  async deadlineReached(tenantId: string, offerId: string): Promise<void> {
    const found = await this.offers.store.find(tenantId, offerId);
    if (found?.status !== 'pending') {
      return;
    }
    const { offer, visit } = await this.lockOffer(tenantId, offerId);
    if (offer.status !== 'pending') {
      return;
    }
    const actor = this.system(tenantId, offer.createdBy);
    await this.close(actor, offer, 'expired', 'No response by the deadline');
    await this.escalateIfDry(actor, visit);
  }

  /** Called with the caregiver locked. Close the old recipient's offers now, before
   * a replacement account can see them as actionable. Never wait for a visit here:
   * a response holds the visit first. Recheck cover from the durable event instead. */
  async accountDetached(actor: ActorContext, caregiverId: string, userId: string): Promise<void> {
    const { tenantId } = actor;
    const pending = await this.offers.store.list(tenantId, {
      where: { caregiverId, status: 'pending' },
    });
    const held = await this.offers.store.lockAll(
      tenantId,
      pending.map((o) => o.id),
    );
    for (const offer of held) {
      if (offer.status !== 'pending') continue;
      await this.close(actor, offer, 'withdrawn', 'Contractor sign-in account unlinked');
      await this.outbox.publish({
        tenantId,
        type: OFFER_LINK_LOST,
        occurredAt: this.records.now(),
        payload: {
          visitId: offer.visitId,
          offerId: offer.id,
          caregiverId,
          userId,
          changedBy: actor.actorId,
        },
      });
    }
  }

  async linkLost(tenantId: string, visitId: string, changedBy: string) {
    const visit = await this.scheduling.lockVisit(tenantId, visitId);
    await this.escalateIfDry(this.system(tenantId, changedBy, 'offer-link-lost'), visit);
  }

  /**
   * Someone on staff lost their account or some of their access. The visits they were finding
   * cover for go to whoever made that change, or to a colleague, and everyone in coverage hears.
   */
  async accessReduced(tenantId: string, userId: string, changedBy: string): Promise<void> {
    const personWithOffers = await this.caregivers.findByUser(tenantId, userId);
    if (
      personWithOffers &&
      !(await this.staff().holds(tenantId, userId, P.selfService.offers.respond))
    ) {
      const pending = await this.offers.store.list(tenantId, {
        where: { caregiverId: personWithOffers.id, status: 'pending' },
      });
      for (const candidate of pending.sort((a, b) => a.visitId.localeCompare(b.visitId))) {
        const { offer, visit } = await this.lockOffer(tenantId, candidate.id);
        if (offer.status !== 'pending') continue;
        // A link replacement may have committed between finding the old profile
        // and listing offers. Never withdraw a new recipient's fresh offer.
        if ((await this.caregivers.findByUser(tenantId, userId))?.id !== offer.caregiverId)
          continue;
        const actor = this.system(tenantId, changedBy, 'access-reduced');
        await this.close(actor, offer, 'withdrawn', 'Contractor can no longer answer offers');
        await this.escalateIfDry(actor, visit);
      }
    }
    if (await this.canFind(tenantId, userId)) {
      return;
    }
    const visits = await this.scheduling.lockCoverOf(tenantId, userId);
    if (visits.length === 0) {
      return;
    }
    const owner = await this.finderFor(tenantId, changedBy);
    const actor = this.system(tenantId, changedBy, 'access-reduced');
    for (const visit of visits) {
      await this.scheduling.setCoverOwner(actor, visit.id, owner.id);
    }
    await this.notifyHandover(tenantId, userId, owner.name, visits);
  }

  /** The transaction replacing the invalid owner also queues the notice. A competing
   * repair re-reads the new owner under the visit lock and has nothing left to send. */
  private async notifyHandover(
    tenantId: string,
    userId: string,
    newOwner: string,
    visits: Visit[],
  ) {
    const [person] = await this.staff().contacts(tenantId, [userId]);
    const [only] = visits;
    const what = visits.length === 1 && only ? this.when(only) : `${visits.length} visits`;
    await this.tellOffice(
      tenantId,
      'Someone else is finding cover now',
      `${person?.name ?? 'A colleague'} can no longer find cover. ${newOwner} is responsible for ${what} now.`,
      visits.length === 1 && only ? only.id : null,
    );
  }

  /** A visit changed: offers made for its old details no longer stand. */
  async visitChanged(actor: ActorContext, { before, after }: VisitChange): Promise<void> {
    // Whatever they were engaged as when it was confirmed: that can change afterwards.
    if (before.caregiverId !== after.caregiverId) {
      await this.endConfirmed(
        actor,
        after.id,
        after.caregiverId,
        after.caregiverId ? 'Someone else was assigned' : 'Taken off the visit',
      );
    }
    const over =
      after.status !== 'scheduled' || after.caregiverId !== null || termsChanged(before, after);
    if (!over) {
      return;
    }
    const offers = await this.offers.store.list(actor.tenantId, {
      where: { visitId: after.id, status: ['pending', 'accepted'] },
    });
    for (const offer of offers) {
      await this.close(
        actor,
        offer,
        'withdrawn',
        after.status === 'cancelled'
          ? 'The visit was cancelled'
          : after.caregiverId
            ? 'The visit was filled'
            : 'The visit changed',
      );
      await this.tellWithdrawn(before, offer.caregiverId);
    }
    if (offers.length > 0) {
      await this.escalateIfDry(actor, after, actor.actorId);
    }
  }

  // --- internals ---------------------------------------------------------------------------

  /** Visit first. For a response, lock the caregiver before the offer, as unlink does. */
  private async lockOffer(
    tenantId: string,
    offerId: string,
    respondingCaregiver?: string,
  ): Promise<{ offer: Offer; visit: Visit }> {
    const found = await this.records.require(this.offers, tenantId, offerId);
    const visit = await this.scheduling.lockVisit(tenantId, found.visitId);
    if (
      respondingCaregiver &&
      (found.caregiverId !== respondingCaregiver ||
        !(await this.caregivers.lock(tenantId, respondingCaregiver)))
    ) {
      throw new NotFoundError('Offer', offerId);
    }
    const offer = await this.offers.store.lock(tenantId, offerId);
    if (!offer) {
      throw new NotFoundError('Offer', offerId);
    }
    return { offer, visit };
  }

  private close(
    actor: ActorContext,
    offer: Offer,
    status: 'expired' | 'withdrawn' | 'confirmed',
    reason: string | null,
  ): Promise<Offer> {
    return this.records.change(
      this.offers,
      actor,
      offer.id,
      offer.version,
      { status, closedReason: reason },
      status,
    );
  }

  /**
   * Whoever had the visit through an offer no longer does, unless it is theirs still. That they
   * once did stays in the history.
   */
  private async endConfirmed(
    actor: ActorContext,
    visitId: string,
    holderId: string | null,
    reason: string,
  ): Promise<void> {
    const offers = await this.offers.store.list(actor.tenantId, {
      where: { visitId, status: 'confirmed', endedAt: null },
    });
    for (const offer of offers.filter((item) => item.caregiverId !== holderId)) {
      await this.records.change(
        this.offers,
        actor,
        offer.id,
        offer.version,
        { endedAt: this.records.now(), closedReason: reason },
        'ended',
      );
    }
  }

  /** Active staff who can send offers, by name. */
  private async finders(tenantId: string): Promise<CoverOwner[]> {
    const ids = await this.staff().holders(tenantId, P.coverage.offers.create);
    const people = ids.length > 0 ? await this.staff().contacts(tenantId, ids) : [];
    return people
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Held, so that nobody becomes responsible at the moment they lose the access for it. */
  private canFind(tenantId: string, userId: string): Promise<boolean> {
    return this.staff().holds(tenantId, userId, P.coverage.offers.create);
  }

  /** This person if they can find cover, or else the first by name who can. */
  private async finderFor(tenantId: string, preferredId: string): Promise<CoverOwner> {
    const people = await this.finders(tenantId);
    const first = people.filter((person) => person.id === preferredId);
    for (const person of [...first, ...people]) {
      if (await this.canFind(tenantId, person.id)) {
        return person;
      }
    }
    // The agency must keep an active owner. If the candidates just changed, retry
    // the outbox event rather than erase the last owner and mark the handover done.
    throw new ValidationError('An active staff member with permission to find cover is required');
  }

  /**
   * Makes sure someone is responsible for a visit that needs cover: who already is and still can,
   * or whoever made it need cover, or a colleague when they may not look for cover themselves.
   */
  async ownerFor(actor: ActorContext, visit: Visit): Promise<string> {
    const { tenantId, actorId } = actor;
    if (visit.coverOwnerId && (await this.canFind(tenantId, visit.coverOwnerId))) {
      return visit.coverOwnerId;
    }
    const owner = await this.finderFor(tenantId, actorId);
    if (visit.coverOwnerId)
      await this.notifyHandover(tenantId, visit.coverOwnerId, owner.name, [visit]);
    if (owner.id !== actorId) {
      await this.tellOwner(visit, owner.id);
    }
    return owner.id;
  }

  private async takeOn(actor: ActorContext, visitId: string): Promise<void> {
    const visit = await this.scheduling.lockVisit(actor.tenantId, visitId);
    await this.scheduling.setCoverOwner(actor, visitId, await this.ownerFor(actor, visit));
  }

  private async tellOwner(visit: Visit, userId: string): Promise<void> {
    const body = `${this.when(visit)} has no one yet.`;
    await this.notifier.notify({
      tenantId: visit.tenantId,
      userIds: [userId],
      category: 'coverage',
      title: 'You are finding cover for a visit',
      body: `${body}${await this.clientLine(visit.tenantId, visit.id)}`,
      emailBody: body,
      link: `/coverage/${visit.id}`,
      email: true,
    });
  }

  /** L3 applies to every visit, including one booked further ahead than the series horizon. */
  private earliestCall(visit: Visit, timezone: string): Date {
    const ahead = toInstant(timezone, {
      date: addDays(visit.date, -HORIZON_DAYS),
      minute: 0,
    });
    return visit.createdAt < ahead ? visit.createdAt : ahead;
  }

  private textOf(tenantId: string, instant: Date | null): Promise<string | null> {
    return instant ? this.clock.text(tenantId, instant) : Promise.resolve(null);
  }

  /** The last live offer ended without cover, however that came about. */
  private async escalateIfDry(actor: ActorContext, visit: Visit, except?: string): Promise<void> {
    const now = this.records.now();
    const offers = await this.offers.store.list(actor.tenantId, { where: { visitId: visit.id } });
    if (
      visit.status !== 'scheduled' ||
      visit.caregiverId ||
      visit.escalatedAt ||
      offers.some((o) => o.status === 'accepted')
    )
      return;
    const waiting = offers.filter((o) => isLive(o, now)).map((o) => o.caregiverId);
    if (
      waiting.length &&
      (await this.responders(actor.tenantId, await this.caregivers.facts(actor.tenantId, waiting)))
        .size
    )
      return;
    await this.scheduling.escalate(actor, visit.id);
    const owner = (await this.finders(actor.tenantId)).find(
      (person) => person.id === visit.coverOwnerId,
    );
    await this.tellOffice(
      actor.tenantId,
      'Visit still uncovered',
      `${this.when(visit)} has no one, and no offers are waiting. It needs a call. ${
        owner ? `${owner.name} is finding cover.` : 'Nobody is responsible for it yet.'
      }`,
      visit.id,
      except,
    );
  }

  private assertEligible(findings: readonly Finding[]): void {
    const blocks = findings.filter((finding) => finding.severity === 'block');
    if (blocks.length > 0) {
      throw new ValidationError(blocks.map((finding) => finding.message).join('. '));
    }
  }

  private async assertOpen(visit: Visit, now: Date): Promise<void> {
    if (visit.status !== 'scheduled') {
      throw new ValidationError(`This visit is ${visit.status.replace('_', ' ')}`);
    }
    if (visit.caregiverId) {
      throw new ConflictError('ALREADY_COVERED', 'Someone is already assigned to this visit');
    }
    if ((await this.startOf(visit)) <= now) {
      throw new ValidationError('This visit has already started');
    }
  }

  private startOf(visit: Visit): Promise<Date> {
    return this.clock.toInstant(visit.tenantId, { date: visit.date, minute: visit.startMinute });
  }

  private when(visit: Visit): string {
    return visitText(visit);
  }

  /** "Client: Margaret Chen.", for the in-app copy of an office notice. Email never names a client. */
  private async clientLine(tenantId: string, visitId: string | null): Promise<string> {
    const visit = visitId ? await this.scheduling.find(tenantId, visitId) : null;
    if (!visit) return '';
    const [view] = await this.scheduling.views(tenantId, [visit], null);
    return view ? ` Client: ${view.clientName}.` : '';
  }

  private system(tenantId: string, actorId: string, requestId = 'offer-deadline'): ActorContext {
    return { tenantId, actorId, roles: [], permissions: [], requestId };
  }

  private async tellOffice(
    tenantId: string,
    title: string,
    body: string,
    /** Null for more than one visit. */
    visitId: string | null,
    except?: string,
  ): Promise<void> {
    const holders = await this.staff().holders(tenantId, P.coverage.callOffs.read);
    await this.notifier.notify({
      tenantId,
      userIds: holders.filter((id) => id !== except),
      category: 'coverage',
      title,
      body: `${body}${await this.clientLine(tenantId, visitId)}`,
      emailBody: body,
      link: visitId ? `/coverage/${visitId}` : '/coverage',
      email: true,
    });
  }

  private async tellCaregiver(
    person: Pick<CaregiverFacts, 'userId'>,
    tenantId: string,
    title: string,
    body: string,
  ): Promise<void> {
    if (person.userId) {
      await this.notifier.notify({
        tenantId,
        userIds: [person.userId],
        category: 'coverage',
        title,
        body,
        link: '/my/offers',
        email: true,
      });
    }
  }

  private async tellWithdrawn(visit: Visit, caregiverId: string): Promise<void> {
    const [person] = await this.caregivers.facts(visit.tenantId, [caregiverId]);
    if (person) {
      await this.tellCaregiver(
        person,
        visit.tenantId,
        'An offer was withdrawn',
        `${this.when(visit)} no longer needs your cover.`,
      );
    }
  }
}
