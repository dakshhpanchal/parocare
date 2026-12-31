import type { CaregiverLookup, ClientLookup } from '../../../shared/application/ports.js';
import { authorize, type Kind, type Records } from '../../../shared/application/records.js';
import { Permission as P } from '../../../shared/auth/permissions.js';
import { NotFoundError, ValidationError } from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { Notifier, StaffDirectory } from '../../../shared/notifications/ports.js';
import type { AgencyClock } from '../../../shared/time/agency-clock.js';
import type { SchedulingService } from '../../scheduling/application/scheduling-service.js';
import type { WallTime } from '../../../shared/time/zoned.js';
import type { Entry, Incident, IncidentKind } from '../domain/incident.js';

const KIND_WORDS: Record<IncidentKind, string> = {
  incident: 'an incident',
  complaint: 'a complaint',
  medication: 'a medication event',
  error: 'an error',
  other: 'something else',
};

/** Times as the agency's clock reads them. */
export type IncidentInput = Pick<
  Incident,
  | 'kind'
  | 'summary'
  | 'description'
  | 'severity'
  | 'ownerId'
  | 'clientId'
  | 'caregiverId'
  | 'visitId'
> & { occurredAt: WallTime | null; officeKnewAt: WallTime | null };

export type IncidentQuery = {
  status?: Incident['status'];
  kind?: Incident['kind'];
  severity?: Incident['severity'];
  clientId?: string;
  caregiverId?: string;
  ownerId?: string;
  search?: string;
  page: number;
  pageSize: number;
};

export class IncidentService {
  constructor(
    private readonly incidents: Kind<Incident>,
    private readonly entries: Kind<Entry>,
    private readonly clients: ClientLookup,
    private readonly caregivers: CaregiverLookup,
    private readonly scheduling: SchedulingService,
    private readonly staff: () => StaffDirectory,
    private readonly notifier: Notifier,
    private readonly lockAgency: (tenantId: string) => Promise<void>,
    private readonly records: Records,
    private readonly clock: AgencyClock,
  ) {}

  async list(actor: ActorContext, query: IncidentQuery) {
    authorize(actor, P.incidents.records.read);
    const { page, pageSize, search, ...filters } = query;
    const where = Object.fromEntries(
      Object.entries(filters).filter(([, value]) => value !== undefined),
    );
    const needle = search?.trim().toLowerCase();
    if (!needle) {
      const result = await this.incidents.store.page(actor.tenantId, {
        page,
        pageSize,
        ...(Object.keys(where).length > 0 ? { where } : {}),
        orderBy: 'number',
        direction: 'desc',
      });
      return {
        items: await this.views(actor.tenantId, result.items),
        totalItems: result.totalItems,
      };
    }
    // Words are matched against the summary, the description and the people named.
    const all = await this.views(
      actor.tenantId,
      await this.incidents.store.list(actor.tenantId, {
        ...(Object.keys(where).length > 0 ? { where } : {}),
        orderBy: 'number',
        direction: 'desc',
      }),
    );
    const found = all.filter((item) =>
      [item.summary, item.description, item.clientName, item.caregiverName, `INC-${item.number}`]
        .filter(Boolean)
        .some((text) => String(text).toLowerCase().includes(needle)),
    );
    return {
      items: found.slice((page - 1) * pageSize, page * pageSize),
      totalItems: found.length,
    };
  }

  /** The client's visits on a day, to link the incident to one. */
  async visitsOn(actor: ActorContext, clientId: string, date: string) {
    authorize(actor, P.incidents.records.create);
    const visits = (await this.scheduling.inRange(actor.tenantId, date, date)).filter(
      (visit) => visit.clientId === clientId,
    );
    const views = await this.scheduling.views(actor.tenantId, visits, null);
    return views
      .map((visit) => ({
        id: visit.id,
        date: visit.date,
        startMinute: visit.startMinute,
        endMinute: visit.endMinute,
        status: visit.status,
        service: visit.service,
        caregiverId: visit.caregiverId,
        caregiverName: visit.caregiverName,
      }))
      .sort((a, b) => a.startMinute - b.startMinute);
  }

  async get(actor: ActorContext, id: string) {
    authorize(actor, P.incidents.records.read);
    const incident = await this.records.require(this.incidents, actor.tenantId, id);
    const [view] = await this.views(actor.tenantId, [incident]);
    const entries = await this.entries.store.list(actor.tenantId, {
      where: { incidentId: id },
      orderBy: 'seq',
    });
    const people = await this.staff().contacts(
      actor.tenantId,
      entries.map((entry) => entry.createdBy),
    );
    return {
      ...(view as NonNullable<typeof view>),
      timeline: await Promise.all(
        entries.map(async (entry) => ({
          kind: entry.kind,
          body: entry.body,
          by: people.find((person) => person.id === entry.createdBy)?.name ?? '',
          at: await this.clock.text(actor.tenantId, entry.createdAt),
        })),
      ),
    };
  }

  create(actor: ActorContext, input: IncidentInput) {
    authorize(actor, P.incidents.records.create);
    return this.records.run(async () => {
      await this.assertLinks(actor.tenantId, input);
      const times = await this.times(actor.tenantId, input);
      await this.lockAgency(actor.tenantId);
      const [last] = await this.incidents.store.list(actor.tenantId, {
        orderBy: 'number',
        direction: 'desc',
      });
      const incident = await this.records.create(this.incidents, actor, {
        ...input,
        ...times,
        number: (last?.number ?? 0) + 1,
        status: 'open',
        resolution: null,
        resolvedAt: null,
        resolvedBy: null,
      });
      await this.add(
        actor,
        incident.id,
        'created',
        `Recorded as ${KIND_WORDS[input.kind]} with ${input.severity} severity`,
      );
      await this.tellOwner(actor, incident);
      return this.get(actor, incident.id);
    });
  }

  update(actor: ActorContext, id: string, input: IncidentInput & { version: number }) {
    authorize(actor, P.incidents.records.update);
    const { version, ...values } = input;
    return this.records.run(async () => {
      const before = await this.records.require(this.incidents, actor.tenantId, id);
      await this.assertLinks(actor.tenantId, values);
      const after = await this.records.change(this.incidents, actor, id, version, {
        ...values,
        ...(await this.times(actor.tenantId, values)),
      });
      if (before.kind !== after.kind) {
        await this.add(
          actor,
          id,
          'action',
          `Type changed from ${KIND_WORDS[before.kind]} to ${KIND_WORDS[after.kind]}`,
        );
      }
      if (before.severity !== after.severity) {
        await this.add(
          actor,
          id,
          'severity',
          `Severity changed from ${before.severity} to ${after.severity}`,
        );
      }
      if (before.ownerId !== after.ownerId) {
        const [owner] = after.ownerId
          ? await this.staff().contacts(actor.tenantId, [after.ownerId])
          : [];
        await this.add(actor, id, 'owner', `Owner is now ${owner?.name ?? 'nobody'}`);
        await this.tellOwner(actor, after);
      }
      return this.get(actor, id);
    });
  }

  addEntry(actor: ActorContext, id: string, input: { kind: 'note' | 'action'; body: string }) {
    authorize(actor, P.incidents.records.update);
    return this.records.run(async () => {
      await this.records.require(this.incidents, actor.tenantId, id);
      await this.add(actor, id, input.kind, input.body.trim());
      return this.get(actor, id);
    });
  }

  resolve(actor: ActorContext, id: string, input: { resolution: string; version: number }) {
    authorize(actor, P.incidents.records.resolve);
    return this.records.run(async () => {
      const incident = await this.records.require(this.incidents, actor.tenantId, id);
      if (incident.status === 'resolved') {
        throw new ValidationError('This incident is already resolved.');
      }
      if (!incident.ownerId) {
        throw new ValidationError(
          'Give this incident an owner first, so someone is responsible for how it was resolved.',
        );
      }
      await this.records.change(
        this.incidents,
        actor,
        id,
        input.version,
        {
          status: 'resolved',
          resolution: input.resolution.trim(),
          resolvedAt: this.records.now(),
          resolvedBy: actor.actorId,
        },
        'resolved',
      );
      await this.add(actor, id, 'resolved', input.resolution.trim());
      return this.get(actor, id);
    });
  }

  reopen(actor: ActorContext, id: string, input: { reason: string; version: number }) {
    authorize(actor, P.incidents.records.resolve);
    return this.records.run(async () => {
      const incident = await this.records.require(this.incidents, actor.tenantId, id);
      if (incident.status !== 'resolved') {
        throw new ValidationError('This incident is still open, so there’s nothing to reopen.');
      }
      await this.records.change(
        this.incidents,
        actor,
        id,
        input.version,
        {
          status: 'open',
          resolution: null,
          resolvedAt: null,
          resolvedBy: null,
        },
        'reopened',
      );
      await this.add(actor, id, 'reopened', input.reason.trim());
      return this.get(actor, id);
    });
  }

  /** Turns wall times into instants. Neither may be in the future, nor knowing before happening. */
  private async times(tenantId: string, input: IncidentInput) {
    const at = (wall: WallTime | null) =>
      wall ? this.clock.toInstant(tenantId, wall) : Promise.resolve(null);
    const occurredAt = await at(input.occurredAt);
    const officeKnewAt = await at(input.officeKnewAt);
    const now = this.records.now();
    if ((occurredAt && occurredAt > now) || (officeKnewAt && officeKnewAt > now)) {
      throw new ValidationError('These times can’t be in the future.');
    }
    if (occurredAt && officeKnewAt && officeKnewAt < occurredAt) {
      throw new ValidationError('The office can’t have heard of it before it happened.');
    }
    return { occurredAt, officeKnewAt };
  }

  private add(actor: ActorContext, incidentId: string, kind: Entry['kind'], body: string) {
    return this.entries.store.insert(this.records.build<Entry>(actor, { incidentId, kind, body }));
  }

  private async tellOwner(actor: ActorContext, incident: Incident): Promise<void> {
    if (incident.ownerId && incident.ownerId !== actor.actorId) {
      await this.notifier.notify({
        tenantId: actor.tenantId,
        userIds: [incident.ownerId],
        category: 'staff',
        title: `Incident INC-${incident.number} is yours`,
        body: 'You are the owner of an incident. Open it in Parocare for the details.',
        link: `/incidents/${incident.id}`,
        email: true,
      });
    }
  }

  /** Every link must be to this agency's own records, and the owner an active office account. */
  private async assertLinks(tenantId: string, input: IncidentInput): Promise<void> {
    if (input.clientId && (await this.clients.facts(tenantId, [input.clientId])).length === 0) {
      throw new ValidationError('That client isn’t in your agency.');
    }
    if (
      input.caregiverId &&
      (await this.caregivers.existingCaregivers(tenantId, [input.caregiverId])).length === 0
    ) {
      throw new ValidationError('That caregiver isn’t in your agency.');
    }
    if (input.visitId) {
      const visit = await this.scheduling.find(tenantId, input.visitId);
      if (!visit) {
        throw new NotFoundError('Visit', input.visitId);
      }
      if (input.clientId && visit.clientId !== input.clientId) {
        throw new ValidationError('That visit belongs to a different client.');
      }
    }
    if (input.ownerId) {
      const holders = await this.staff().holders(tenantId, P.incidents.records.update);
      if (!holders.includes(input.ownerId)) {
        throw new ValidationError(
          'The owner has to be an active staff member who handles incidents.',
        );
      }
    }
  }

  private async views(tenantId: string, items: Incident[]) {
    const clients = await this.clients.facts(
      tenantId,
      items.map((item) => item.clientId).filter((id) => id !== null),
    );
    const people = await this.caregivers.facts(
      tenantId,
      items.map((item) => item.caregiverId).filter((id) => id !== null),
    );
    const owners = await this.staff().contacts(
      tenantId,
      items.map((item) => item.ownerId).filter((id) => id !== null),
    );
    return Promise.all(
      items.map(async (item) => ({
        ...item,
        clientName: clients.find((client) => client.id === item.clientId)?.name ?? null,
        caregiverName: people.find((person) => person.id === item.caregiverId)?.name ?? null,
        ownerName: owners.find((owner) => owner.id === item.ownerId)?.name ?? null,
        reportedAt: await this.clock.text(tenantId, item.createdAt),
        occurredAt: item.occurredAt ? await this.clock.text(tenantId, item.occurredAt) : null,
        officeKnewAt: item.officeKnewAt ? await this.clock.text(tenantId, item.officeKnewAt) : null,
      })),
    );
  }
}
