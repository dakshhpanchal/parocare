import type { AuthorizeSensitive } from '../../../shared/application/ports.js';
import { authorize, type Kind, type Records } from '../../../shared/application/records.js';
import { Permission as P } from '../../../shared/auth/permissions.js';
import { ValidationError } from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import {
  MAX_TRAVEL_MINUTES,
  normalizePrefixes,
  orderedPair,
  type Area,
  type AreaTravel,
} from '../domain/area.js';

export type AreaList = { areas: Area[]; travel: AreaTravel[] };

/** Areas and the drive between them. Managed with the agency's settings. */
export class AreaService {
  constructor(
    private readonly areas: Kind<Area>,
    private readonly travel: Kind<AreaTravel>,
    private readonly records: Records,
    private readonly authorizeSensitive: AuthorizeSensitive,
  ) {}

  async list(actor: ActorContext): Promise<AreaList> {
    authorize(actor, P.agency.settings.read);
    return {
      areas: await this.areas.store.list(actor.tenantId, { orderBy: 'name' }),
      travel: await this.travel.store.list(actor.tenantId),
    };
  }

  add(actor: ActorContext, name: string, postalPrefixes: readonly string[] = []): Promise<Area> {
    authorize(actor, P.agency.settings.update);
    const prefixes = normalizePrefixes(postalPrefixes);
    return this.records.run(async () => {
      await this.holdAgency(actor);
      await this.assertFree(actor.tenantId, name, prefixes, null);
      return this.records.create(this.areas, actor, {
        name: name.trim(),
        postalPrefixes: prefixes,
      });
    });
  }

  /** Renames the area and, when given, replaces its postal prefixes. */
  update(
    actor: ActorContext,
    id: string,
    input: { name: string; postalPrefixes?: readonly string[] | undefined; version: number },
  ) {
    authorize(actor, P.agency.settings.update);
    const prefixes = input.postalPrefixes ? normalizePrefixes(input.postalPrefixes) : null;
    return this.records.run(async () => {
      await this.holdAgency(actor);
      const current = await this.records.require(this.areas, actor.tenantId, id);
      await this.assertFree(actor.tenantId, input.name, prefixes ?? current.postalPrefixes, id);
      return this.records.change(this.areas, actor, id, input.version, {
        name: input.name.trim(),
        ...(prefixes ? { postalPrefixes: prefixes } : {}),
      });
    });
  }

  /** Places and caregivers in the area simply have no area afterwards. */
  remove(actor: ActorContext, id: string): Promise<void> {
    authorize(actor, P.agency.settings.update);
    return this.records.run(async () => {
      await this.holdAgency(actor);
      await this.records.require(this.areas, actor.tenantId, id);
      for (const pair of await this.pairsOf(actor.tenantId, id)) {
        await this.records.remove(this.travel, actor, pair.id);
      }
      await this.records.remove(this.areas, actor, id);
    });
  }

  /** Sets or clears the usual drive between two different areas. */
  setTravel(
    actor: ActorContext,
    input: { fromAreaId: string; toAreaId: string; minutes: number | null },
  ): Promise<AreaTravel | null> {
    authorize(actor, P.agency.settings.update);
    if (input.fromAreaId === input.toAreaId) {
      throw new ValidationError(
        'Travel inside one area is the normal travel time in Settings, so pick two different areas.',
      );
    }
    if (
      input.minutes !== null &&
      (!Number.isInteger(input.minutes) || input.minutes < 0 || input.minutes > MAX_TRAVEL_MINUTES)
    ) {
      throw new ValidationError('Travel time has to be between 0 and 600 minutes.');
    }
    return this.records.run(async () => {
      await this.holdAgency(actor);
      for (const id of [input.fromAreaId, input.toAreaId]) {
        await this.records.require(this.areas, actor.tenantId, id);
      }
      const pair = orderedPair(input.fromAreaId, input.toAreaId);
      const [current] = await this.travel.store.list(actor.tenantId, { where: pair });
      if (input.minutes === null) {
        if (current) {
          await this.records.remove(this.travel, actor, current.id);
        }
        return null;
      }
      return current
        ? this.records.change(this.travel, actor, current.id, current.version, {
            minutes: input.minutes,
          })
        : this.records.create(this.travel, actor, { ...pair, minutes: input.minutes });
    });
  }

  private async pairsOf(tenantId: string, areaId: string): Promise<AreaTravel[]> {
    return [
      ...(await this.travel.store.list(tenantId, { where: { firstAreaId: areaId } })),
      ...(await this.travel.store.list(tenantId, { where: { secondAreaId: areaId } })),
    ];
  }

  /**
   * Checks authority again while holding the agency. Holding it also stops two people taking
   * the same name, prefix or pair at once.
   */
  private holdAgency(actor: ActorContext): Promise<void> {
    return this.authorizeSensitive(actor, P.agency.settings.update);
  }

  /** Call with the agency held. */
  private async assertFree(
    tenantId: string,
    name: string,
    prefixes: readonly string[],
    exceptId: string | null,
  ) {
    const wanted = name.trim().toLowerCase();
    if (!wanted) {
      throw new ValidationError('Give the area a name.');
    }
    const others = (await this.areas.store.list(tenantId)).filter((area) => area.id !== exceptId);
    if (others.some((area) => area.name.toLowerCase() === wanted)) {
      throw new ValidationError('There’s already an area with that name.');
    }
    for (const prefix of prefixes) {
      const holder = others.find((area) => area.postalPrefixes.includes(prefix));
      if (holder) {
        throw new ValidationError(
          `${prefix} is already in ${holder.name}. A prefix belongs to one area.`,
        );
      }
    }
  }
}
