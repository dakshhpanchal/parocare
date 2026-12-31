import { normalizePostalCode, postalCodeProblem } from '../../../shared/addresses/postal-code.js';
import {
  authorize,
  type AuditDetails,
  type Kind,
  type NewRecord,
  type Records,
} from '../../../shared/application/records.js';
import type {
  AgencyToday,
  AffectedVisit,
  CaregiverLookup,
  FutureVisits,
  KnownSkills,
  StaffNames,
} from '../../../shared/application/ports.js';
import { hasPermission, Permission as P } from '../../../shared/auth/permissions.js';
import {
  ConcurrentModificationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { RecordMeta, RecordStore } from '../../../shared/persistence/record-store.js';
import { withSkillReplaced } from '../../../shared/text/keys.js';
import {
  assertReadyForCare,
  assertStatusChange,
  HEALTH_FIELDS,
  missingDetails,
  sameContact,
  type Client,
  type ClientStatus,
  type Contact,
  type HealthChange,
  type Location,
  type MissingDetail,
  type Requirements,
  type StatusChange,
} from '../domain/client.js';
import { likelyDuplicates, type ClientIdentity } from '../domain/duplicates.js';

export type ClientStores = {
  clients: RecordStore<Client>;
  contacts: RecordStore<Contact>;
  locations: RecordStore<Location>;
  requirements: RecordStore<Requirements>;
  history: RecordStore<StatusChange>;
  health: RecordStore<HealthChange>;
};

/** Which of the given ids are live areas of the agency. */
export type AreaCheck = (tenantId: string, ids: readonly string[]) => Promise<string[]>;
/** The area a postal code falls in, from the agency's postal prefixes. */
export type AreaForPostal = (
  tenantId: string,
  postalCode: string,
) => Promise<{ id: string; name: string } | null>;

export type ClientInput = Pick<
  Client,
  'name' | 'preferredName' | 'dateOfBirth' | 'serviceNotes'
> & {
  allergies?: string | null | undefined;
  medicalNotes?: string | null | undefined;
  carePlan?: string | null | undefined;
};
export type ContactInput = Omit<NewRecord<Contact>, 'clientId'>;
export type LocationInput = Omit<NewRecord<Location>, 'clientId'>;
/** The first contact or address of a new client, which is its primary one. */
export type FirstContact = Omit<ContactInput, 'isPrimary'>;
export type FirstLocation = Omit<LocationInput, 'isPrimary'>;
/** The person was told of clients who may be the same, and goes on. */
type ConfirmDuplicate = { confirmDuplicate?: boolean | undefined };
export type RequirementsInput = Omit<NewRecord<Requirements>, 'clientId'>;

export type ClientDetail = Client & {
  /** What an active client should have and does not. */
  missing: MissingDetail[];
};
type Signed<T> = T & {
  /** Null when they are no longer on the agency's staff. */
  changedBy: string | null;
};

export type ClientSummary = Client & {
  primaryContact: string | null;
  locationCount: number;
};

export type ClientListQuery = {
  page: number;
  pageSize: number;
  direction: 'asc' | 'desc';
  search?: string;
  status?: ClientStatus;
};

type Child = RecordMeta & { clientId: string; isPrimary: boolean };

export class ClientService {
  private readonly client: Kind<Client>;
  private readonly contact: Kind<Contact>;
  private readonly location: Kind<Location>;
  private readonly requirement: Kind<Requirements>;
  private readonly statusChange: Kind<StatusChange>;
  private readonly healthChange: Kind<HealthChange>;

  constructor(
    stores: ClientStores,
    private readonly records: Records,
    private readonly caregivers: CaregiverLookup,
    private readonly visits: FutureVisits,
    private readonly today: AgencyToday,
    private readonly areas: AreaCheck,
    private readonly areaForPostal: AreaForPostal,
    private readonly skills: KnownSkills,
    private readonly staffNames: StaffNames,
    private readonly lockAgency: (tenantId: string) => Promise<void>,
  ) {
    this.client = { store: stores.clients, label: 'Client', audit: 'clients.record' };
    this.contact = { store: stores.contacts, label: 'Contact', audit: 'clients.contact' };
    this.location = { store: stores.locations, label: 'Location', audit: 'clients.location' };
    this.requirement = {
      store: stores.requirements,
      label: 'Requirements',
      audit: 'clients.requirements',
    };
    this.statusChange = {
      store: stores.history,
      label: 'Status change',
      audit: 'clients.statusHistory',
    };
    this.healthChange = {
      store: stores.health,
      label: 'Health change',
      audit: 'clients.healthHistory',
    };
  }

  async list(
    actor: ActorContext,
    query: ClientListQuery,
  ): Promise<{ items: ClientSummary[]; totalItems: number }> {
    authorize(actor, P.clients.records.read);
    const result = await this.client.store.page(actor.tenantId, {
      page: query.page,
      pageSize: query.pageSize,
      orderBy: 'name',
      direction: query.direction,
      ...(query.status ? { where: { status: query.status } } : {}),
      ...(query.search
        ? { search: { text: query.search, fields: ['name', 'preferredName'] } }
        : {}),
    });
    const ids = result.items.map((item) => item.id);
    // Contacts and locations appear only for those allowed to read them.
    const contacts = actor.permissions.includes(P.clients.contacts.read)
      ? await this.contact.store.list(actor.tenantId, {
          where: { clientId: ids, isPrimary: true },
        })
      : [];
    const locations = await this.location.store.list(actor.tenantId, {
      where: { clientId: ids },
    });
    return {
      totalItems: result.totalItems,
      items: result.items.map((item) => ({
        ...item,
        primaryContact: contacts.find((contact) => contact.clientId === item.id)?.name ?? null,
        locationCount: locations.filter((location) => location.clientId === item.id).length,
      })),
    };
  }

  /** Every client with their primary contact and location, for import checks and exports. */
  async all(actor: ActorContext): Promise<
    (Client & {
      contact: Contact | null;
      location: Location | null;
      requirements: Requirements | null;
    })[]
  > {
    authorize(actor, P.clients.records.read);
    const { tenantId } = actor;
    const clients = await this.client.store.list(tenantId, { orderBy: 'name' });
    const contacts = actor.permissions.includes(P.clients.contacts.read)
      ? await this.contact.store.list(tenantId, { where: { isPrimary: true } })
      : [];
    const locations = actor.permissions.includes(P.clients.locations.read)
      ? await this.location.store.list(tenantId, { where: { isPrimary: true } })
      : [];
    const needs = actor.permissions.includes(P.clients.requirements.read)
      ? await this.requirement.store.list(tenantId)
      : [];
    return clients.map((client) => ({
      ...client,
      contact: contacts.find((item) => item.clientId === client.id) ?? null,
      location: locations.find((item) => item.clientId === client.id) ?? null,
      requirements: needs.find((item) => item.clientId === client.id) ?? null,
    }));
  }

  async get(actor: ActorContext, id: string): Promise<ClientDetail> {
    authorize(actor, P.clients.records.read);
    const client = await this.records.require(this.client, actor.tenantId, id);
    return {
      ...client,
      missing: client.status === 'active' ? await this.missing(actor.tenantId, id) : [],
    };
  }

  /** Adds a client, with a first contact and address when given. An active client needs both. */
  create(
    actor: ActorContext,
    input: ClientInput &
      ConfirmDuplicate & {
        status: 'inquiry' | 'active';
        contact?: FirstContact | null | undefined;
        location?: FirstLocation | null | undefined;
      },
  ): Promise<Client> {
    const { contact, location, confirmDuplicate, ...profile } = input;
    authorize(actor, P.clients.records.create);
    if (contact) {
      authorize(actor, P.clients.contacts.create);
    }
    if (location) {
      authorize(actor, P.clients.locations.create);
    }
    if (input.status === 'active') {
      assertReadyForCare(missingDetails(contact ? [contact] : [], location ? 1 : 0));
    }
    return this.records.run(async () => {
      await this.lockAgency(actor.tenantId);
      const confirmed = await this.checkDuplicates(actor, {
        before: null,
        after: { ...profile, phones: [contact?.phone ?? null] },
        confirmDuplicate,
      });
      const client = await this.records.create(
        this.client,
        actor,
        {
          ...profile,
          allergies: profile.allergies ?? null,
          medicalNotes: profile.medicalNotes ?? null,
          carePlan: profile.carePlan ?? null,
          expectedReturnOn: null,
        },
        confirmed,
      );
      await this.keepHealth(actor, null, client);
      await this.records.create(this.statusChange, actor, {
        clientId: client.id,
        fromStatus: null,
        toStatus: client.status,
        reason: 'Record created',
        expectedReturnOn: null,
      });
      if (contact) {
        await this.records.create(this.contact, actor, {
          ...contact,
          isPrimary: true,
          clientId: client.id,
        });
      }
      if (location) {
        await this.insertLocation(actor, client.id, { ...location, isPrimary: true });
      }
      return client;
    });
  }

  update(
    actor: ActorContext,
    id: string,
    input: ClientInput & ConfirmDuplicate & { version: number },
  ): Promise<Client> {
    authorize(actor, P.clients.records.update);
    const { version, confirmDuplicate, ...given } = input;
    // Health fields left out keep their saved values.
    const patch = Object.fromEntries(
      Object.entries(given).filter(([, value]) => value !== undefined),
    ) as Partial<Client>;
    return this.records.run(async () => {
      await this.lockAgency(actor.tenantId);
      return this.underClient(actor, id, async () => {
        const current = await this.unchangedSince(this.client, actor, id, version);
        const { name, dateOfBirth } = { ...current, ...patch };
        const confirmed =
          name === current.name && dateOfBirth === current.dateOfBirth
            ? undefined
            : await this.checkIdentity(actor, current, { name, dateOfBirth }, confirmDuplicate);
        const next = await this.records.change(this.client, actor, id, version, patch, () => ({
          action: 'updated',
          identifiers: confirmed ?? {},
        }));
        await this.keepHealth(actor, current, next);
        return next;
      });
    });
  }

  /** What a status change would touch. Past visits are never part of it. */
  async statusImpact(actor: ActorContext, id: string): Promise<AffectedVisit[]> {
    authorize(actor, P.clients.records.changeStatus);
    await this.records.require(this.client, actor.tenantId, id);
    return this.visits.forClient(actor.tenantId, id, await this.today(actor.tenantId));
  }

  changeStatus(
    actor: ActorContext,
    id: string,
    input: {
      status: ClientStatus;
      reason: string;
      /** When a client going to hospital is expected home, if known. */
      expectedReturnOn?: string | null | undefined;
      version: number;
    },
  ): Promise<Client> {
    authorize(actor, P.clients.records.changeStatus);
    const expectedReturnOn = input.expectedReturnOn ?? null;
    if (expectedReturnOn && input.status !== 'hospitalized') {
      throw new ValidationError('Only a hospitalized client has an expected return date');
    }
    return this.underClient(actor, id, async () => {
      const current = await this.records.require(this.client, actor.tenantId, id);
      assertStatusChange(current.status, input.status, input.reason);
      await this.assertReturnDate(actor.tenantId, expectedReturnOn);
      if (input.status === 'active') {
        assertReadyForCare(await this.missing(actor.tenantId, id));
      }
      return this.recordStatus(actor, current, 'statusChanged', { ...input, expectedReturnOn });
    });
  }

  /** Corrects when a hospitalized client is expected home. No visit changes. */
  changeExpectedReturn(
    actor: ActorContext,
    id: string,
    input: { expectedReturnOn: string | null; reason: string; version: number },
  ): Promise<Client> {
    authorize(actor, P.clients.records.changeStatus);
    return this.underClient(actor, id, async () => {
      const current = await this.records.require(this.client, actor.tenantId, id);
      if (current.status !== 'hospitalized') {
        throw new ValidationError('Only a hospitalized client has an expected return date');
      }
      if (input.expectedReturnOn === current.expectedReturnOn) {
        throw new ValidationError('That is already the expected return date');
      }
      if (!input.reason.trim()) {
        throw new ValidationError('A reason is required');
      }
      await this.assertReturnDate(actor.tenantId, input.expectedReturnOn);
      return this.recordStatus(actor, current, 'expectedReturnChanged', {
        ...input,
        status: current.status,
      });
    });
  }

  async statusHistory(actor: ActorContext, id: string): Promise<Signed<StatusChange>[]> {
    authorize(actor, P.clients.records.read);
    await this.records.require(this.client, actor.tenantId, id);
    return this.signed(
      actor.tenantId,
      await this.statusChange.store.list(actor.tenantId, {
        where: { clientId: id },
        direction: 'desc',
      }),
    );
  }

  /** Each change to the client's health details, newest first. */
  async healthHistory(actor: ActorContext, id: string): Promise<Signed<HealthChange>[]> {
    authorize(actor, P.clients.records.read);
    await this.records.require(this.client, actor.tenantId, id);
    return this.signed(
      actor.tenantId,
      await this.healthChange.store.list(actor.tenantId, {
        where: { clientId: id },
        orderBy: 'seq',
        direction: 'desc',
      }),
    );
  }

  async contacts(actor: ActorContext, clientId: string): Promise<Contact[]> {
    authorize(actor, P.clients.contacts.read);
    await this.records.require(this.client, actor.tenantId, clientId);
    return this.contact.store.list(actor.tenantId, { where: { clientId } });
  }

  addContact(
    actor: ActorContext,
    clientId: string,
    input: ContactInput & ConfirmDuplicate,
  ): Promise<Contact> {
    authorize(actor, P.clients.contacts.create);
    const { confirmDuplicate, ...values } = input;
    return this.records.run(async () => {
      await this.lockAgency(actor.tenantId);
      return this.underClient(actor, clientId, async () => {
        const others = await this.contactsOf(actor.tenantId, clientId);
        assertNewContact(values, others);
        const client = await this.records.require(this.client, actor.tenantId, clientId);
        const phones = [...others.map((other) => other.phone), values.phone];
        const confirmed = await this.checkIdentity(actor, client, { phones }, confirmDuplicate);
        const isPrimary = values.isPrimary || !others.some((other) => other.isPrimary);
        await this.demoteOthers(this.contact, actor, clientId, isPrimary);
        return this.records.create(
          this.contact,
          actor,
          { ...values, isPrimary, clientId },
          confirmed,
        );
      });
    });
  }

  updateContact(
    actor: ActorContext,
    clientId: string,
    id: string,
    input: ContactInput & ConfirmDuplicate & { version: number },
  ): Promise<Contact> {
    authorize(actor, P.clients.contacts.update);
    const { version, confirmDuplicate, ...patch } = input;
    return this.records.run(async () => {
      await this.lockAgency(actor.tenantId);
      return this.underClient(actor, clientId, async () => {
        await this.child(this.contact, actor, clientId, id);
        const current = await this.unchangedSince(this.contact, actor, id, version);
        if (current.isPrimary && !patch.isPrimary) {
          throw new ValidationError(
            'A client always has a primary contact. Make another contact the primary one instead.',
          );
        }
        const others = (await this.contactsOf(actor.tenantId, clientId)).filter(
          (other) => other.id !== id,
        );
        // Two that were already alike can still be edited.
        assertNewContact(
          patch,
          others.filter((other) => !sameContact(current, other)),
        );
        const client = await this.records.require(this.client, actor.tenantId, clientId);
        const phones = [...others.map((other) => other.phone), patch.phone];
        const confirmed = await this.checkIdentity(actor, client, { phones }, confirmDuplicate);
        const isPrimary = patch.isPrimary || !others.some((other) => other.isPrimary);
        await this.demoteOthers(this.contact, actor, clientId, isPrimary, id);
        return this.records.change(
          this.contact,
          actor,
          id,
          version,
          { ...patch, isPrimary },
          () => ({ action: 'updated', identifiers: confirmed ?? {} }),
        );
      });
    });
  }

  /**
   * Contacts that remain always include a primary one: the only one left, or the one named by
   * `primaryId` when there are several to choose from.
   */
  removeContact(
    actor: ActorContext,
    clientId: string,
    id: string,
    primaryId?: string,
  ): Promise<void> {
    authorize(actor, P.clients.contacts.delete);
    return this.underClient(actor, clientId, async () => {
      await this.child(this.contact, actor, clientId, id);
      const others = (await this.contactsOf(actor.tenantId, clientId)).filter(
        (other) => other.id !== id,
      );
      await this.records.remove(this.contact, actor, id);
      if (others.length === 0 || others.some((other) => other.isPrimary)) {
        return;
      }
      if (others.length > 1 && !primaryId) {
        throw new ConflictError(
          'PRIMARY_CONTACT_NEEDED',
          'Choose who becomes the primary contact.',
        );
      }
      const next = primaryId ? others.find((other) => other.id === primaryId) : others[0];
      if (!next) {
        throw new NotFoundError(this.contact.label, primaryId as string);
      }
      await this.records.change(this.contact, actor, next.id, next.version, { isPrimary: true });
    });
  }

  async locations(actor: ActorContext, clientId: string): Promise<Location[]> {
    authorize(actor, P.clients.locations.read);
    await this.records.require(this.client, actor.tenantId, clientId);
    return this.location.store.list(actor.tenantId, { where: { clientId } });
  }

  addLocation(actor: ActorContext, clientId: string, input: LocationInput): Promise<Location> {
    authorize(actor, P.clients.locations.create);
    return this.underClient(actor, clientId, () => this.insertLocation(actor, clientId, input));
  }

  private async insertLocation(
    actor: ActorContext,
    clientId: string,
    input: LocationInput,
  ): Promise<Location> {
    const postalCode = checkedPostalCode(input, null);
    const areaId =
      (await this.liveArea(actor.tenantId, input.areaId, null)) ??
      (await this.areaByPostalCode(actor.tenantId, postalCode));
    await this.demoteOthers(this.location, actor, clientId, input.isPrimary);
    return this.records.create(
      this.location,
      actor,
      { ...input, postalCode, areaId, clientId },
      { areaId },
    );
  }

  updateLocation(
    actor: ActorContext,
    clientId: string,
    id: string,
    input: LocationInput & {
      version: number;
      /** The person was told the postal code points elsewhere, and keeps the saved area. */
      keepArea?: boolean | undefined;
    },
  ): Promise<Location> {
    authorize(actor, P.clients.locations.update);
    const { version, keepArea, ...patch } = input;
    return this.underClient(actor, clientId, async () => {
      const current = await this.child(this.location, actor, clientId, id);
      if (current.version !== version) {
        throw new ConcurrentModificationError(this.location.label, id);
      }
      const postalCode = checkedPostalCode(patch, current);
      const moved = postalCode !== (normalizePostalCode(current.postalCode) ?? current.postalCode);
      const chosen = await this.liveArea(actor.tenantId, patch.areaId, current.areaId);
      if (moved && chosen && chosen === current.areaId && !keepArea) {
        await this.assertAreaStillFits(actor.tenantId, chosen, current.postalCode, postalCode);
      }
      // Filled from the postal code only when none is chosen and the postal code changed.
      const areaId =
        chosen ?? (moved ? await this.areaByPostalCode(actor.tenantId, postalCode) : null);
      await this.demoteOthers(this.location, actor, clientId, patch.isPrimary, id);
      return this.records.change(
        this.location,
        actor,
        id,
        version,
        { ...patch, postalCode, areaId },
        (before, after) => ({
          action: 'updated',
          identifiers:
            before.areaId === after.areaId
              ? {}
              : { previousAreaId: before.areaId, areaId: after.areaId },
        }),
      );
    });
  }

  /** Addresses in an area, with their clients. */
  async placesIn(
    tenantId: string,
    areaId: string,
  ): Promise<Array<{ id: string; clientId: string }>> {
    const found = await this.location.store.list(tenantId, { where: { areaId } });
    return found.map(({ id, clientId }) => ({ id, clientId }));
  }

  /** Part of removing an area, which checks authority and holds these clients first. */
  async leaveArea(actor: ActorContext, areaId: string): Promise<void> {
    for (const place of await this.location.store.list(actor.tenantId, { where: { areaId } })) {
      await this.records.change(
        this.location,
        actor,
        place.id,
        place.version,
        { areaId: null },
        () => ({ action: 'areaRemoved', identifiers: { previousAreaId: areaId, areaId: null } }),
      );
    }
  }

  async requirements(actor: ActorContext, clientId: string): Promise<Requirements | null> {
    authorize(actor, P.clients.requirements.read);
    await this.records.require(this.client, actor.tenantId, clientId);
    const [found] = await this.requirement.store.list(actor.tenantId, { where: { clientId } });
    return found ?? null;
  }

  /** Version 0 means none has been saved yet. */
  saveRequirements(
    actor: ActorContext,
    clientId: string,
    input: RequirementsInput & { version: number },
  ): Promise<Requirements> {
    authorize(actor, P.clients.requirements.update);
    const { version, ...values } = input;
    return this.underClient(actor, clientId, async () => {
      await this.assertKnown(actor.tenantId, values);
      const [current] = await this.requirement.store.list(actor.tenantId, { where: { clientId } });
      values.requiredSkills = await this.skills(
        actor.tenantId,
        values.requiredSkills,
        current?.requiredSkills ?? [],
      );
      if (!current) {
        if (version !== 0) {
          throw new ValidationError('Requirements have not been saved before');
        }
        return this.records.create(this.requirement, actor, { ...values, clientId });
      }
      return this.records.change(this.requirement, actor, current.id, version, values);
    });
  }

  /** What duplicates are recognised by, for every client of the agency. */
  async identities(tenantId: string): Promise<Array<ClientIdentity & { id: string }>> {
    const clients = await this.client.store.list(tenantId);
    const phones = new Map<string, Array<string | null>>();
    for (const { clientId, phone } of await this.contact.store.list(tenantId)) {
      phones.set(clientId, [...(phones.get(clientId) ?? []), phone]);
    }
    return clients.map(({ id, name, dateOfBirth }) => ({
      id,
      name,
      dateOfBirth,
      phones: phones.get(id) ?? [],
    }));
  }

  /** Every client with the skills their caregivers need. */
  async neededSkills(
    tenantId: string,
  ): Promise<Array<{ id: string; name: string; skills: readonly string[] }>> {
    const clients = await this.client.store.list(tenantId);
    const needs = await this.requirement.store.list(tenantId);
    return clients.map(({ id, name }) => ({
      id,
      name,
      skills: needs.find((need) => need.clientId === id)?.requiredSkills ?? [],
    }));
  }

  /** Part of renaming or merging a skill, which checks authority and holds these clients first. */
  async replaceSkill(actor: ActorContext, from: string, to: string): Promise<void> {
    for (const need of await this.requirement.store.list(actor.tenantId)) {
      const requiredSkills = withSkillReplaced(need.requiredSkills, from, to);
      if (requiredSkills) {
        await this.records.change(
          this.requirement,
          actor,
          need.id,
          need.version,
          { requiredSkills },
          () => ({ action: 'skillReplaced', identifiers: { from, to } }),
        );
      }
    }
  }

  /** Adds a client's new status, or return date, to the record and to its history. */
  private async recordStatus(
    actor: ActorContext,
    current: Client,
    action: string,
    input: {
      status: ClientStatus;
      reason: string;
      expectedReturnOn: string | null;
      version: number;
    },
  ): Promise<Client> {
    const { status, expectedReturnOn } = input;
    const next = await this.records.change(
      this.client,
      actor,
      current.id,
      input.version,
      { status, expectedReturnOn },
      action,
    );
    await this.records.create(this.statusChange, actor, {
      clientId: current.id,
      fromStatus: current.status,
      toStatus: status,
      reason: input.reason.trim(),
      expectedReturnOn,
    });
    return next;
  }

  private async assertReturnDate(tenantId: string, date: string | null): Promise<void> {
    if (date && date < (await this.today(tenantId))) {
      throw new ValidationError('The expected return date has already passed');
    }
  }

  /** Keeps the text before and after for each health detail that changed. */
  private async keepHealth(actor: ActorContext, before: Client | null, after: Client) {
    for (const field of HEALTH_FIELDS) {
      const old = before?.[field] ?? null;
      if (old !== after[field]) {
        await this.records.create(this.healthChange, actor, {
          clientId: after.id,
          field,
          before: old,
          after: after[field],
        });
      }
    }
  }

  private async signed<T extends RecordMeta>(tenantId: string, items: T[]): Promise<Signed<T>[]> {
    const names = await this.staffNames(
      tenantId,
      items.map((item) => item.createdBy),
    );
    return items.map((item) => ({ ...item, changedBy: names.get(item.createdBy) ?? null }));
  }

  private contactsOf(tenantId: string, clientId: string): Promise<Contact[]> {
    return this.contact.store.list(tenantId, { where: { clientId } });
  }

  private async missing(tenantId: string, clientId: string): Promise<MissingDetail[]> {
    const places = await this.location.store.list(tenantId, { where: { clientId } });
    return missingDetails(await this.contactsOf(tenantId, clientId), places.length);
  }

  private async unchangedSince<T extends RecordMeta>(
    kind: Kind<T>,
    actor: ActorContext,
    id: string,
    version: number,
  ): Promise<T> {
    const record = await this.records.require(kind, actor.tenantId, id);
    if (record.version !== version) {
      throw new ConcurrentModificationError(kind.label, id);
    }
    return record;
  }

  /** Checks a change to what a saved client is recognised by. */
  private async checkIdentity(
    actor: ActorContext,
    { id, name, dateOfBirth }: Client,
    change: Partial<ClientIdentity>,
    confirmDuplicate: boolean | undefined,
  ): Promise<AuditDetails | undefined> {
    const phones = (await this.contactsOf(actor.tenantId, id)).map(({ phone }) => phone);
    const before = { id, name, dateOfBirth, phones };
    return this.checkDuplicates(actor, {
      before,
      after: { ...before, ...change },
      confirmDuplicate,
    });
  }

  /**
   * Asks a person to confirm when a client newly looks like another one of the agency. Call with
   * the agency held, so that two alike cannot be added at once. Returns what to audit.
   */
  private async checkDuplicates(
    actor: ActorContext,
    {
      before,
      after,
      confirmDuplicate,
    }: {
      before: (ClientIdentity & { id: string }) | null;
      after: ClientIdentity;
      confirmDuplicate: boolean | undefined;
    },
  ): Promise<AuditDetails | undefined> {
    const others = (await this.identities(actor.tenantId)).filter(({ id }) => id !== before?.id);
    const known = new Set(before ? likelyDuplicates(before, others).map(({ id }) => id) : []);
    const found = likelyDuplicates(after, others).filter(({ id }) => !known.has(id));
    if (found.length === 0) {
      return undefined;
    }
    if (!confirmDuplicate) {
      const who = hasPermission(actor.permissions, P.clients.records.read)
        ? `: ${found
            .slice(0, 3)
            .map(({ name, dateOfBirth }) =>
              dateOfBirth ? `${name}, born ${dateOfBirth}` : `${name}, no birth date recorded`,
            )
            .join('; ')}`
        : '';
      throw new ConflictError(
        'POSSIBLE_DUPLICATE',
        `This may be a client you already have${who}. Check that it isn’t the same person.`,
      );
    }
    return { duplicateConfirmed: true, matches: found.map(({ id }) => id) };
  }

  /** The area of a postal code, held so that it cannot be removed meanwhile. */
  private async areaByPostalCode(tenantId: string, postalCode: string): Promise<string | null> {
    const area = await this.areaForPostal(tenantId, postalCode);
    return area ? this.liveArea(tenantId, area.id, area.id) : null;
  }

  /**
   * A saved area is never replaced silently, but a new postal code that points somewhere else
   * needs a person to choose. An area picked for a code outside its prefixes stays.
   */
  private async assertAreaStillFits(
    tenantId: string,
    areaId: string,
    before: string,
    after: string,
  ): Promise<void> {
    const now = await this.areaForPostal(tenantId, after);
    if (now?.id === areaId) {
      return;
    }
    if (now) {
      throw new ConflictError(
        'AREA_CHOICE_NEEDED',
        `${after} is in ${now.name}, not the area saved for this address. Choose which to use.`,
      );
    }
    if ((await this.areaForPostal(tenantId, before))?.id === areaId) {
      throw new ConflictError(
        'AREA_CHOICE_NEEDED',
        `${after} isn’t in the area saved for this address. Keep the area or choose another.`,
      );
    }
  }

  /** The area to save: one removed since it was saved becomes none; others are refused. */
  private async liveArea(
    tenantId: string,
    areaId: string | null,
    saved: string | null,
  ): Promise<string | null> {
    if (!areaId || (await this.areas(tenantId, [areaId])).length > 0) {
      return areaId;
    }
    if (areaId === saved) {
      return null;
    }
    throw new ValidationError('That area isn’t in your agency.');
  }

  private async assertKnown(tenantId: string, values: RequirementsInput): Promise<void> {
    if (values.genderStrict && !values.genderPreference) {
      throw new ValidationError(
        'Choose the caregiver gender the client wants, or untick “strict”.',
      );
    }
    const types = await this.caregivers.existingCredentialTypes(
      tenantId,
      values.requiredCredentialTypeIds,
    );
    if (types.length !== new Set(values.requiredCredentialTypeIds).size) {
      throw new ValidationError('Unknown credential type');
    }
    const excluded = await this.caregivers.existingCaregivers(
      tenantId,
      values.excludedCaregiverIds,
    );
    if (excluded.length !== new Set(values.excludedCaregiverIds).size) {
      throw new ValidationError('Unknown caregiver');
    }
  }

  /** Locks the client, so changes to its contacts and locations happen one at a time. */
  private underClient<T>(actor: ActorContext, clientId: string, work: () => Promise<T>) {
    return this.records.run(async () => {
      if (!(await this.client.store.lock(actor.tenantId, clientId))) {
        throw new NotFoundError('Client', clientId);
      }
      return work();
    });
  }

  private async child<T extends Child>(
    kind: Kind<T>,
    actor: ActorContext,
    clientId: string,
    id: string,
  ): Promise<T> {
    const record = await this.records.require(kind, actor.tenantId, id);
    if (record.clientId !== clientId) {
      throw new NotFoundError(kind.label, id);
    }
    return record;
  }

  /** Only one contact, and one location, is primary. */
  private async demoteOthers<T extends Child>(
    kind: Kind<T>,
    actor: ActorContext,
    clientId: string,
    isPrimary: boolean,
    keep?: string,
  ): Promise<void> {
    if (!isPrimary) {
      return;
    }
    const others = await kind.store.list(actor.tenantId, {
      where: { clientId, isPrimary: true } as Partial<T>,
    });
    for (const other of others.filter((item) => item.id !== keep)) {
      await this.records.change(kind, actor, other.id, other.version, {
        isPrimary: false,
      } as Partial<NewRecord<T>>);
    }
  }
}

function assertNewContact(contact: ContactInput, others: readonly Contact[]): void {
  if (others.some((other) => sameContact(contact, other))) {
    throw new ConflictError(
      'DUPLICATE_CONTACT',
      `${contact.name.trim()} is already a contact of this client.`,
    );
  }
}

/**
 * The postal code to save, written the usual way. An address saved before codes were checked can
 * still be edited as long as its postal code and province stay as they were.
 */
function checkedPostalCode(
  input: Pick<Location, 'postalCode' | 'province'>,
  saved: Pick<Location, 'postalCode' | 'province'> | null,
): string {
  const unchanged =
    saved?.postalCode === input.postalCode.trim() && saved.province === input.province.trim();
  const problem = unchanged ? null : postalCodeProblem(input.postalCode, input.province);
  if (problem) {
    throw new ValidationError(problem);
  }
  return normalizePostalCode(input.postalCode) ?? input.postalCode;
}
