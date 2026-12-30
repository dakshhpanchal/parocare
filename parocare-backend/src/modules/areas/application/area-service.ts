import { createHash } from 'node:crypto';

import type { AuthorizeSensitive } from '../../../shared/application/ports.js';
import {
  authorize,
  type AuditDetails,
  type Kind,
  type Records,
} from '../../../shared/application/records.js';
import { Permission as P } from '../../../shared/auth/permissions.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import {
  MAX_TRAVEL_MINUTES,
  normalizePrefixes,
  orderedPair,
  type Area,
  type AreaTravel,
} from '../domain/area.js';

export type AreaList = { areas: Area[]; travel: AreaTravel[] };

/** What removing an area would touch, all within one agency. */
export type AreaImpact = {
  name: string;
  /** Addresses that would have no area. */
  addresses: number;
  /** Caregivers who would lose it from their usual areas. */
  caregivers: number;
  driveTimes: number;
  /** Planned visits at those addresses, which would have no drive estimate. */
  upcomingVisits: number;
  /** Worked visits whose travel pay would be lost: the drive starts or ends in the area. */
  unsettledVisits: number;
  /** Sent back to confirm the removal. Stands for the records themselves, not how many there are. */
  token: string;
};

/** Records of other modules that point to an area. */
export interface AreaUses {
  /** Each address in the area with its client. */
  places(tenantId: string, areaId: string): Promise<Array<{ id: string; clientId: string }>>;
  caregivers(tenantId: string, areaId: string): Promise<string[]>;
  /** Visits planned at these addresses, and worked ones whose unsettled pay uses a drive there. */
  visits(
    tenantId: string,
    locationIds: readonly string[],
  ): Promise<{ upcoming: string[]; unsettled: string[] }>;
  lockClient(tenantId: string, clientId: string): Promise<boolean>;
  /** Takes the area off its addresses and caregivers. */
  release(actor: ActorContext, areaId: string): Promise<void>;
}

/** Areas and the drive between them. Managed with the agency's settings. */
export class AreaService {
  constructor(
    private readonly areas: Kind<Area>,
    private readonly travel: Kind<AreaTravel>,
    private readonly records: Records,
    private readonly authorizeSensitive: AuthorizeSensitive,
    private readonly uses: AreaUses,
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
      const values = { name: name.trim(), postalPrefixes: prefixes };
      return this.records.create(this.areas, actor, values, values);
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
      return this.records.change(
        this.areas,
        actor,
        id,
        input.version,
        { name: input.name.trim(), ...(prefixes ? { postalPrefixes: prefixes } : {}) },
        (before, after) => ({
          action: 'updated',
          identifiers: { before: described(before), after: described(after) },
        }),
      );
    });
  }

  /** What removing the area would touch now. */
  async impact(actor: ActorContext, id: string): Promise<AreaImpact> {
    authorize(actor, P.agency.settings.update);
    return this.impactOf(await this.records.require(this.areas, actor.tenantId, id));
  }

  /**
   * Addresses and caregivers in the area simply have no area afterwards. `confirmed` is the token
   * of the impact the person was shown; if that is out of date, nothing is removed.
   */
  remove(actor: ActorContext, id: string, confirmed: string): Promise<void> {
    authorize(actor, P.agency.settings.update);
    const { tenantId } = actor;
    return this.records.run(async () => {
      await this.holdAgency(actor);
      // Clients before the area, as when an address is saved.
      const clients = new Set(
        (await this.uses.places(tenantId, id)).map((place) => place.clientId),
      );
      for (const clientId of [...clients].sort()) {
        await this.uses.lockClient(tenantId, clientId);
      }
      // From here no address or caregiver can be given this area.
      const area = await this.areas.store.lock(tenantId, id);
      if (!area) {
        throw new NotFoundError(this.areas.label, id);
      }
      const places = await this.uses.places(tenantId, id);
      const { token, ...impact } = await this.impactOf(area);
      if (token !== confirmed || places.some((place) => !clients.has(place.clientId))) {
        throw new ConflictError(
          'AREA_IMPACT_CHANGED',
          'What uses this area has changed since you looked. Check the new numbers, then confirm again.',
        );
      }
      const { name: _, ...counts } = impact;
      for (const pair of await this.pairsOf(tenantId, id)) {
        await this.records.remove(this.travel, actor, pair.id, await this.drive(pair, null));
      }
      await this.uses.release(actor, id);
      await this.records.remove(this.areas, actor, id, { ...described(area), affected: counts });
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
          await this.records.remove(
            this.travel,
            actor,
            current.id,
            await this.drive(current, null),
          );
        }
        return null;
      }
      const details = await this.drive(
        { ...pair, tenantId: actor.tenantId, minutes: current?.minutes ?? null },
        input.minutes,
      );
      return current
        ? this.records.change(
            this.travel,
            actor,
            current.id,
            current.version,
            { minutes: input.minutes },
            () => ({ action: 'updated', identifiers: details }),
          )
        : this.records.create(this.travel, actor, { ...pair, minutes: input.minutes }, details);
    });
  }

  private async impactOf(area: Area): Promise<AreaImpact> {
    const places = await this.uses.places(area.tenantId, area.id);
    const addresses = places.map((place) => place.id);
    const caregivers = await this.uses.caregivers(area.tenantId, area.id);
    const pairs = await this.pairsOf(area.tenantId, area.id);
    const visits = await this.uses.visits(area.tenantId, addresses);
    const driveTimes = pairs.map((pair) => pair.id);
    const seen = [addresses, caregivers, driveTimes, visits.upcoming, visits.unsettled];
    return {
      name: area.name,
      addresses: addresses.length,
      caregivers: caregivers.length,
      driveTimes: driveTimes.length,
      upcomingVisits: visits.upcoming.length,
      unsettledVisits: visits.unsettled.length,
      token: createHash('sha256')
        .update(JSON.stringify([area.version, ...seen.map((ids) => [...ids].sort())]))
        .digest('hex'),
    };
  }

  /** For the audit log: which drive, and its minutes before and after. */
  private async drive(
    pair: Pick<AreaTravel, 'tenantId' | 'firstAreaId' | 'secondAreaId'> & {
      minutes: number | null;
    },
    after: number | null,
  ): Promise<AuditDetails> {
    const ids = [pair.firstAreaId, pair.secondAreaId];
    const found = await this.areas.store.list(pair.tenantId, { where: { id: ids } });
    return {
      areaIds: ids,
      areas: ids.map((id) => found.find((area) => area.id === id)?.name ?? null),
      before: pair.minutes,
      after,
    };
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

function described({ name, postalPrefixes }: Area) {
  return { name, postalPrefixes };
}
