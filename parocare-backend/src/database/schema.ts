import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import {
  auditLogTable,
  idempotencyKeysTable,
  outboxEventsTable,
  supportSessionsTable,
  demoRequestsTable,
} from './platform.tables.js';
import {
  loginAttemptsTable,
  loginCodesTable,
  oneTimeTokensTable,
  operatorLoginCodesTable,
  operatorsTable,
  sessionsTable,
  userPermissionsTable,
  userRolesTable,
  usersTable,
} from '../modules/identity/infrastructure/tables.js';
import {
  emailDeliveriesTable,
  notificationsTable,
} from '../modules/notifications/infrastructure/tables.js';
import {
  availabilityTable,
  caregiversTable,
  credentialHistoryTable,
  credentialsTable,
  credentialTypesTable,
  engagementsTable,
  timeOffTable,
} from '../modules/caregivers/infrastructure/tables.js';
import {
  clientContactsTable,
  clientHealthHistoryTable,
  clientLocationsTable,
  clientRequirementsTable,
  clientsTable,
  clientStatusHistoryTable,
} from '../modules/clients/infrastructure/tables.js';
import { callOffsTable, offersTable } from '../modules/coverage/infrastructure/tables.js';
import {
  visitChangesTable,
  visitSeriesTable,
  visitsTable,
} from '../modules/scheduling/infrastructure/tables.js';
import {
  clockEventsTable,
  visitNotesTable,
  visitReviewsTable,
} from '../modules/verification/infrastructure/tables.js';
import {
  agreementsTable,
  draftLinesTable,
  draftsTable,
} from '../modules/billing/infrastructure/tables.js';
import {
  incidentEntriesTable,
  incidentsTable,
} from '../modules/incidents/infrastructure/tables.js';
import {
  timesheetLinesTable,
  timesheetPeriodsTable,
} from '../modules/timesheets/infrastructure/tables.js';
import { areaTravelTable, serviceAreasTable } from '../modules/areas/infrastructure/tables.js';
import { skillsTable } from '../modules/skills/infrastructure/tables.js';
import { agenciesTable } from './agencies.table.js';

export const schema = {
  agencies: agenciesTable,
  users: usersTable,
  userRoles: userRolesTable,
  userPermissions: userPermissionsTable,
  oneTimeTokens: oneTimeTokensTable,
  loginCodes: loginCodesTable,
  loginAttempts: loginAttemptsTable,
  operatorLoginCodes: operatorLoginCodesTable,
  sessions: sessionsTable,
  operators: operatorsTable,
  notifications: notificationsTable,
  emailDeliveries: emailDeliveriesTable,
  clients: clientsTable,
  clientContacts: clientContactsTable,
  clientLocations: clientLocationsTable,
  clientRequirements: clientRequirementsTable,
  clientStatusHistory: clientStatusHistoryTable,
  clientHealthHistory: clientHealthHistoryTable,
  caregivers: caregiversTable,
  engagements: engagementsTable,
  credentialTypes: credentialTypesTable,
  credentials: credentialsTable,
  credentialHistory: credentialHistoryTable,
  availability: availabilityTable,
  timeOff: timeOffTable,
  visitSeries: visitSeriesTable,
  visits: visitsTable,
  visitChanges: visitChangesTable,
  callOffs: callOffsTable,
  offers: offersTable,
  clockEvents: clockEventsTable,
  visitNotes: visitNotesTable,
  visitReviews: visitReviewsTable,
  timesheetPeriods: timesheetPeriodsTable,
  timesheetLines: timesheetLinesTable,
  agreements: agreementsTable,
  drafts: draftsTable,
  draftLines: draftLinesTable,
  incidents: incidentsTable,
  incidentEntries: incidentEntriesTable,
  serviceAreas: serviceAreasTable,
  areaTravel: areaTravelTable,
  skills: skillsTable,
  auditLog: auditLogTable,
  outboxEvents: outboxEventsTable,
  idempotencyKeys: idempotencyKeysTable,
  supportSessions: supportSessionsTable,
  demoRequests: demoRequestsTable,
};

export type AppSchema = typeof schema;
export type AppDatabase = PostgresJsDatabase<AppSchema>;
