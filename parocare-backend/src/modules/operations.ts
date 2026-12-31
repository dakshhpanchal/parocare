import type { DatabaseContext } from '../database/transaction.js';
import type {
  AuthorizeSensitive,
  FutureVisits,
  StaffNames,
  TravelLookup,
} from '../shared/application/ports.js';
import { travelFrom } from '../shared/eligibility/travel.js';
import { createAreasModule } from './areas/areas.module.js';
import { Records } from '../shared/application/records.js';
import type { AuditLog } from '../shared/audit/audit-log.js';
import type { Clock } from '../shared/clock/clock.js';
import type { IdGenerator } from '../shared/ids/id-generator.js';
import type { Notifier } from '../shared/notifications/ports.js';
import type { Outbox } from '../shared/outbox/outbox.js';
import type { OutboxHandlers } from '../shared/outbox/outbox-worker.js';
import type { AgencyModule } from './agency/agency.module.js';
import { createCaregiversModule } from './caregivers/caregivers.module.js';
import { createClientsModule } from './clients/clients.module.js';
import { createCoverageModule, type CoverageModule } from './coverage/coverage.module.js';
import type { IdentityModule } from './identity/identity.module.js';
import { createSchedulingModule, type SchedulingModule } from './scheduling/scheduling.module.js';
import { lockAgency } from '../database/lock-agency.js';
import { createBillingModule } from './billing/billing.module.js';
import { createIncidentsModule } from './incidents/incidents.module.js';
import { createTimesheetsModule } from './timesheets/timesheets.module.js';
import { createVerificationModule } from './verification/verification.module.js';
import { createSkillsModule } from './skills/skills.module.js';
import { createReportingModule } from './reporting/reporting.module.js';
import { createPortabilityModule } from './portability/portability.module.js';

/** Builds the modules that work on visits. They refer to each other, so some links are late. */
export function createOperations(deps: {
  database: DatabaseContext;
  clock: Clock;
  ids: IdGenerator;
  audit: AuditLog;
  outbox: Outbox;
  notifier: Notifier;
  agency: AgencyModule;
  identity: () => IdentityModule;
}) {
  const { database, outbox, notifier, agency } = deps;
  const records = new Records(deps.clock, deps.ids, deps.audit, database);
  const staff = () => deps.identity().directory;
  const authorizeSensitive: AuthorizeSensitive = (actor, permission) =>
    deps.identity().accounts.authorizeSensitive(actor, permission);
  const areas = createAreasModule({
    database,
    records,
    authorizeSensitive,
    uses: {
      places: (...args) => clients.clients.placesIn(...args),
      caregivers: (...args) => caregivers.caregivers.idsIn(...args),
      visits: async (tenantId, locationIds) => {
        const today = await agency.today(tenantId);
        const found = await scheduling.scheduling.atLocations(tenantId, locationIds);
        const past = found.filter((visit) => visit.status !== 'cancelled' && visit.date <= today);
        return {
          upcoming: found
            .filter((visit) => visit.status === 'scheduled' && visit.date >= today)
            .map((visit) => visit.id),
          unsettled: await timesheets.timesheets.openDrives(
            tenantId,
            new Set(locationIds),
            past.map((visit) => visit.date),
          ),
        };
      },
      lockClient: (...args) => clients.lookup.lock(...args),
      release: async (actor, areaId) => {
        await clients.clients.leaveArea(actor, areaId);
        await caregivers.caregivers.leaveArea(actor, areaId);
      },
    },
  });
  const staffNames: StaffNames = async (tenantId, ids) => {
    const wanted = [...new Set(ids.filter((id) => id !== null))];
    const found = wanted.length > 0 ? await staff().contacts(tenantId, wanted) : [];
    return new Map(found.map((person) => [person.id, person.name]));
  };
  const skills = createSkillsModule({
    database,
    records,
    authorizeSensitive,
    lockAgency: lockAgency(database),
    uses: {
      caregivers: (tenantId) => caregivers.caregivers.heldSkills(tenantId),
      clients: (tenantId) => clients.clients.neededSkills(tenantId),
      lockClient: (...args) => clients.lookup.lock(...args),
      replace: async (actor, from, to) => {
        await clients.clients.replaceSkill(actor, from, to);
        await caregivers.caregivers.replaceSkill(actor, from, to);
      },
    },
  });
  const visits: FutureVisits = {
    forClient: (...args) => scheduling.scheduling.forClient(...args),
    forCaregiver: (...args) => scheduling.scheduling.forCaregiver(...args),
  };
  const caregivers = createCaregiversModule({
    database,
    records,
    visits,
    today: agency.today,
    accountDetached: (actor, id, userId) => coverage.coverage.accountDetached(actor, id, userId),
    authorizeLink: (actor, userId) =>
      deps.identity().accounts.authorizeCaregiverLink(actor, userId),
    notifier,
    areas: areas.lookup.hold,
    liveAreas: areas.lookup.areas,
    authorizeSensitive,
    skills: (...args) => skills.skills.known(...args),
    staffNames,
    invite: async (actor, person) => {
      const account = await deps
        .identity()
        .accounts.invite(actor, { ...person, roles: ['caregiver'], extraPermissions: [] });
      return account.id;
    },
  });
  const clients = createClientsModule({
    database,
    records,
    caregivers: caregivers.lookup,
    visits,
    today: agency.today,
    areas: areas.lookup.hold,
    areaForPostal: areas.lookup.areaForPostal,
    skills: (...args) => skills.skills.known(...args),
    staffNames,
    lockAgency: lockAgency(database),
  });
  const travel: TravelLookup = async (tenantId) =>
    travelFrom({
      normalMinutes: await agency.normalTravelMinutes(tenantId),
      areas: await areas.lookup.areas(tenantId),
      pairs: await areas.lookup.pairs(tenantId),
      locationAreas: await clients.lookup.locationAreas(tenantId),
    });
  const lookups = {
    clients: clients.lookup,
    caregivers: caregivers.lookup,
    clock: agency.clock,
    travel,
  };
  const scheduling: SchedulingModule = createSchedulingModule({
    database,
    records,
    authorizeSensitive,
    ...lookups,
    notifier,
    outbox,
    listener: () => (actor, change) => coverage.coverage.visitChanged(actor, change),
    coverOwnerFor: (actor, visit) => coverage.coverage.ownerFor(actor, visit),
    callOffs:
      () =>
      (...args) =>
        coverage.coverage.standing(...args),
    staffNames,
    reachable: async (tenantId, userIds) => {
      const found = userIds.length > 0 ? await staff().contacts(tenantId, userIds) : [];
      return new Set(found.filter((person) => person.isActive).map((person) => person.id));
    },
  });
  const coverage: CoverageModule = createCoverageModule({
    database,
    records,
    ...lookups,
    scheduling: scheduling.scheduling,
    notifier,
    staff,
    outbox,
    defaultDeadline: agency.offerDeadlineMinutes,
  });
  const verification = createVerificationModule({
    staff,
    database,
    records,
    ...lookups,
    scheduling: scheduling.scheduling,
    tolerance: agency.visitTolerance,
    locationCheck: agency.locationCheck,
    settled: () => (tenantId, date) => timesheets.timesheets.isSettled(tenantId, date),
    notifier,
  });
  const timesheets = createTimesheetsModule({
    database,
    records,
    authorizeSensitive,
    reviews: verification.reviews,
    rates: caregivers.payRates,
    settings: agency.periodSettings,
    clock: agency.clock,
    travel,
  });
  const billing = createBillingModule({
    database,
    records,
    reviews: verification.reviews,
    clients: clients.lookup,
    lockAgency: lockAgency(database),
    clock: agency.clock,
    travel,
    submittedTravel: (...args) => timesheets.timesheets.submittedTravel(...args),
    authorizeSensitive,
  });
  const incidents = createIncidentsModule({
    database,
    records,
    ...lookups,
    scheduling: scheduling.scheduling,
    staff,
    notifier,
    lockAgency: lockAgency(database),
  });
  const reporting = createReportingModule({
    database,
    clock: agency.clock,
    reviews: verification.reviews,
  });
  const portability = createPortabilityModule({
    records,
    clients,
    caregivers,
    scheduling,
    skills,
    lockAgency: lockAgency(database),
  });
  const outboxHandlers: OutboxHandlers = new Map([
    ...scheduling.outboxHandlers,
    ...coverage.outboxHandlers,
  ]);
  return {
    areas,
    skills,
    travel,
    clients,
    caregivers,
    scheduling,
    coverage,
    verification,
    timesheets,
    billing,
    incidents,
    reporting,
    portability,
    outboxHandlers,
  };
}

export type Operations = ReturnType<typeof createOperations>;
