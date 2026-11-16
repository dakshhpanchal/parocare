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
