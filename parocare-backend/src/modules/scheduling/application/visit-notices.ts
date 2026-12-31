import type { CaregiverLookup, Reachable } from '../../../shared/application/ports.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { Notifier } from '../../../shared/notifications/ports.js';
import { MINUTES_PER_DAY } from '../../../shared/eligibility/dates.js';
import { timeText } from '../../../shared/time/zoned.js';
import { termsChanged, type Visit } from '../domain/visit.js';
import type { VisitChange } from './ports.js';

/** Messages never name a client: email is not private enough. */
function when(visit: Visit): string {
  return `${visit.date}, ${timeText(visit.startMinute)}–${timeText(visit.endMinute)}${visit.endMinute >= MINUTES_PER_DAY ? ' (next day)' : ''}`;
}

export class VisitNotices {
  constructor(
    private readonly notifier: Notifier,
    private readonly caregivers: CaregiverLookup,
    private readonly reachable: Reachable,
  ) {}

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
    if (had && had !== has) {
      const body = `No longer yours: ${when(before)}.`;
      await this.tell(phone, actor, had, 'A visit was removed', body, had !== spokenTo);
    }
    if (has && has !== had) {
      await this.tell(phone, actor, has, 'You have a new visit', `${when(after)}.`);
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
        `Was ${when(before)}. Now ${when(after)}. Check the details in Parocare.`,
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
    const counts = new Map<string, Record<Action, string[]>>();
    const count = (id: string, visit: Visit, action: Action) => {
      const entry: Record<Action, string[]> = counts.get(id) ?? {
        removed: [],
        added: [],
        changed: [],
      };
      entry[action].push(when(visit));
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
    for (const [caregiverId, actions] of counts) {
      const parts = Object.entries(actions)
        .filter(([, items]) => items.length)
        .map(([action, items]) => `${items.length} ${action} (${items.sort().join('; ')})`);
      await this.tell(
        phone,
        actor,
        caregiverId,
        'Your schedule changed',
        `Visits: ${parts.join(', ')}. Check your schedule in Parocare.`,
      );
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
    for (const person of people) {
      const own = groups.get(person.id) ?? [];
      if (!person.userId) {
        continue;
      }
      await this.notifier.notify({
        tenantId,
        userIds: [person.userId],
        category: 'schedule',
        title: 'Your schedule was published',
        body: `You have ${own.length} new ${own.length === 1 ? 'visit' : 'visits'}. The first is ${own[0] ? when(own[0]) : ''}.`,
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
    body: string,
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
        body: `They have no working sign-in account, so Parocare could not tell them. ${title}: ${body}`,
        link: '/schedule',
        email: false,
      });
    }
  }
}
