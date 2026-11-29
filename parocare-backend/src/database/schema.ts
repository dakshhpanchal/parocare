import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import { usersTable } from '../modules/users/infrastructure/user.table.js';

export const schema = {
  users: usersTable,
};

export type AppSchema = typeof schema;
export type AppDatabase = PostgresJsDatabase<AppSchema>;
