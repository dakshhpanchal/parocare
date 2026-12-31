import type {
  CallOffLookup,
  CaregiverLookup,
  ClientLookup,
  TravelLookup,
} from '../../../shared/application/ports.js';
import type { Kind, Records } from '../../../shared/application/records.js';
import { hasPermission, Permission as P } from '../../../shared/auth/permissions.js';
import type { Finding, FindingCode } from '../../../shared/eligibility/policy.js';
import {
  AuthorizationError,
  ConflictError,
  DomainError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { AgencyClock, AgencyTime } from '../../../shared/time/agency-clock.js';
import {
  editedFields,
  isOver,
  OVERRIDABLE,
  type Visit,
  type VisitChangeEntry,
} from '../domain/visit.js';
import { Board, engagementOn, type BoardRange } from './board.js';
import type { CoverOwnerFor, VisitChange, VisitListener } from './ports.js';
import type { VisitNotices } from './visit-notices.js';

export type Assignment = Pick<
  Visit,
  'caregiverId' | 'assignedAs' | 'overrideCodes' | 'overrideReason' | 'overrideBy'
>;

export const OPEN: Assignment = {
  caregiverId: null,
  assignedAs: null,
  overrideCodes: [],
  overrideReason: null,
  overrideBy: null,
};

/** How an assignment came about. Only an accepted offer may assign a contractor. */
export type Via = 'assign' | 'offer';

export class AssignmentBlockedError extends DomainError {
  constructor(readonly findings: readonly Finding[]) {
    super('ASSIGNMENT_BLOCKED', 422, findings.map((item) => item.message).join('. '));
  }
}

/** Caregivers and families were told about a published visit, so a change to it needs a reason. */
export class ChangeReasonRequiredError extends DomainError {
  constructor() {
    super(
      'CHANGE_REASON_REQUIRED',
      422,
      'This changes a published visit. Say why, so that it can be looked up later.',
    );
  }
}

/** The changed fields before and after. A start says little without its end, so both are kept. */
function withWholeTimes(
  before: Visit,
  next: Visit,
  changed: Partial<Visit>,
): Pick<VisitChangeEntry, 'before' | 'after'> {
  const names = new Set(Object.keys(changed) as Array<keyof Visit>);
  if (names.has('startMinute') || names.has('endMinute')) {
    names.add('startMinute').add('endMinute');
  }
  const pick = (visit: Visit) => Object.fromEntries([...names].map((name) => [name, visit[name]]));
  return { before: pick(before), after: pick(next) };
}

/** The one place a visit is written, so every rule and notice applies however it changes. */
export class VisitEditor {
  constructor(
    readonly kind: Kind<Visit>,
    private readonly records: Records,
    private readonly clients: ClientLookup,
    private readonly caregivers: CaregiverLookup,
    private readonly travel: TravelLookup,
    private readonly clock: AgencyClock,
    private readonly notices: VisitNotices,
    private readonly listener: () => VisitListener,
    readonly coverOwnerFor: CoverOwnerFor,
    private readonly callOffs: () => CallOffLookup,
    private readonly changes: Kind<VisitChangeEntry>,
  ) {}

  board(tenantId: string, range: BoardRange) {
    return Board.load(
      {
        visits: this.kind.store,
        clients: this.clients,
        caregivers: this.caregivers,
        travel: this.travel,
        clock: this.clock,
        callOffs: this.callOffs(),
      },
      tenantId,
      range,
    );
  }

  async lock(tenantId: string, id: string): Promise<Visit> {
    const visit = await this.kind.store.lock(tenantId, id);
    if (!visit) {
      throw new NotFoundError('Visit', id);
    }
    return visit;
  }

  /** Work that has begun, and days gone by, stay as they were. */
  assertEditable(visit: Visit, today: string): void {
    if (visit.status !== 'scheduled') {
      throw new ValidationError(`This visit is ${visit.status.replace('_', ' ')}`);
    }
    if (visit.date < today) {
      throw new ValidationError('Past visits cannot be changed');
    }
  }

  /** A visit that has begun can still be called off or covered, until its time is up. */
  assertOngoing(visit: Visit, now: AgencyTime): void {
    if (visit.status !== 'scheduled') {
      throw new ValidationError(`This visit is ${visit.status.replace('_', ' ')}`);
    }
    this.assertNotOver(visit, now);
  }

  assertNotOver(visit: Pick<Visit, 'date' | 'endMinute'>, now: AgencyTime): void {
    if (isOver(visit, now)) {
      throw new ValidationError('This visit is over, so nobody can be assigned to it');
    }
  }

  async assertLocation(tenantId: string, clientId: string, locationId: string): Promise<void> {
    const [place] = await this.clients.locations(tenantId, [locationId]);
    if (place?.clientId !== clientId) {
      throw new ValidationError('Choose one of the client’s locations');
    }
  }

  /** Decides an assignment, or refuses it with the reasons. Hold the caregiver's lock. */
  decide(
    actor: ActorContext,
    board: Board,
    visit: Visit,
    caregiverId: string,
    via: Via,
    overrideReason: string | null,
  ): Assignment {
    const caregiver = board.caregivers.get(caregiverId);
    const type = caregiver ? engagementOn(caregiver, visit.date) : null;
    if (type === 'contractor' && via !== 'offer') {
      throw new ConflictError(
        'OFFER_REQUIRED',
        'Contractors must accept an offer before they are assigned',
      );
    }
    const blocks = board
      .check(visit, caregiverId)
      .findings.filter((finding) => finding.severity === 'block');
    if (blocks.length === 0) {
      return { ...OPEN, caregiverId, assignedAs: type };
    }
    const overridable = blocks.every((finding) => OVERRIDABLE.includes(finding.code));
    if (!overridable || !overrideReason?.trim()) {
      throw new AssignmentBlockedError(blocks);
    }
    if (!hasPermission(actor.permissions, P.scheduling.assignments.override)) {
      throw new AuthorizationError(P.scheduling.assignments.override);
    }
    return {
      caregiverId,
      assignedAs: type,
      overrideCodes: blocks.map((finding) => finding.code as FindingCode),
      overrideReason: overrideReason.trim(),
      overrideBy: actor.actorId,
    };
  }

  async lockCaregiver(tenantId: string, id: string): Promise<void> {
    if (!(await this.caregivers.lock(tenantId, id, 'assignment'))) {
      throw new ValidationError('Unknown caregiver');
    }
  }

  /**
   * Stores what a person changed about a visit by editing it. A published visit needs a reason,
   * which is kept with what each field was and became.
   */
  async saveEdit(
    actor: ActorContext,
    before: Visit,
    patch: Partial<Visit>,
    reason: string | null,
    batch?: VisitChange[],
  ): Promise<Visit> {
    const next = { ...before, ...patch };
    const changed = editedFields(before, next);
    const edited = Object.keys(changed).length > 0;
    if (edited && before.publishedAt && !reason?.trim()) {
      throw new ChangeReasonRequiredError();
    }
    const after = await this.save(actor, before, patch, 'updated', batch);
    if (edited && reason?.trim()) {
      await this.changes.store.insert(
        this.records.build<VisitChangeEntry>(actor, {
          visitId: before.id,
          reason: reason.trim(),
          ...withWholeTimes(before, next, changed),
        }),
      );
    }
    return after;
  }

  /** The reasons given for changing a visit, newest first. */
  history(tenantId: string, visitId: string): Promise<VisitChangeEntry[]> {
    return this.changes.store.list(tenantId, {
      where: { visitId },
      orderBy: 'seq',
      direction: 'desc',
    });
  }

  /** Stores a change to a locked visit and tells everyone concerned. */
  async save(
    actor: ActorContext,
    before: Visit,
    patch: Partial<Visit>,
    action = 'updated',
    /** Collects the change instead of announcing it, for a batch. */
    batch?: VisitChange[],
    /** Someone the office just spoke to, so there is no need to phone them about it. */
    spokenTo: string | null = null,
  ): Promise<Visit> {
    const changes = { ...patch };
    const next = { ...before, ...patch };
    // Only cover, or cancelling, ends an escalation here. A new offer does too, in coverage.
    if (before.escalatedAt && (next.caregiverId || next.status === 'cancelled')) {
      changes.escalatedAt = null;
    }
    // Finding cover is over once there is any, or once the visit is off.
    if (before.coverOwnerId && (next.caregiverId || next.status === 'cancelled')) {
      changes.coverOwnerId = null;
    }
    // Keep publication and ownership in one write. A second update can reacquire the
    // series foreign-key lock after taking the visit lock, reversing the series edit order.
    if (next.publishedAt && next.status === 'scheduled' && !next.caregiverId) {
      const owner = await this.coverOwnerFor(actor, next);
      if (owner !== before.coverOwnerId) {
        changes.coverOwnerId = owner;
        await this.records.note(actor, 'scheduling.visit.coverOwnerChanged', 'Visit', before.id, [
          'coverOwnerId',
        ]);
      }
    }
    const after = await this.records.change(
      this.kind,
      actor,
      before.id,
      before.version,
      changes,
      action,
    );
    if (patch.overrideReason) {
      await this.records.note(actor, 'scheduling.assignment.overridden', 'Visit', before.id, [
        ...after.overrideCodes,
      ]);
    }
    if (batch) {
      batch.push({ before, after });
    } else {
      await this.notices.changed(actor, { before, after }, spokenTo);
    }
    await this.listener()(actor, { before, after });
    return after;
  }
}
