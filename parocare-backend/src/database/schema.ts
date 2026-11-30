import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import { auditLogTable, idempotencyKeysTable, outboxEventsTable } from './platform.tables.js';
import { usersTable } from '../modules/users/infrastructure/user.table.js';

export const schema = {
  users: usersTable,
  auditLog: auditLogTable,
  outboxEvents: outboxEventsTable,
  idempotencyKeys: idempotencyKeysTable,
};

export type AppSchema = typeof schema;
export type AppDatabase = PostgresJsDatabase<AppSchema>;
