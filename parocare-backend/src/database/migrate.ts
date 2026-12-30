import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATION_NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

export type MigrationClient = {
  unsafe(query: string, parameters?: readonly unknown[]): Promise<ReadonlyArray<{ id: string }>>;
  begin<T>(callback: (tx: MigrationClient) => Promise<T>): Promise<T>;
};

export type MigrationFile = {
  name: string;
  path: string;
};

export function migrationsDirectory(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
}

export async function listMigrationFiles(directory: string): Promise<MigrationFile[]> {
  const entries = await readdir(directory);
  return entries
    .filter((name) => MIGRATION_NAME.test(name))
    .sort((left, right) => left.localeCompare(right))
    .map((name) => ({
      name,
      path: path.join(directory, name),
    }));
}

export type TravelSettlement = { kept: number; matched: number; flagged: number; waiting: number };

/**
 * What has to happen before every start of the API: pending migrations, then a comparison of the
 * travel in pay periods an older version left behind with what was paid (see migration 0020). An
 * older version may have run since the last time, so the comparison is not a migration. It is one
 * transaction: when it fails, nothing is settled and the API must not start.
 */
export async function upgradeDatabase(
  client: MigrationClient,
  directory: string,
  now: Date,
): Promise<{ applied: readonly string[]; travel: TravelSettlement }> {
  const applied = await applyMigrations(client, directory, now);
  const [travel] = await client.begin((tx) => tx.unsafe('select * from settle_timesheet_travel()'));
  return { applied, travel: travel as unknown as TravelSettlement };
}

export async function applyMigrations(
  client: MigrationClient,
  directory: string,
  now: Date,
): Promise<readonly string[]> {
  await client.unsafe(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id text PRIMARY KEY,
    applied_at timestamptz NOT NULL
  )`);
  const applied: string[] = [];
  for (const file of await listMigrationFiles(directory)) {
    const existing = await client.unsafe('select id from schema_migrations where id = $1', [
      file.name,
    ]);
    if (existing.length > 0) {
      continue;
    }
    const body = await readFile(file.path, 'utf8');
    await client.begin(async (tx) => {
      await tx.unsafe(body);
      await tx.unsafe('insert into schema_migrations (id, applied_at) values ($1, $2)', [
        file.name,
        now,
      ]);
    });
    applied.push(file.name);
  }
  return applied;
}
