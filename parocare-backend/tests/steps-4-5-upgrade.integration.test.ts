import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import postgres from 'postgres';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  applyMigrations,
  listMigrationFiles,
  migrationsDirectory,
  type MigrationClient,
} from '../src/database/migrate.js';

type Row = Record<string, unknown>;
type Database = {
  client: MigrationClient;
  rows(query: string): Promise<Row[]>;
  close(): Promise<void>;
};

async function pglite(): Promise<Database> {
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
async function server(url: string): Promise<Database> {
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
const engines = [
  { engine: 'PGlite', open: pglite },
  ...(url ? [{ engine: 'PostgreSQL', open: () => server(url) }] : []),
];

const NAME = '0021_client_history_credentials_skills.sql';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B] = [id(1), id(2)];
const STAMPS = 'created_at, updated_at, created_by, updated_by';
const STAMP = `'2026-01-01', '2026-01-01', '${id(9)}', '${id(9)}'`;

const PEOPLE: Array<[number, string, string[]]> = [
  [31, A, ['Personal care', 'Lifting']],
  [32, A, ['personal  care', 'LIFTING ', 'lifting']],
  [33, A, ['Personal care', 'Dementia']],
  [34, A, []],
  [35, B, ['personal CARE']],
];
const NEEDS: Array<[number, string, string[]]> = [
  [21, A, ['PERSONAL CARE', 'Dementia care']],
  [22, A, ['Lifting']],
  [23, B, ['personal CARE']],
];
const array = (items: string[]) => `ARRAY[${items.map((item) => `'${item}'`).join(', ')}]::text[]`;

/** Records as committed Step 3 leaves them, including ones the new rules would ask to complete. */
const populate = () =>
  [
    ...[A, B].map(
      (agency) => `INSERT INTO agencies (id, name, status, created_at, updated_at)
        VALUES ('${agency}', 'Agency', 'active', now(), now())`,
    ),
    ...PEOPLE.map(
      ([
        n,
        agency,
        skills,
      ]) => `INSERT INTO caregivers (id, tenant_id, name, status, skills, ${STAMPS})
        VALUES ('${id(n)}', '${agency}', 'Person ${n}', 'active', ${array(skills)}, ${STAMP})`,
    ),
    ...NEEDS.flatMap(([n, agency, skills]) => [
      `INSERT INTO clients (id, tenant_id, name, status, allergies, ${STAMPS})
        VALUES ('${id(n)}', '${agency}', 'Client ${n}', '${n === 22 ? 'hospitalized' : 'active'}',
          'Penicillin', ${STAMP})`,
      `INSERT INTO client_status_history (id, tenant_id, client_id, to_status, reason, ${STAMPS})
        VALUES ('${id(n + 20)}', '${agency}', '${id(n)}', 'active', 'Record created', ${STAMP})`,
      `INSERT INTO client_requirements (id, tenant_id, client_id, required_credential_type_ids,
          required_skills, excluded_caregiver_ids, ${STAMPS})
        VALUES ('${id(n + 30)}', '${agency}', '${id(n)}', '{}', ${array(skills)}, '{}', ${STAMP})`,
    ]),
    `INSERT INTO credential_types (id, tenant_id, name, mandatory, ${STAMPS})
      VALUES ('${id(61)}', '${A}', 'First Aid', true, ${STAMP})`,
    `INSERT INTO caregiver_credentials (id, tenant_id, caregiver_id, credential_type_id, issued_on,
        expires_on, ${STAMPS})
      VALUES ('${id(62)}', '${A}', '${id(31)}', '${id(61)}', '2025-01-01', '2027-01-01', ${STAMP})`,
  ].join(';\n');

/** The rule in shared/eligibility/policy.ts: compared without regard to capitals. */
const meets = (held: string[], needed: string[]) =>
  needed.every((skill) => held.some((item) => item.toLowerCase() === skill.toLowerCase()));

describe.each(engines)('upgrading from step 3 on $engine', ({ open }) => {
  let database: Database;
  let before: string;

  beforeEach(async () => {
    database = await open();
    before = await mkdtemp(path.join(tmpdir(), 'paro-care-before-'));
    for (const file of await listMigrationFiles(migrationsDirectory())) {
      if (file.name < NAME) {
        await copyFile(file.path, path.join(before, file.name));
      }
    }
  });
  afterEach(async () => {
    await database.close();
    await rm(before, { recursive: true, force: true });
  });
  const upgrade = () => applyMigrations(database.client, migrationsDirectory(), new Date());
  const skillLists = async (table: string, column: string) =>
    new Map(
      (await database.rows(`SELECT id, tenant_id, ${column} AS skills FROM ${table}`)).map(
        (row) => [String(row.id), row as { tenant_id: string; skills: string[] }],
      ),
    );

  it('sets up an empty database, once', async () => {
    expect(await upgrade()).toContain(NAME);
    expect(await upgrade()).toEqual([]);
    expect(await database.rows('SELECT id FROM skills')).toEqual([]);
  });

  it('keeps every record and every match', async () => {
    await applyMigrations(database.client, before, new Date());
    await database.client.unsafe(populate());
    const kept = () =>
      Promise.all(
        [
          'SELECT id, name, status, allergies, version, updated_at, updated_by FROM clients ORDER BY id',
          'SELECT id, name, status, version, updated_at, updated_by FROM caregivers ORDER BY id',
          'SELECT id, to_status, reason, created_by FROM client_status_history ORDER BY id',
          'SELECT id, version FROM client_requirements ORDER BY id',
          'SELECT id, issued_on::text, expires_on::text, version FROM caregiver_credentials',
        ].map((query) => database.rows(query)),
      );
    const records = await kept();
    const held = await skillLists('caregivers', 'skills');
    const needed = await skillLists('client_requirements', 'required_skills');

    expect(await upgrade()).toEqual([NAME]);

    expect(await kept()).toEqual(records);
    const heldNow = await skillLists('caregivers', 'skills');
    const neededNow = await skillLists('client_requirements', 'required_skills');
    let compared = 0;
    for (const [person, was] of held) {
      for (const [need, wanted] of needed) {
        if (was.tenant_id !== wanted.tenant_id) continue;
        const match = meets(was.skills, wanted.skills);
        const matchNow = meets(heldNow.get(person)!.skills, neededNow.get(need)!.skills);
        // Two spaces used to stop a match; nothing else may differ.
        const spacing = was.skills.some((skill) => / {2}| $/.test(skill));
        expect(matchNow, `${person} ${need}`).toBe(match || (spacing && matchNow));
        compared += 1;
      }
    }
    expect(compared).toBe(9);
    expect(
      await database.rows('SELECT verified_by, verified_at FROM caregiver_credentials'),
    ).toEqual([{ verified_by: null, verified_at: null }]);
  });

  it('lists each skill once per agency, as it is written most', async () => {
    await applyMigrations(database.client, before, new Date());
    await database.client.unsafe(populate());
    await upgrade();
    const names = (agency: string) =>
      database
        .rows(`SELECT name FROM skills WHERE tenant_id = '${agency}' ORDER BY name COLLATE "C"`)
        .then((rows) => rows.map((row) => row.name));
    // “Dementia” and “Dementia care” may differ, so a person decides.
    expect(await names(A)).toEqual(['Dementia', 'Dementia care', 'Lifting', 'Personal care']);
    expect(await names(B)).toEqual(['personal CARE']);
    const held = await skillLists('caregivers', 'skills');
    expect(held.get(id(32))?.skills).toEqual(['Personal care', 'Lifting']);
    expect(held.get(id(34))?.skills).toEqual([]);
    const needed = await skillLists('client_requirements', 'required_skills');
    expect(needed.get(id(51))?.skills).toEqual(['Personal care', 'Dementia care']);
  });

  it('stays usable by the version before it', async () => {
    await applyMigrations(database.client, before, new Date());
    await database.client.unsafe(populate());
    await upgrade();
    // The columns that version writes.
    await database.client.unsafe(populate().replaceAll('00000000-0000-4000', '11111111-1111-4000'));
    expect(await database.rows('SELECT count(*)::int AS total FROM caregivers')).toEqual([
      { total: PEOPLE.length * 2 },
    ]);
  });

  it('only lets history be added to, within one agency', async () => {
    await applyMigrations(database.client, before, new Date());
    await database.client.unsafe(populate());
    await upgrade();
    const add = (n: number, agency: string) =>
      database.client.unsafe(`INSERT INTO client_health_history (id, tenant_id, client_id, field,
          before, after, ${STAMPS})
        VALUES ('${id(n)}', '${agency}', '${id(21)}', 'allergies', 'Penicillin', NULL, ${STAMP})`);
    await add(71, A);
    await expect(add(72, B)).rejects.toMatchObject({ code: '23503' });
    await database.client.unsafe(`INSERT INTO caregiver_credential_history (id, tenant_id,
        caregiver_id, credential_id, event, after, ${STAMPS})
      VALUES ('${id(73)}', '${A}', '${id(31)}', '${id(62)}', 'added', '{}', ${STAMP})`);
    for (const table of [
      'client_status_history',
      'client_health_history',
      'caregiver_credential_history',
    ]) {
      for (const change of [
        `UPDATE ${table} SET created_by = '${id(8)}'`,
        `DELETE FROM ${table}`,
        `TRUNCATE ${table}`,
      ]) {
        await expect(database.client.unsafe(change), change).rejects.toThrow(/append-only/);
      }
    }
  });
});
