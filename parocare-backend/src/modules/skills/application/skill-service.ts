import { createHash } from 'node:crypto';

import type { AuthorizeSensitive } from '../../../shared/application/ports.js';
import { authorize, type Kind, type Records } from '../../../shared/application/records.js';
import { hasPermission, Permission as P } from '../../../shared/auth/permissions.js';
import {
  AuthorizationError,
  ConcurrentModificationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import { nameKey, tidyLabel } from '../../../shared/text/keys.js';
import type { Skill } from '../domain/skill.js';

export type SkillView = Skill & {
  /** Null for those who may not read the records concerned. */
  caregivers: number | null;
  clients: number | null;
};

/** What merging one skill into another would touch. */
export type SkillMergeImpact = {
  from: string;
  into: string;
  /** Caregivers who have the skill that goes away. */
  caregivers: string[];
  /** Clients who require it. */
  clients: string[];
  /** Sent back to confirm the merge. Stands for the records themselves, not how many there are. */
  token: string;
};

type Named = { id: string; name: string };

/** Records of other modules that keep a skill by name. */
export interface SkillUses {
  caregivers(tenantId: string): Promise<Array<Named & { skills: readonly string[] }>>;
  clients(tenantId: string): Promise<Array<Named & { skills: readonly string[] }>>;
  lockClient(tenantId: string, clientId: string): Promise<boolean>;
  /** Writes `to` wherever a record has `from`, once. */
  replace(actor: ActorContext, from: string, to: string): Promise<void>;
}

/** The skills an agency uses, so that both sides of a match are spelled the same way. */
export class SkillService {
  constructor(
    private readonly skills: Kind<Skill>,
    private readonly records: Records,
    private readonly authorizeSensitive: AuthorizeSensitive,
    private readonly lockAgency: (tenantId: string) => Promise<void>,
    private readonly uses: SkillUses,
  ) {}

  async list(actor: ActorContext): Promise<SkillView[]> {
    const mayPeople = hasPermission(actor.permissions, P.caregivers.profiles.read);
    const mayClients = hasPermission(actor.permissions, P.clients.requirements.read);
    if (!mayPeople && !mayClients) {
      throw new AuthorizationError(P.caregivers.profiles.read);
    }
    const { tenantId } = actor;
    const all = await this.skills.store.list(tenantId, { orderBy: 'name' });
    const people = mayPeople ? await this.uses.caregivers(tenantId) : null;
    const clients = mayClients ? await this.uses.clients(tenantId) : null;
    return all.map((skill) => ({
      ...skill,
      caregivers: people ? having(people, skill.name).length : null,
      clients: clients ? having(clients, skill.name).length : null,
    }));
  }

  /** For whoever may give a caregiver a skill, or say a client needs one. */
  add(actor: ActorContext, name: string): Promise<Skill> {
    if (!hasPermission(actor.permissions, P.clients.requirements.update)) {
      authorize(actor, P.caregivers.profiles.update);
    }
    return this.records.run(async () => {
      await this.lockAgency(actor.tenantId);
      const values = { name: await this.freeName(actor.tenantId, name, null) };
      return this.records.create(this.skills, actor, values, values);
    });
  }

  /** Changes how a skill is written, everywhere it is used. Nobody's matches change. */
  rename(actor: ActorContext, id: string, input: { name: string; version: number }) {
    authorize(actor, P.agency.settings.update);
    return this.records.run(async () => {
      const skill = await this.take(actor, id);
      if (skill.version !== input.version) {
        throw new ConcurrentModificationError(this.skills.label, id);
      }
      const name = await this.freeName(actor.tenantId, input.name, id);
      const next = await this.records.change(
        this.skills,
        actor,
        id,
        input.version,
        { name },
        (before, after) => ({
          action: 'updated',
          identifiers: { before: before.name, after: after.name },
        }),
      );
      await this.uses.replace(actor, skill.name, name);
      return next;
    });
  }

  /** Only a skill nobody has and no client needs. One that is used is merged instead. */
  remove(actor: ActorContext, id: string): Promise<void> {
    authorize(actor, P.agency.settings.update);
    return this.records.run(async () => {
      const skill = await this.take(actor, id);
      const { caregivers, clients } = await this.usersOf(actor.tenantId, skill.name);
      if (caregivers.length + clients.length > 0) {
        throw new ConflictError(
          'SKILL_IN_USE',
          `“${skill.name}” is used by ${count(caregivers.length, 'caregiver')} and ${count(clients.length, 'client')}. Merge it into another skill instead.`,
        );
      }
      await this.records.remove(this.skills, actor, id, { name: skill.name });
    });
  }

  async mergeImpact(actor: ActorContext, id: string, intoId: string): Promise<SkillMergeImpact> {
    authorize(actor, P.agency.settings.update);
    const { tenantId } = actor;
    return this.impactOf(
      tenantId,
      await this.records.require(this.skills, tenantId, id),
      await this.records.require(this.skills, tenantId, intoId),
    );
  }

  /**
   * Two labels for one skill become one: whoever has or needs the first has or needs the second.
   * `confirmed` is the token of the impact the person was shown; if that is out of date, nothing
   * changes.
   */
  merge(actor: ActorContext, id: string, input: { intoId: string; confirmed: string }) {
    authorize(actor, P.agency.settings.update);
    return this.records.run(async () => {
      const from = await this.take(actor, id, input.intoId);
      const into = await this.records.require(this.skills, actor.tenantId, input.intoId);
      const { token, caregivers, clients } = await this.impactOf(actor.tenantId, from, into);
      if (token !== input.confirmed) {
        throw changed();
      }
      await this.uses.replace(actor, from.name, into.name);
      await this.records.remove(this.skills, actor, id, {
        name: from.name,
        mergedInto: into.name,
        mergedIntoId: into.id,
        affected: { caregivers: caregivers.length, clients: clients.length },
      });
      return into;
    });
  }

  /**
   * The agency's wording for these skills, held so that none is renamed or merged meanwhile. One
   * that is not in the list is refused, unless the record already had it.
   */
  async known(
    tenantId: string,
    wanted: readonly string[],
    saved: readonly string[] = [],
  ): Promise<string[]> {
    if (wanted.length === 0) {
      return [];
    }
    const all = await this.skills.store.list(tenantId);
    const found = wanted.map((name) => ({ name, id: matching(all, name)?.id }));
    const held = new Map(
      (
        await this.skills.store.hold(
          tenantId,
          found.flatMap(({ id }) => (id ? [id] : [])),
        )
      ).map((skill) => [skill.id, skill.name]),
    );
    const kept = new Set(saved.map(nameKey));
    const names = found.map(({ name, id }) => {
      const current = id && held.get(id);
      if (!current && !kept.has(nameKey(name))) {
        throw new ValidationError(
          `“${tidyLabel(name)}” isn’t in your agency’s skill list. Add it to the list first.`,
        );
      }
      return current || tidyLabel(name);
    });
    return [...new Map(names.map((name) => [nameKey(name), name])).values()];
  }

  /** Those of the names that are not in the agency's list. */
  async unknown(tenantId: string, names: readonly string[]): Promise<string[]> {
    const all = names.length > 0 ? await this.skills.store.list(tenantId) : [];
    return names.filter((name) => !matching(all, name));
  }

  /**
   * Checks authority again, then holds the agency, every client that needs the skill, and the
   * skill itself, in the order in which saving a requirement takes them.
   */
  private async take(actor: ActorContext, id: string, otherId?: string): Promise<Skill> {
    const { tenantId } = actor;
    await this.authorizeSensitive(actor, P.agency.settings.update);
    const seen = await this.records.require(this.skills, tenantId, id);
    const clients = having(await this.uses.clients(tenantId), seen.name).map((item) => item.id);
    for (const clientId of clients.sort()) {
      await this.uses.lockClient(tenantId, clientId);
    }
    // From here nobody can be given this skill.
    for (const skillId of [id, ...(otherId ? [otherId] : [])].sort()) {
      if (!(await this.skills.store.lock(tenantId, skillId))) {
        throw new NotFoundError(this.skills.label, skillId);
      }
    }
    const skill = await this.records.require(this.skills, tenantId, id);
    const now = having(await this.uses.clients(tenantId), skill.name);
    if (skill.name !== seen.name || now.some((client) => !clients.includes(client.id))) {
      throw changed();
    }
    return skill;
  }

  private async impactOf(tenantId: string, from: Skill, into: Skill): Promise<SkillMergeImpact> {
    if (from.id === into.id) {
      throw new ValidationError('Pick two different skills.');
    }
    const { caregivers, clients } = await this.usersOf(tenantId, from.name);
    const ids = (items: Named[]) => items.map((item) => item.id).sort();
    const names = (items: Named[]) => items.map((item) => item.name).sort();
    return {
      from: from.name,
      into: into.name,
      caregivers: names(caregivers),
      clients: names(clients),
      token: createHash('sha256')
        .update(
          JSON.stringify([
            [from.id, from.version],
            [into.id, into.version],
            ids(caregivers),
            ids(clients),
          ]),
        )
        .digest('hex'),
    };
  }

  private async usersOf(tenantId: string, name: string) {
    return {
      caregivers: having(await this.uses.caregivers(tenantId), name),
      clients: having(await this.uses.clients(tenantId), name),
    };
  }

  /** Call with the agency held. */
  private async freeName(tenantId: string, name: string, exceptId: string | null) {
    const wanted = tidyLabel(name);
    if (!wanted) {
      throw new ValidationError('Give the skill a name.');
    }
    const taken = (await this.skills.store.list(tenantId)).find(
      (skill) => skill.id !== exceptId && nameKey(skill.name) === nameKey(wanted),
    );
    if (taken) {
      throw new ValidationError(
        exceptId
          ? `“${taken.name}” is already in the list. Merge the two instead.`
          : `“${taken.name}” is already in the list.`,
      );
    }
    return wanted;
  }
}

const changed = () =>
  new ConflictError(
    'SKILL_IMPACT_CHANGED',
    'What uses this skill has changed since you looked. Check the new list, then confirm again.',
  );

const count = (total: number, noun: string) => `${total} ${noun}${total === 1 ? '' : 's'}`;

function having<T extends { skills: readonly string[] }>(records: readonly T[], name: string): T[] {
  return records.filter((record) =>
    record.skills.some((skill) => nameKey(skill) === nameKey(name)),
  );
}

/** The same spelling first: an old label can differ from another only in an unusual space. */
function matching(skills: readonly Skill[], name: string): Skill | undefined {
  return (
    skills.find((skill) => skill.name.toLowerCase() === name.trim().toLowerCase()) ??
    skills.find((skill) => nameKey(skill.name) === nameKey(name))
  );
}
