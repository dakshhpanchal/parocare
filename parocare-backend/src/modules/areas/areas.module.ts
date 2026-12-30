import { DrizzleRecordStore } from '../../database/drizzle-record-store.js';
import type { DatabaseContext } from '../../database/transaction.js';
import type { AuthorizeSensitive } from '../../shared/application/ports.js';
import type { Records } from '../../shared/application/records.js';
import { AreaService, type AreaUses } from './application/area-service.js';
import { prefixOf, type Area, type AreaTravel } from './domain/area.js';
import { areaTravelTable, serviceAreasTable } from './infrastructure/tables.js';

export function createAreasModule(deps: {
  database: DatabaseContext;
  records: Records;
  authorizeSensitive: AuthorizeSensitive;
  uses: AreaUses;
}) {
  const areas = {
    store: new DrizzleRecordStore<Area>(deps.database, serviceAreasTable, 'Area'),
    label: 'Area',
    audit: 'agency.area',
  };
  const travel = {
    store: new DrizzleRecordStore<AreaTravel>(deps.database, areaTravelTable, 'Area travel'),
    label: 'Area travel',
    audit: 'agency.areaTravel',
  };
  return {
    areas: new AreaService(areas, travel, deps.records, deps.authorizeSensitive, deps.uses),
    lookup: {
      areas: (tenantId: string) => areas.store.list(tenantId),
      pairs: (tenantId: string) => travel.store.list(tenantId),
      /** The live area whose postal prefixes include this postal code's, if any. */
      async areaForPostal(
        tenantId: string,
        postalCode: string,
      ): Promise<{ id: string; name: string } | null> {
        const prefix = prefixOf(postalCode);
        if (!prefix) {
          return null;
        }
        const all = await areas.store.list(tenantId);
        return all.find((area) => area.postalPrefixes.includes(prefix)) ?? null;
      },
      /**
       * The ids among those given that name live areas of this agency. Held until the unit of
       * work ends, so an area cannot be removed while something is being placed in it.
       */
      async hold(tenantId: string, ids: readonly string[]): Promise<string[]> {
        return (await areas.store.hold(tenantId, ids)).map((area) => area.id);
      },
    },
  };
}

export type AreasModule = ReturnType<typeof createAreasModule>;
