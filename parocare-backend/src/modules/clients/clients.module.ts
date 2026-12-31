import { DrizzleRecordStore } from '../../database/drizzle-record-store.js';
import type { DatabaseContext } from '../../database/transaction.js';
import type {
  AgencyToday,
  CaregiverLookup,
  ClientLookup,
  FutureVisits,
  KnownSkills,
  StaffNames,
} from '../../shared/application/ports.js';
import type { Records } from '../../shared/application/records.js';
import { ClientService, type AreaCheck, type AreaForPostal } from './application/client-service.js';
import type {
  Client,
  Contact,
  HealthChange,
  Location,
  Requirements,
  StatusChange,
} from './domain/client.js';
import {
  clientContactsTable,
  clientHealthHistoryTable,
  clientLocationsTable,
  clientRequirementsTable,
  clientsTable,
  clientStatusHistoryTable,
} from './infrastructure/tables.js';

export function createClientsModule(deps: {
  database: DatabaseContext;
  records: Records;
  caregivers: CaregiverLookup;
  visits: FutureVisits;
  today: AgencyToday;
  areas: AreaCheck;
  areaForPostal: AreaForPostal;
  skills: KnownSkills;
  staffNames: StaffNames;
  /** Take it before any client, to add clients one at a time. */
  lockAgency: (tenantId: string) => Promise<void>;
}) {
  const { database } = deps;
  const stores = {
    clients: new DrizzleRecordStore<Client>(database, clientsTable, 'Client'),
    contacts: new DrizzleRecordStore<Contact>(database, clientContactsTable, 'Contact'),
    locations: new DrizzleRecordStore<Location>(database, clientLocationsTable, 'Location'),
    requirements: new DrizzleRecordStore<Requirements>(
      database,
      clientRequirementsTable,
      'Requirements',
    ),
    history: new DrizzleRecordStore<StatusChange>(
      database,
      clientStatusHistoryTable,
      'Status change',
    ),
    health: new DrizzleRecordStore<HealthChange>(
      database,
      clientHealthHistoryTable,
      'Health change',
    ),
  };
  const lookup: ClientLookup = {
    async facts(tenantId, ids) {
      const wanted = [...new Set(ids)];
      const found = await stores.clients.list(tenantId, { where: { id: wanted } });
      const needs = await stores.requirements.list(tenantId, { where: { clientId: wanted } });
      return found.map((client) => {
        const need = needs.find((item) => item.clientId === client.id);
        return {
          id: client.id,
          name: client.name,
          health: {
            allergies: client.allergies,
            medicalNotes: client.medicalNotes,
            carePlan: client.carePlan,
          },
          active: client.status === 'active',
          statusLabel: client.status.replace('_', ' '),
          requiredCredentialTypeIds: need?.requiredCredentialTypeIds ?? [],
          requiredSkills: need?.requiredSkills ?? [],
          excludedCaregiverIds: need?.excludedCaregiverIds ?? [],
          priority: need?.priority ?? 'EP1',
          hasPets: need?.hasPets ?? false,
          smokingHome: need?.smokingHome ?? false,
          genderPreference: need?.genderPreference ?? null,
          genderStrict: need?.genderStrict ?? false,
        };
      });
    },
    async locations(tenantId, ids) {
      const found = await stores.locations.list(tenantId, { where: { id: [...new Set(ids)] } });
      return found.map((place) => ({
        id: place.id,
        clientId: place.clientId,
        label: place.label,
        address: [
          place.addressLine2,
          place.addressLine1,
          place.city,
          `${place.province} ${place.postalCode}`,
        ]
          .filter(Boolean)
          .join(', '),
        city: place.city,
        accessNotes: place.accessNotes,
        areaId: place.areaId,
        latitude: place.latitude ?? null,
        longitude: place.longitude ?? null,
      }));
    },
    async locationAreas(tenantId) {
      const all = await stores.locations.list(tenantId);
      return new Map(all.map((place) => [place.id, place.areaId]));
    },
    lock: async (tenantId, id) => (await stores.clients.lock(tenantId, id)) !== null,
  };
  return {
    lookup,
    clients: new ClientService(
      stores,
      deps.records,
      deps.caregivers,
      deps.visits,
      deps.today,
      deps.areas,
      deps.areaForPostal,
      deps.skills,
      deps.staffNames,
      deps.lockAgency,
    ),
  };
}

export type ClientsModule = ReturnType<typeof createClientsModule>;
