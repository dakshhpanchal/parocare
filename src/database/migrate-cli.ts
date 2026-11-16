import postgres from 'postgres';

import { loadDatabaseEnv } from '../config/env.js';
import { applyMigrations, migrationsDirectory, type MigrationClient } from './migrate.js';

function asMigrationClient(sql: postgres.Sql): MigrationClient {
  return {
    unsafe: (query, parameters) =>
      sql.unsafe(query, parameters as postgres.ParameterOrJSON<never>[] | undefined),
    begin: (callback) =>
      sql.begin((tx) => callback(asMigrationClient(tx as unknown as postgres.Sql))),
  };
}

const env = loadDatabaseEnv();
const client = postgres(env.DATABASE_URL, { max: 1 });

try {
  const applied = await applyMigrations(
    asMigrationClient(client),
    migrationsDirectory(),
    new Date(),
  );
  const message = applied.length === 0 ? 'No migrations pending' : `Applied ${applied.join(', ')}`;
  process.stdout.write(`${message}\n`);
} finally {
  await client.end({ timeout: 5 });
}
