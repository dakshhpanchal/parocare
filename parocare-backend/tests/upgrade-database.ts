import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import postgres from 'postgres';

import type { MigrationClient } from '../src/database/migrate.js';

/** Bare databases, for tests that apply the migrations themselves. */

type Row = Record<string, unknown>;
export type UpgradeDatabase = {
  client: MigrationClient;
  rows(query: string): Promise<Row[]>;
  close(): Promise<void>;
};

async function pglite(): Promise<UpgradeDatabase> {
  const database = new PGlite({ extensions: { btree_gist } });
  const clientFor = (connection: Pick<PGlite, 'query' | 'exec'>): MigrationClient => ({
    unsafe: async (query, parameters) =>
      parameters
        ? (await connection.query<{ id: string }>(query, [...parameters])).rows
        : (((await connection.exec(query)).at(-1)?.rows ?? []) as Array<{ id: string }>),
    begin: (callback) => database.transaction((tx) => callback(clientFor(tx))),
  });
  return {
    client: clientFor(database),
    rows: async (query) => (await database.query<Row>(query)).rows,
    close: () => database.close(),
  };
}

/** The client `migrate-cli.ts` uses, in a throwaway schema. */
async function server(url: string): Promise<UpgradeDatabase> {
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const sql = postgres(url, {
    max: 1,
    onnotice: () => undefined,
    connection: { search_path: `${name}, public` },
  });
  await sql.begin(async (tx) => {
    // Test files start together, and creating an extension is not safe to race.
    await tx`select pg_advisory_xact_lock(4242)`;
    await tx.unsafe('CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA public');
  });
  await sql.unsafe(`CREATE SCHEMA ${name}`);
  const clientFor = (connection: postgres.Sql): MigrationClient => ({
    unsafe: (query, parameters) =>
      connection.unsafe(query, parameters as postgres.ParameterOrJSON<never>[] | undefined),
    begin: (callback) =>
      sql.begin((tx) => callback(clientFor(tx as unknown as postgres.Sql))) as never,
  });
  return {
    client: clientFor(sql),
    rows: async (query) => [...(await sql.unsafe(query))] as Row[],
    close: async () => {
      await sql.unsafe(`DROP SCHEMA ${name} CASCADE`);
      await sql.end({ timeout: 5 });
    },
  };
}

const url = process.env.TEST_DATABASE_URL;
export const upgradeEngines = [
  { engine: 'PGlite', open: pglite },
  ...(url ? [{ engine: 'PostgreSQL', open: () => server(url) }] : []),
];
