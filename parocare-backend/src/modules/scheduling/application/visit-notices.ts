import type {
  CaregiverLookup,
  ClientLookup,
  Reachable,
} from '../../../shared/application/ports.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { Notifier } from '../../../shared/notifications/ports.js';
import { visitText } from '../../../shared/time/zoned.js';
import { termsChanged, type Visit } from '../domain/visit.js';
import type { VisitChange } from './ports.js';

/** Client names, for the in-app copy only. Email never names a client: it is not private enough. */
type Names = ReadonlyMap<string, string>;

/** "Mon 21 Dec, 9:00 AM–10:00 AM", followed by the client's name when names are given. */
function when(visit: Visit, names?: Names): string {
  const name = names?.get(visit.clientId);
  return name ? `${visitText(visit)} with ${name}` : visitText(visit);
}

/** The same message twice: in the app with client names, by email without. */
type Message = { body: string; emailBody: string };

function both(write: (names?: Names) => string, names: Names): Message {
  return { body: write(names), emailBody: write() };
}

export class VisitNotices {
  constructor(
    private readonly notifier: Notifier,
    private readonly caregivers: CaregiverLookup,
    private readonly reachable: Reachable,
    private readonly clients: ClientLookup,
  ) {}

  private async names(tenantId: string, visits: readonly Visit[]): Promise<Names> {
    const ids = [...new Set(visits.map((visit) => visit.clientId))];
    const facts = ids.length > 0 ? await this.clients.facts(tenantId, ids) : [];
    return new Map(facts.map((client) => [client.id, client.name]));
  }

  /** Tells caregivers about a change to a visit they have already been told about. */
  async changed(
    actor: ActorContext,
    { before, after }: VisitChange,
    /** Someone the office just spoke to, who needs no phone call when they can't be reached. */
    spokenTo: string | null = null,
  ): Promise<string[]> {
    const phone: string[] = [];
    const had = before.publishedAt && before.status !== 'cancelled' ? before.caregiverId : null;
    const has = after.publishedAt && after.status !== 'cancelled' ? after.caregiverId : null;
    if (!had && !has) {
      return phone;
    }
    const names = await this.names(actor.tenantId, [before, after]);
    if (had && had !== has) {
      const message = both((n) => `No longer yours: ${when(before, n)}.`, names);
      await this.tell(phone, actor, had, 'A visit was removed', message, had !== spokenTo);
    }
    if (has && has !== had) {
      const message = both((n) => `${when(after, n)}.`, names);
      await this.tell(phone, actor, has, 'You have a new visit', message);
    }
    if (
      has &&
      has === had &&
      (termsChanged(before, after) || before.instructions !== after.instructions)
    ) {
      await this.tell(
        phone,
        actor,
        has,
        'A visit changed',
        both(
          (n) => `Was ${when(before, n)}. Now ${when(after, n)}. Check the details in Parocare.`,
          names,
        ),
      );
    }
    return phone;
  }

  /** A change to a whole series: one message per caregiver, however many visits. */
  async changedTogether(actor: ActorContext, changes: readonly VisitChange[]): Promise<string[]> {
    const [only] = changes;
    if (changes.length <= 1) {
      return only ? this.changed(actor, only) : [];
    }
    const phone: string[] = [];
    type Action = 'removed' | 'added' | 'changed';
    const counts = new Map<string, Record<Action, Visit[]>>();
    const count = (id: string, visit: Visit, action: Action) => {
      const entry: Record<Action, Visit[]> = counts.get(id) ?? {
        removed: [],
        added: [],
        changed: [],
      };
      entry[action].push(visit);
      counts.set(id, entry);
    };
    for (const { before, after } of changes) {
      const had = before.publishedAt && before.status !== 'cancelled' ? before.caregiverId : null;
      const has = after.publishedAt && after.status !== 'cancelled' ? after.caregiverId : null;
      if (had && had !== has) {
        count(had, before, 'removed');
      }
      if (has && has !== had) {
        count(has, after, 'added');
      }
      if (
        has &&
        has === had &&
        (termsChanged(before, after) || before.instructions !== after.instructions)
      ) {
        count(has, before, 'changed');
      }
    }
    // Preserve the original commitments in the queued notification. At dispatch
    // they may already be unassigned. Keep client and care details out of email.
    const names = await this.names(
      actor.tenantId,
      changes.flatMap(({ before, after }) => [before, after]),
    );
    const byTime = (a: Visit, b: Visit) =>
      a.date.localeCompare(b.date) || a.startMinute - b.startMinute;
    for (const [caregiverId, actions] of counts) {
      const own = Object.values(actions).flat();
      const clientIds = new Set(own.map((visit) => visit.clientId));
      // One client for all of them: name them once, not in every line.
      const [onlyClient] = clientIds.size === 1 ? [...clientIds] : [];
      const write = (n?: Names) => {
        const each = onlyClient ? undefined : n;
        const parts = Object.entries(actions)
          .filter(([, items]) => items.length)
          .map(
            ([action, items]) =>
              `${items.length} ${action} (${[...items]
                .sort(byTime)
                .map((visit) => when(visit, each))
                .join('; ')})`,
          );
        const name = onlyClient ? n?.get(onlyClient) : undefined;
        return `Visits${name ? ` with ${name}` : ''}: ${parts.join(', ')}. Check your schedule in Parocare.`;
      };
      await this.tell(phone, actor, caregiverId, 'Your schedule changed', both(write, names));
    }
    return phone;
  }

  /** These caregivers by name, and whether Parocare can tell them or they have to be phoned. */
  async audience(
    tenantId: string,
    caregiverIds: readonly string[],
  ): Promise<Array<{ id: string; name: string; reachable: boolean }>> {
    const people = await this.caregivers.facts(tenantId, caregiverIds);
    const working = await this.reachable(
      tenantId,
      people.map((person) => person.userId).filter((id) => id !== null),
    );
    return people
      .map(({ id, name, userId }) => ({
        id,
        name,
        reachable: userId !== null && working.has(userId),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** One message per caregiver. */
  async published(tenantId: string, visits: readonly Visit[]): Promise<void> {
    const groups = new Map<string, Visit[]>();
    for (const visit of visits) {
      if (visit.caregiverId) {
        groups.set(visit.caregiverId, [...(groups.get(visit.caregiverId) ?? []), visit]);
      }
    }
    const people = await this.caregivers.facts(tenantId, [...groups.keys()]);
    const names = await this.names(tenantId, visits);
    for (const person of people) {
      const own = (groups.get(person.id) ?? []).sort(
        (a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute,
      );
      const [first] = own;
      if (!person.userId || !first) {
        continue;
      }
      const write = (n?: Names) =>
        `You have ${own.length} new ${own.length === 1 ? 'visit' : 'visits'}. The first is ${when(first, n)}.`;
      await this.notifier.notify({
        tenantId,
        userIds: [person.userId],
        category: 'schedule',
        title: 'Your schedule was published',
        ...both(write, names),
        link: '/my/schedule',
        email: true,
      });
    }
  }

  /** Someone without a working account gets no email, so whoever changed it is asked to phone. */
  private async tell(
    followUp: string[],
    { tenantId, actorId }: ActorContext,
    caregiverId: string,
    title: string,
    { body, emailBody }: Message,
    phone = true,
  ): Promise<void> {
    const [person] = await this.caregivers.facts(tenantId, [caregiverId]);
    if (!person) {
      return;
    }
    const { userId } = person;
    const reachable = userId && (await this.reachable(tenantId, [userId])).has(userId);
    if (userId && reachable) {
      await this.notifier.notify({
        tenantId,
        userIds: [userId],
        category: 'schedule',
        title,
        body: phone ? `${person.name} — ${body}` : body,
        emailBody: phone ? `${person.name} — ${emailBody}` : emailBody,
        ...(phone ? { scheduleChangeFor: caregiverId } : {}),
        link: '/my/schedule',
        email: true,
      });
    }
    if (phone && !reachable) {
      followUp.push(person.name);
      await this.notifier.notify({
        tenantId,
        userIds: [actorId],
        category: 'schedule',
        title: `Please phone ${person.name}`,
        body: `They have no working sign-in account, so Parocare could not tell them. ${title}: ${emailBody}`,
        link: '/schedule',
        email: false,
      });
    }
  }
}
