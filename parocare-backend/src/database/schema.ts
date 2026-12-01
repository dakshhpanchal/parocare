import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import { auditLogTable, idempotencyKeysTable, outboxEventsTable } from './platform.tables.js';
import {
  oneTimeTokensTable,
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
import { agenciesTable } from './agencies.table.js';

export const schema = {
  agencies: agenciesTable,
  users: usersTable,
  userRoles: userRolesTable,
  userPermissions: userPermissionsTable,
  oneTimeTokens: oneTimeTokensTable,
  sessions: sessionsTable,
  operators: operatorsTable,
  notifications: notificationsTable,
  emailDeliveries: emailDeliveriesTable,
  auditLog: auditLogTable,
  outboxEvents: outboxEventsTable,
  idempotencyKeys: idempotencyKeysTable,
};

export type AppSchema = typeof schema;
export type AppDatabase = PostgresJsDatabase<AppSchema>;
