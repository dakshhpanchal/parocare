import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

import type { DatabaseEnv } from '../config/env.js';
import { schema, type AppDatabase } from './schema.js';

export type DatabaseClient = {
  db: AppDatabase;
  ping(): Promise<void>;
  close(): Promise<void>;
};

export function createDatabase(env: DatabaseEnv): DatabaseClient {
  const queryClient = postgres(env.DATABASE_URL, {
    max: env.DB_POOL_MAX,
    idle_timeout: env.DB_IDLE_TIMEOUT_SECONDS,
    connect_timeout: env.DB_CONNECT_TIMEOUT_SECONDS,
  });
  const db = drizzle(queryClient, { schema });

  return {
    db,
    async ping(): Promise<void> {
      await db.execute(sql`select 1`);
    },
    async close(): Promise<void> {
      await queryClient.end({ timeout: 5 });
    },
  };
}
