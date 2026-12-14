import { authorize, type Kind, type Records } from '../../../shared/application/records.js';
import { Permission as P } from '../../../shared/auth/permissions.js';
import { ValidationError } from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import { MAX_TRAVEL_MINUTES, orderedPair, type Area, type AreaTravel } from '../domain/area.js';

export type AreaList = { areas: Area[]; travel: AreaTravel[] };

/** Areas and the drive between them. Managed with the agency's settings. */
export class AreaService {
  constructor(
    private readonly areas: Kind<Area>,
    private readonly travel: Kind<AreaTravel>,
    private readonly records: Records,
    private readonly lockAgency: (tenantId: string) => Promise<void>,
  ) {}

  async list(actor: ActorContext): Promise<AreaList> {
    authorize(actor, P.agency.settings.read);
    return {
      areas: await this.areas.store.list(actor.tenantId, { orderBy: 'name' }),
      travel: await this.travel.store.list(actor.tenantId),
    };
  }

  add(actor: ActorContext, name: string): Promise<Area> {
    authorize(actor, P.agency.settings.update);
    return this.records.run(async () => {
      await this.assertNameFree(actor.tenantId, name, null);
      return this.records.create(this.areas, actor, { name: name.trim() });
    });
  }

  rename(actor: ActorContext, id: string, input: { name: string; version: number }) {
    authorize(actor, P.agency.settings.update);
    return this.records.run(async () => {
      await this.records.require(this.areas, actor.tenantId, id);
      await this.assertNameFree(actor.tenantId, input.name, id);
      return this.records.change(this.areas, actor, id, input.version, {
        name: input.name.trim(),
      });
    });
  }

  /** Places and caregivers in the area simply have no area afterwards. */
  remove(actor: ActorContext, id: string): Promise<void> {
    authorize(actor, P.agency.settings.update);
    return this.records.run(async () => {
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
      await this.lockAgency(actor.tenantId);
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

  /** Holds the agency, so two people can't create the same name at once. */
  private async assertNameFree(tenantId: string, name: string, exceptId: string | null) {
    await this.lockAgency(tenantId);
    const wanted = name.trim().toLowerCase();
    if (!wanted) {
      throw new ValidationError('Give the area a name.');
    }
    const taken = (await this.areas.store.list(tenantId)).some(
      (area) => area.id !== exceptId && area.name.toLowerCase() === wanted,
    );
    if (taken) {
      throw new ValidationError('There’s already an area with that name.');
    }
  }
}
