import { createHash } from 'node:crypto';

import type {
  AffectedVisit,
  AgencyToday,
  AuthorizeSensitive,
  FutureVisits,
  KnownSkills,
  StaffNames,
} from '../../../shared/application/ports.js';
import {
  authorize,
  type Kind,
  type NewRecord,
  type Records,
} from '../../../shared/application/records.js';
import { Permission as P } from '../../../shared/auth/permissions.js';
import {
  credentialStatus,
  strongestCredentialStatus,
  type CredentialStatus,
} from '../../../shared/eligibility/credentials.js';
import {
  ConcurrentModificationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { Notifier } from '../../../shared/notifications/ports.js';
import { dayText } from '../../../shared/time/zoned.js';
import type { RecordMeta, RecordStore } from '../../../shared/persistence/record-store.js';
import { withSkillReplaced } from '../../../shared/text/keys.js';
import {
  assertAvailability,
  assertPeriod,
  assertReachable,
  credentialDetails,
  leavesAsRecorded,
  periodsOverlap,
  type Availability,
  type Caregiver,
  type Credential,
  type CredentialChange,
  type CredentialDetails,
  type CredentialType,
  type Engagement,
  type TimeOff,
} from '../domain/caregiver.js';

export type CaregiverStores = {
  caregivers: RecordStore<Caregiver>;
  engagements: RecordStore<Engagement>;
  credentialTypes: RecordStore<CredentialType>;
  credentials: RecordStore<Credential>;
  credentialHistory: RecordStore<CredentialChange>;
  availability: RecordStore<Availability>;
  timeOff: RecordStore<TimeOff>;
};

export type CaregiverInput = Omit<NewRecord<Caregiver>, 'userId'>;
export type EngagementInput = Pick<Engagement, 'type' | 'startsOn' | 'endsOn' | 'payRateCents'>;
export type CredentialTypeInput = Pick<CredentialType, 'name' | 'mandatory'>;
export type CredentialInput = Omit<
  NewRecord<Credential>,
  'caregiverId' | 'verifiedBy' | 'verifiedAt'
>;
export type AvailabilityInput = Pick<Availability, 'weekly' | 'exceptions'>;
export type TimeOffInput = Pick<TimeOff, 'startsOn' | 'endsOn' | 'reason'>;

/** Who did something is a name: null for someone who is not on the agency's staff. */
export type CredentialView = Omit<Credential, 'verifiedBy' | 'verifiedAt'> & {
  typeName: string;
  status: CredentialStatus;
  verified: boolean;
  verifiedBy: string | null;
  verifiedAt: string | null;
};
export type CredentialDetailsView = Omit<CredentialDetails, 'credentialTypeId'> & {
  typeName: string;
};
export type CredentialChangeView = {
  id: string;
  credentialId: string;
  typeName: string;
  event: CredentialChange['event'];
  before: CredentialDetailsView | null;
  after: CredentialDetailsView;
  changedAt: string;
  changedBy: string | null;
};
export type TimeOffView = Omit<TimeOff, 'decidedBy' | 'decidedAt'> & {
  caregiverName: string;
  decidedBy: string | null;
  decidedAt: string | null;
};
export type TimeOffImpact = {
  visits: AffectedVisit[];
  /** Sent back to approve the request. Stands for these visits at these times. */
  token: string;
};
/** Credential types by the strongest credential held of each, and mandatory ones not held. */
export type CredentialCounts = {
  expired: number;
  expiring: number;
  notYetValid: number;
  missingMandatory: number;
};
export type CaregiverSummary = Caregiver & {
  engagement: Engagement['type'] | null;
  /** Null for those who may not read credentials. */
  credentials: CredentialCounts | null;
};

export type CaregiverListQuery = {
  page: number;
  pageSize: number;
  direction: 'asc' | 'desc';
  search?: string;
  status?: Caregiver['status'];
  /** How they are engaged today. */
  engagement?: Engagement['type'];
  /** Those with at least one credential like this. */
  credentials?: CredentialFilter;
};

export const CREDENTIAL_FILTERS = ['expired', 'expiring', 'notYetValid', 'missing'] as const;
export type CredentialFilter = (typeof CREDENTIAL_FILTERS)[number];

export type AuthorizeLink = (actor: ActorContext, userId: string | null) => Promise<void>;

/** Creates a caregiver account and returns its id. Checks the actor may invite. */
export type InviteCaregiver = (
  actor: ActorContext,
  person: { email: string; name: string },
) => Promise<string>;

type Child = RecordMeta & { caregiverId: string };

function accountLinkAudit(before: Caregiver, after: Caregiver) {
  return {
    action: !after.userId ? 'accountUnlinked' : before.userId ? 'accountReplaced' : 'accountLinked',
    identifiers: { previousUserId: before.userId, userId: after.userId },
  };
}

function current(period: { startsOn: string; endsOn: string | null }, today: string): boolean {
  return period.startsOn <= today && (period.endsOn === null || period.endsOn >= today);
}

export class CaregiverService {
  private readonly caregiver: Kind<Caregiver>;
  private readonly engagement: Kind<Engagement>;
  private readonly credentialType: Kind<CredentialType>;
  private readonly credential: Kind<Credential>;
  private readonly credentialChange: Kind<CredentialChange>;
  private readonly availabilityKind: Kind<Availability>;
  private readonly timeOffKind: Kind<TimeOff>;

  constructor(
    stores: CaregiverStores,
    private readonly records: Records,
    private readonly visits: FutureVisits,
    private readonly today: AgencyToday,
    private readonly authorizeLink: AuthorizeLink,
    private readonly invite: InviteCaregiver,
    private readonly accountDetached: (
      actor: ActorContext,
      caregiverId: string,
      userId: string,
    ) => Promise<void>,
    private readonly notifier: Notifier,
    private readonly areas: (tenantId: string, ids: readonly string[]) => Promise<string[]>,
    private readonly authorizeSensitive: AuthorizeSensitive,
    private readonly skills: KnownSkills,
    private readonly staffNames: StaffNames,
  ) {
    const kind = <T extends RecordMeta>(
      store: RecordStore<T>,
      label: string,
      audit: string,
    ): Kind<T> => ({ store, label, audit: `caregivers.${audit}` });
    this.caregiver = kind(stores.caregivers, 'Caregiver', 'profile');
    this.engagement = kind(stores.engagements, 'Engagement', 'engagement');
    this.credentialType = kind(stores.credentialTypes, 'Credential type', 'credentialType');
    this.credential = kind(stores.credentials, 'Credential', 'credential');
    this.credentialChange = kind(
      stores.credentialHistory,
      'Credential change',
      'credentialHistory',
    );
    this.availabilityKind = kind(stores.availability, 'Availability', 'availability');
    this.timeOffKind = kind(stores.timeOff, 'Time off request', 'timeOff');
  }

  async list(
    actor: ActorContext,
    query: CaregiverListQuery,
  ): Promise<{ items: CaregiverSummary[]; totalItems: number }> {
    authorize(actor, P.caregivers.profiles.read);
    if (query.engagement) {
      authorize(actor, P.caregivers.engagements.read);
    }
    if (query.credentials) {
      authorize(actor, P.caregivers.credentials.read);
    }
    const { tenantId } = actor;
    const matching = await this.matching(tenantId, query);
    const result = await this.caregiver.store.page(tenantId, {
      page: query.page,
      pageSize: query.pageSize,
      orderBy: 'name',
      direction: query.direction,
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...(matching ? { id: matching } : {}),
      },
      ...(query.search ? { search: { text: query.search, fields: ['name', 'email'] } } : {}),
    });
    const ids = result.items.map((item) => item.id);
    const today = await this.today(tenantId);
    const engagements = actor.permissions.includes(P.caregivers.engagements.read)
      ? await this.engagement.store.list(tenantId, { where: { caregiverId: ids } })
      : [];
    const credentials = actor.permissions.includes(P.caregivers.credentials.read)
      ? await this.credentialCounts(tenantId, ids)
      : null;

    return {
      totalItems: result.totalItems,
      items: result.items.map((item) => ({
        ...item,
        engagement:
          engagements.find((one) => one.caregiverId === item.id && current(one, today))?.type ??
          null,
        credentials: credentials?.get(item.id) ?? null,
      })),
    };
  }

  /** The caregivers an engagement or credential filter leaves, or null without such a filter. */
  private async matching(tenantId: string, query: CaregiverListQuery): Promise<string[] | null> {
    if (!query.engagement && !query.credentials) {
      return null;
    }
    let ids = (await this.caregiver.store.list(tenantId)).map((person) => person.id);
    if (query.engagement) {
      const today = await this.today(tenantId);
      const engaged = new Set(
        (await this.engagement.store.list(tenantId, { where: { type: query.engagement } }))
          .filter((item) => current(item, today))
          .map((item) => item.caregiverId),
      );
      ids = ids.filter((id) => engaged.has(id));
    }
    if (query.credentials) {
      const kind = query.credentials === 'missing' ? 'missingMandatory' : query.credentials;
      const counts = await this.credentialCounts(tenantId, ids);
      ids = ids.filter((id) => (counts.get(id)?.[kind] ?? 0) > 0);
    }
    return ids;
  }

  private async credentialCounts(
    tenantId: string,
    caregiverIds: readonly string[],
  ): Promise<Map<string, CredentialCounts>> {
    const today = await this.today(tenantId);
    const mandatory = await this.credentialType.store.list(tenantId, {
      where: { mandatory: true },
    });
    const held = new Map<string, Map<string, Credential[]>>();
    for (const item of await this.credential.store.list(tenantId, {
      where: { caregiverId: [...caregiverIds] },
    })) {
      const types = held.get(item.caregiverId) ?? new Map<string, Credential[]>();
      types.set(item.credentialTypeId, [...(types.get(item.credentialTypeId) ?? []), item]);
      held.set(item.caregiverId, types);
    }
    return new Map(
      caregiverIds.map((id) => {
        const types = held.get(id) ?? new Map<string, Credential[]>();
        // A renewed credential supersedes the older one of its type.
        const statuses = [...types.values()].map((items) =>
          strongestCredentialStatus(items, today),
        );
        const having = (status: CredentialStatus) =>
          statuses.filter((item) => item === status).length;
        return [
          id,
          {
            expired: having('expired'),
            expiring: having('expiring'),
            notYetValid: having('notYetValid'),
            missingMandatory: mandatory.filter((type) => !types.has(type.id)).length,
          },
        ];
      }),
    );
  }

  /** Every caregiver with their current engagement, for import checks and exports. */
  async all(
    actor: ActorContext,
  ): Promise<(Caregiver & { engagement: Engagement['type'] | null })[]> {
    authorize(actor, P.caregivers.profiles.read);
    const { tenantId } = actor;
    const people = await this.caregiver.store.list(tenantId, { orderBy: 'name' });
    const today = await this.today(tenantId);
    const engagements = actor.permissions.includes(P.caregivers.engagements.read)
      ? await this.engagement.store.list(tenantId)
      : [];
    return people.map((person) => ({
      ...person,
      engagement:
        engagements.find((one) => one.caregiverId === person.id && current(one, today))?.type ??
        null,
    }));
  }

  get(actor: ActorContext, id: string): Promise<Caregiver> {
    authorize(actor, P.caregivers.profiles.read);
    return this.records.require(this.caregiver, actor.tenantId, id);
  }

  create(actor: ActorContext, input: CaregiverInput): Promise<Caregiver> {
    authorize(actor, P.caregivers.profiles.create);
    assertReachable({ ...input, userId: null });
    return this.records.run(async () => {
      const areaIds = await this.liveAreas(actor.tenantId, input.areaIds, []);
      const skills = await this.skills(actor.tenantId, input.skills, []);
      return this.records.create(this.caregiver, actor, {
        ...input,
        areaIds,
        skills,
        userId: null,
      });
    });
  }

  update(actor: ActorContext, id: string, input: CaregiverInput & { version: number }) {
    authorize(actor, P.caregivers.profiles.update);
    const { version, ...patch } = input;
    return this.records.run(async () => {
      const current = await this.records.require(this.caregiver, actor.tenantId, id);
      if (current.version !== version) {
        throw new ConcurrentModificationError(this.caregiver.label, id);
      }
      if (!leavesAsRecorded(current, patch)) {
        assertReachable({ ...patch, userId: current.userId });
      }
      const areaIds = await this.liveAreas(actor.tenantId, patch.areaIds, current.areaIds);
      const skills = await this.skills(actor.tenantId, patch.skills, current.skills);
      return this.records.change(
        this.caregiver,
        actor,
        id,
        version,
        { ...patch, areaIds, skills },
        (before, after) => ({
          action: 'updated',
          identifiers:
            [...before.areaIds].sort().join() === [...after.areaIds].sort().join()
              ? {}
              : { previousAreaIds: before.areaIds, areaIds: after.areaIds },
        }),
      );
    });
  }

  /** Caregivers who have an area among their usual ones. */
  async idsIn(tenantId: string, areaId: string): Promise<string[]> {
    const all = await this.caregiver.store.list(tenantId);
    return all.filter((person) => person.areaIds.includes(areaId)).map((person) => person.id);
  }

  /** Part of removing an area, which checks authority first. */
  async leaveArea(actor: ActorContext, areaId: string): Promise<void> {
    for (const id of (await this.idsIn(actor.tenantId, areaId)).sort()) {
      const person = await this.caregiver.store.lock(actor.tenantId, id);
      if (person) {
        const areaIds = person.areaIds.filter((item) => item !== areaId);
        await this.records.change(this.caregiver, actor, id, person.version, { areaIds }, () => ({
          action: 'areaRemoved',
          identifiers: { previousAreaIds: person.areaIds, areaIds },
        }));
      }
    }
  }

  /** Every caregiver with their skills. */
  async heldSkills(
    tenantId: string,
  ): Promise<Array<{ id: string; name: string; skills: readonly string[] }>> {
    const all = await this.caregiver.store.list(tenantId);
    return all.map(({ id, name, skills }) => ({ id, name, skills }));
  }

  /** Part of renaming or merging a skill, which checks authority first. */
  async replaceSkill(actor: ActorContext, from: string, to: string): Promise<void> {
    const ids = (await this.caregiver.store.list(actor.tenantId))
      .filter((person) => withSkillReplaced(person.skills, from, to))
      .map((person) => person.id);
    for (const id of ids.sort()) {
      const person = await this.caregiver.store.lock(actor.tenantId, id);
      const skills = person && withSkillReplaced(person.skills, from, to);
      if (skills) {
        await this.records.change(this.caregiver, actor, id, person.version, { skills }, () => ({
          action: 'skillReplaced',
          identifiers: { from, to },
        }));
      }
    }
  }

  /**
   * The areas to save. An area removed since it was saved is quietly dropped; any other
   * unknown area is refused.
   */
  private async liveAreas(
    tenantId: string,
    ids: readonly string[],
    saved: readonly string[],
  ): Promise<string[]> {
    const wanted = [...new Set(ids)];
    const live = new Set(await this.areas(tenantId, wanted));
    if (wanted.some((id) => !live.has(id) && !saved.includes(id))) {
      throw new ValidationError('One of those areas isn’t in your agency.');
    }
    return wanted.filter((id) => live.has(id));
  }

  /** Links the account a caregiver signs in with, or unlinks it with null. */
  linkAccount(
    actor: ActorContext,
    id: string,
    input: { userId: string | null; version: number },
  ): Promise<Caregiver> {
    // It decides whose records an account opens, so it is an account change.
    authorize(actor, P.caregivers.profiles.linkAccount);
    authorize(actor, P.identity.accounts.update);
    authorize(actor, P.caregivers.profiles.update);
    return this.records.run(async () => {
      await this.authorizeLink(actor, input.userId);
      const before = await this.caregiver.store.lock(actor.tenantId, id);
      if (!before) throw new NotFoundError('Caregiver', id);
      if (input.userId !== null) {
        const { email } = before;
        if (!email) {
          throw new ValidationError('Add an email address to the profile first');
        }
      }
      const saved = await this.records.change(
        this.caregiver,
        actor,
        id,
        input.version,
        { userId: input.userId },
        accountLinkAudit,
      );
      if (before.userId && before.userId !== saved.userId)
        await this.accountDetached(actor, id, before.userId);
      return saved;
    });
  }

  /** Invites the caregiver to sign in, using the email on their profile. */
  inviteToSignIn(actor: ActorContext, id: string, version: number): Promise<Caregiver> {
    authorize(actor, P.caregivers.profiles.update);
    authorize(actor, P.caregivers.profiles.linkAccount);
    return this.records.run(async () => {
      await this.authorizeLink(actor, null);
      return this.underCaregiver(actor, id, async () => {
        const caregiver = await this.records.require(this.caregiver, actor.tenantId, id);
        if (caregiver.version !== version) {
          throw new ConcurrentModificationError('Caregiver', id);
        }
        if (caregiver.userId) {
          throw new ValidationError('This caregiver already has a sign-in account');
        }
        if (!caregiver.email) {
          throw new ValidationError('Add an email address to the profile first');
        }
        const userId = await this.invite(actor, { email: caregiver.email, name: caregiver.name });
        return this.records.change(
          this.caregiver,
          actor,
          id,
          caregiver.version,
          { userId },
          accountLinkAudit,
        );
      });
    });
  }

  async engagements(actor: ActorContext, caregiverId: string): Promise<Engagement[]> {
    authorize(actor, P.caregivers.engagements.read);
    await this.records.require(this.caregiver, actor.tenantId, caregiverId);
    const items = await this.engagement.store.list(actor.tenantId, {
      where: { caregiverId },
      orderBy: 'startsOn',
      direction: 'desc',
    });
    const mayPay = actor.permissions.includes(P.timesheets.payables.read);
    return items.map((item) => (mayPay ? item : { ...item, payRateCents: null }));
  }

  addEngagement(actor: ActorContext, caregiverId: string, input: EngagementInput) {
    authorize(actor, P.caregivers.engagements.update);
    this.assertMaySetPay(actor, input.payRateCents);
    return this.underCaregiver(actor, caregiverId, async () => {
      await this.assertNoOverlap(actor.tenantId, caregiverId, input);
      return this.records.create(this.engagement, actor, { ...input, caregiverId });
    });
  }

  updateEngagement(
    actor: ActorContext,
    caregiverId: string,
    id: string,
    input: EngagementInput & { version: number },
  ) {
    authorize(actor, P.caregivers.engagements.update);
    const { version, ...patch } = input;
    return this.underCaregiver(actor, caregiverId, async () => {
      const current = await this.records.require(this.engagement, actor.tenantId, id);
      // Someone who cannot see pay keeps the rate that is there.
      if (!actor.permissions.includes(P.timesheets.payables.read)) {
        patch.payRateCents = current.payRateCents;
      }
      await this.child(this.engagement, actor, caregiverId, id);
      await this.assertNoOverlap(actor.tenantId, caregiverId, patch, id);
      return this.records.change(this.engagement, actor, id, version, patch);
    });
  }

  credentialTypes(actor: ActorContext): Promise<CredentialType[]> {
    // Needed both to record credentials and to say which a client requires.
    if (!actor.permissions.includes(P.clients.requirements.read)) {
      authorize(actor, P.caregivers.credentials.read);
    }
    return this.credentialType.store.list(actor.tenantId, { orderBy: 'name' });
  }

  addCredentialType(actor: ActorContext, input: CredentialTypeInput) {
    authorize(actor, P.caregivers.credentials.create);
    return this.records.create(this.credentialType, actor, input);
  }

  updateCredentialType(
    actor: ActorContext,
    id: string,
    input: CredentialTypeInput & { version: number },
  ) {
    authorize(actor, P.caregivers.credentials.update);
    const { version, ...patch } = input;
    return this.records.run(async () => {
      const current = await this.records.require(this.credentialType, actor.tenantId, id);
      // No longer requiring it lets every caregiver past the block that only an Owner or Admin
      // may override for one visit, so it takes the same authority.
      if (current.mandatory && !patch.mandatory) {
        await this.authorizeSensitive(actor, P.scheduling.assignments.override);
      }
      return this.records.change(this.credentialType, actor, id, version, patch);
    });
  }

  async credentials(actor: ActorContext, caregiverId: string): Promise<CredentialView[]> {
    authorize(actor, P.caregivers.credentials.read);
    await this.records.require(this.caregiver, actor.tenantId, caregiverId);
    const items = await this.credential.store.list(actor.tenantId, {
      where: { caregiverId },
      orderBy: 'expiresOn',
      direction: 'desc',
    });
    return this.describe(actor.tenantId, items);
  }

  addCredential(actor: ActorContext, caregiverId: string, input: CredentialInput) {
    authorize(actor, P.caregivers.credentials.create);
    return this.underCaregiver(actor, caregiverId, async () => {
      await this.assertCredential(actor.tenantId, input);
      const created = await this.records.create(this.credential, actor, {
        ...input,
        caregiverId,
        verifiedBy: null,
        verifiedAt: null,
      });
      await this.keep(actor, 'added', null, created);
      return this.describeOne(actor.tenantId, created);
    });
  }

  updateCredential(
    actor: ActorContext,
    caregiverId: string,
    id: string,
    input: CredentialInput & { version: number },
  ) {
    authorize(actor, P.caregivers.credentials.update);
    const { version, ...patch } = input;
    return this.underCaregiver(actor, caregiverId, async () => {
      const before = await this.child(this.credential, actor, caregiverId, id);
      await this.assertCredential(actor.tenantId, patch);
      const changed =
        before.credentialTypeId !== patch.credentialTypeId ||
        before.reference !== patch.reference ||
        before.issuedOn !== patch.issuedOn ||
        before.expiresOn !== patch.expiresOn;
      const next = await this.records.change(this.credential, actor, id, version, {
        ...patch,
        // What someone checked is no longer what is recorded.
        ...(changed ? { verifiedBy: null, verifiedAt: null } : {}),
      });
      if (changed) {
        await this.keep(actor, 'changed', before, next);
      }
      return this.describeOne(actor.tenantId, next);
    });
  }

  /** Records that someone checked a credential, or takes that back. Eligibility ignores it. */
  verifyCredential(
    actor: ActorContext,
    caregiverId: string,
    id: string,
    input: { verified: boolean; version: number },
  ): Promise<CredentialView> {
    authorize(actor, P.caregivers.credentials.update);
    return this.underCaregiver(actor, caregiverId, async () => {
      const before = await this.child(this.credential, actor, caregiverId, id);
      if (before.version !== input.version) {
        throw new ConcurrentModificationError(this.credential.label, id);
      }
      if ((before.verifiedAt !== null) === input.verified) {
        throw new ValidationError(
          input.verified
            ? 'This credential is already marked as verified'
            : 'This credential isn’t marked as verified',
        );
      }
      const event = input.verified ? 'verified' : 'unverified';
      const next = await this.records.change(
        this.credential,
        actor,
        id,
        input.version,
        input.verified
          ? { verifiedBy: actor.actorId, verifiedAt: this.records.now() }
          : { verifiedBy: null, verifiedAt: null },
        event,
      );
      await this.keep(actor, event, before, next);
      return this.describeOne(actor.tenantId, next);
    });
  }

  /** Every change to a caregiver's credentials, newest first. */
  async credentialHistory(
    actor: ActorContext,
    caregiverId: string,
  ): Promise<CredentialChangeView[]> {
    authorize(actor, P.caregivers.credentials.read);
    const { tenantId } = actor;
    await this.records.require(this.caregiver, tenantId, caregiverId);
    const changes = await this.credentialChange.store.list(tenantId, {
      where: { caregiverId },
      orderBy: 'seq',
      direction: 'desc',
    });
    const names = await this.staffNames(
      tenantId,
      changes.flatMap(({ createdBy, before, after }) => [
        createdBy,
        before?.verifiedBy ?? null,
        after.verifiedBy,
      ]),
    );
    const types = await this.typeNames(tenantId);
    const view = ({ credentialTypeId, ...details }: CredentialDetails): CredentialDetailsView => ({
      ...details,
      typeName: types.get(credentialTypeId) ?? '',
      verifiedBy: names.get(details.verifiedBy ?? '') ?? null,
    });
    return changes.map(({ id, credentialId, event, before, after, createdAt, createdBy }) => ({
      id,
      credentialId,
      typeName: types.get(after.credentialTypeId) ?? '',
      event,
      before: before && view(before),
      after: view(after),
      changedAt: createdAt.toISOString(),
      changedBy: names.get(createdBy) ?? null,
    }));
  }

  private keep(
    actor: ActorContext,
    event: CredentialChange['event'],
    before: Credential | null,
    after: Credential,
  ): Promise<CredentialChange> {
    return this.records.create(this.credentialChange, actor, {
      caregiverId: after.caregiverId,
      credentialId: after.id,
      event,
      before: before && credentialDetails(before),
      after: credentialDetails(after),
    });
  }

  async availability(actor: ActorContext, caregiverId: string): Promise<Availability | null> {
    authorize(actor, P.caregivers.availability.read);
    await this.records.require(this.caregiver, actor.tenantId, caregiverId);
    const [found] = await this.availabilityKind.store.list(actor.tenantId, {
      where: { caregiverId },
    });
    return found ?? null;
  }

  /** A caregiver's own weekly availability. */
  async ownAvailability(actor: ActorContext, caregiverId: string): Promise<Availability | null> {
    authorize(actor, P.selfService.availability.update);
    const [found] = await this.availabilityKind.store.list(actor.tenantId, {
      where: { caregiverId },
    });
    return found ?? null;
  }

  /** A caregiver saving their own availability; scheduling checks use it at once. */
  saveOwnAvailability(
    actor: ActorContext,
    caregiverId: string,
    input: AvailabilityInput & { version: number },
  ) {
    authorize(actor, P.selfService.availability.update);
    return this.storeAvailability(actor, caregiverId, input);
  }

  /** Version 0 means none has been saved yet. */
  saveAvailability(
    actor: ActorContext,
    caregiverId: string,
    input: AvailabilityInput & { version: number },
  ) {
    authorize(actor, P.caregivers.availability.update);
    return this.storeAvailability(actor, caregiverId, input);
  }

  private storeAvailability(
    actor: ActorContext,
    caregiverId: string,
    input: AvailabilityInput & { version: number },
  ) {
    const { version, ...values } = input;
    assertAvailability(values);
    return this.underCaregiver(actor, caregiverId, async () => {
      const [found] = await this.availabilityKind.store.list(actor.tenantId, {
        where: { caregiverId },
      });
      if (!found) {
        if (version !== 0) {
          throw new ValidationError('Availability has not been saved before');
        }
        return this.records.create(this.availabilityKind, actor, { ...values, caregiverId });
      }
      return this.records.change(this.availabilityKind, actor, found.id, version, values);
    });
  }

  async timeOff(
    actor: ActorContext,
    filter: { status?: TimeOff['status']; caregiverId?: string },
  ): Promise<TimeOffView[]> {
    authorize(actor, P.caregivers.timeOff.read);
    const items = await this.timeOffKind.store.list(actor.tenantId, {
      where: filter,
      orderBy: 'startsOn',
    });
    return this.withNames(actor.tenantId, items);
  }

  requestTimeOff(actor: ActorContext, caregiverId: string, input: TimeOffInput) {
    authorize(actor, P.caregivers.timeOff.create);
    assertPeriod(input);
    return this.underCaregiver(actor, caregiverId, async () => {
      const created = await this.records.create(this.timeOffKind, actor, {
        ...input,
        caregiverId,
        status: 'pending',
        decidedBy: null,
        decidedAt: null,
        decisionReason: null,
      });
      const [view] = await this.withNames(actor.tenantId, [created]);
      return view as TimeOffView;
    });
  }

  /** A caregiver asking for their own time off. */
  async requestOwnTimeOff(actor: ActorContext, caregiverId: string, input: TimeOffInput) {
    authorize(actor, P.selfService.timeOff.create);
    assertPeriod(input);
    const request = await this.underCaregiver(actor, caregiverId, () =>
      this.records.create(this.timeOffKind, actor, {
        ...input,
        caregiverId,
        status: 'pending',
        decidedBy: null,
        decidedAt: null,
        decisionReason: null,
      }),
    );
    const [view] = await this.withNames(actor.tenantId, [request]);
    return view as TimeOffView;
  }

  async ownTimeOff(actor: ActorContext, caregiverId: string): Promise<TimeOffView[]> {
    authorize(actor, P.selfService.timeOff.create);
    const items = await this.timeOffKind.store.list(actor.tenantId, {
      where: { caregiverId },
      orderBy: 'startsOn',
      direction: 'desc',
    });
    return this.withNames(actor.tenantId, items);
  }

  /** Visits that approving the request would leave uncovered. */
  async timeOffImpact(actor: ActorContext, id: string): Promise<TimeOffImpact> {
    authorize(actor, P.caregivers.timeOff.read);
    return this.impactOf(await this.records.require(this.timeOffKind, actor.tenantId, id));
  }

  private async impactOf(request: TimeOff): Promise<TimeOffImpact> {
    const visits = await this.visits.forCaregiver(
      request.tenantId,
      request.caregiverId,
      request.startsOn,
      request.endsOn,
    );
    const seen = visits.map(({ visitId, date, startMinute }) => [visitId, date, startMinute]);
    return {
      visits,
      token: createHash('sha256')
        .update(JSON.stringify([request.id, seen.map((item) => item.join()).sort()]))
        .digest('hex'),
    };
  }

  /** `confirmed` is the token of the impact the person was shown; approving needs it. */
  decideTimeOff(
    actor: ActorContext,
    id: string,
    input: {
      decision: 'approved' | 'declined';
      reason?: string | null | undefined;
      confirmed?: string | undefined;
      version: number;
    },
  ): Promise<TimeOffView> {
    authorize(actor, P.caregivers.timeOff.approve);
    const trimmed = input.reason?.trim() ?? '';
    if (input.decision === 'declined' && !trimmed) {
      throw new ValidationError('Enter a reason for declining');
    }
    if (input.decision === 'approved' && !input.confirmed) {
      throw new ValidationError('Check the visits this affects before approving');
    }
    return this.records.run(async () => {
      const request = await this.records.require(this.timeOffKind, actor.tenantId, id);
      // Assignment takes the same lock, so the two cannot pass each other.
      const person = await this.caregiver.store.lock(actor.tenantId, request.caregiverId);
      if (request.status !== 'pending') {
        throw new ValidationError('This request has already been decided');
      }
      if (
        input.decision === 'approved' &&
        (await this.impactOf(request)).token !== input.confirmed
      ) {
        throw new ConflictError(
          'TIME_OFF_IMPACT_CHANGED',
          'The visits this affects have changed since you looked. Check the new list, then approve again.',
        );
      }
      const decisionReason = input.decision === 'declined' ? trimmed : null;
      const next = await this.records.change(
        this.timeOffKind,
        actor,
        id,
        input.version,
        {
          status: input.decision,
          decidedBy: actor.actorId,
          decidedAt: this.records.now(),
          decisionReason,
        },
        input.decision,
      );
      if (person?.userId) {
        const span =
          request.startsOn === request.endsOn
            ? dayText(request.startsOn)
            : `${dayText(request.startsOn)} to ${dayText(request.endsOn)}`;
        await this.notifier.notify({
          tenantId: actor.tenantId,
          userIds: [person.userId],
          category: 'schedule',
          title: input.decision === 'approved' ? 'Time off approved' : 'Time off declined',
          body:
            input.decision === 'declined'
              ? `Your time-off request for ${span} was declined: ${decisionReason}`
              : `Your time-off request for ${span} was approved.`,
          link: '/my/time-off',
          email: true,
        });
      }
      const [view] = await this.withNames(actor.tenantId, [next]);
      return view as TimeOffView;
    });
  }

  private async withNames(tenantId: string, items: TimeOff[]): Promise<TimeOffView[]> {
    const caregivers = await this.caregiver.store.list(tenantId, {
      where: { id: items.map((item) => item.caregiverId) },
    });
    const names = new Map(caregivers.map((item) => [item.id, item.name]));
    const staff = await this.staffNames(
      tenantId,
      items.map((item) => item.decidedBy),
    );
    return items.map((item) => ({
      ...item,
      caregiverName: names.get(item.caregiverId) ?? '',
      decidedBy: staff.get(item.decidedBy ?? '') ?? null,
      decidedAt: item.decidedAt?.toISOString() ?? null,
    }));
  }

  private async typeNames(tenantId: string): Promise<Map<string, string>> {
    const types = await this.credentialType.store.list(tenantId);
    return new Map(types.map((type) => [type.id, type.name]));
  }

  private async describe(tenantId: string, items: Credential[]): Promise<CredentialView[]> {
    const names = await this.typeNames(tenantId);
    const staff = await this.staffNames(
      tenantId,
      items.map((item) => item.verifiedBy),
    );
    const today = await this.today(tenantId);
    return items.map((item) => ({
      ...item,
      typeName: names.get(item.credentialTypeId) ?? '',
      status: credentialStatus(item, today),
      verified: item.verifiedAt !== null,
      verifiedBy: staff.get(item.verifiedBy ?? '') ?? null,
      verifiedAt: item.verifiedAt?.toISOString() ?? null,
    }));
  }

  private async describeOne(tenantId: string, item: Credential): Promise<CredentialView> {
    const [view] = await this.describe(tenantId, [item]);
    return view as CredentialView;
  }

  private async assertCredential(tenantId: string, input: CredentialInput): Promise<void> {
    assertPeriod({ startsOn: input.issuedOn ?? '0000-01-01', endsOn: input.expiresOn });
    if (!(await this.credentialType.store.find(tenantId, input.credentialTypeId))) {
      throw new ValidationError('Unknown credential type');
    }
  }

  private assertMaySetPay(actor: ActorContext, payRateCents: number | null): void {
    if (payRateCents !== null) {
      authorize(actor, P.timesheets.payables.read);
    }
  }

  /** A caregiver is engaged one way at a time, though that can change over time. */
  private async assertNoOverlap(
    tenantId: string,
    caregiverId: string,
    input: EngagementInput,
    keep?: string,
  ): Promise<void> {
    assertPeriod(input);
    const others = await this.engagement.store.list(tenantId, { where: { caregiverId } });
    if (others.some((other) => other.id !== keep && periodsOverlap(other, input))) {
      throw new ValidationError(
        'This caregiver already has an engagement for some of these dates. To change the pay rate or dates, click Edit on that engagement instead.',
      );
    }
  }

  private underCaregiver<T>(actor: ActorContext, id: string, work: () => Promise<T>) {
    return this.records.run(async () => {
      if (!(await this.caregiver.store.lock(actor.tenantId, id))) {
        throw new NotFoundError('Caregiver', id);
      }
      return work();
    });
  }

  private async child<T extends Child>(
    kind: Kind<T>,
    actor: ActorContext,
    caregiverId: string,
    id: string,
  ): Promise<T> {
    const record = await this.records.require(kind, actor.tenantId, id);
    if (record.caregiverId !== caregiverId) {
      throw new NotFoundError(kind.label, id);
    }
    return record;
  }
}
