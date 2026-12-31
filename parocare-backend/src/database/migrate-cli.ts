import postgres from 'postgres';

import { loadDatabaseEnv } from '../config/env.js';
import {
  checkAgencyTimezones,
  migrationsDirectory,
  upgradeDatabase,
  type MigrationClient,
} from './migrate.js';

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
  if (process.argv.includes('--check-timezones')) {
    await checkAgencyTimezones(asMigrationClient(client));
    process.stdout.write('All stored agency timezones are supported.\n');
  } else {
    const { applied, travel } = await upgradeDatabase(
      asMigrationClient(client),
      migrationsDirectory(),
      new Date(),
    );
    const message =
      applied.length === 0 ? 'No migrations pending' : `Applied ${applied.join(', ')}`;
    process.stdout.write(`${message}\n`);
    process.stdout.write(
      `Pay period travel: ${travel.kept} submitted kept, ${travel.matched} approved matched, ` +
        `${travel.flagged} approved flagged now, ${travel.waiting} waiting for review\n`,
    );
  }
} finally {
  await client.end({ timeout: 5 });
}
