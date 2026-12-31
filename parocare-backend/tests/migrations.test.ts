import { copyFile, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import {
  applyMigrations,
  listMigrationFiles,
  migrationsDirectory,
  type MigrationClient,
} from '../src/database/migrate.js';
import { schema } from '../src/database/schema.js';

function createFakeClient(): { client: MigrationClient; queries: string[] } {
  const queries: string[] = [];
  const applied = new Set<string>();
  const client: MigrationClient = {
    async unsafe(query: string, parameters?: readonly unknown[]) {
      queries.push(query);
      if (query.startsWith('select id from schema_migrations')) {
        const id = String(parameters?.[0] ?? '');
        return applied.has(id) ? [{ id }] : [];
      }
      if (query.startsWith('insert into schema_migrations')) {
        applied.add(String(parameters?.[0] ?? ''));
      }
      return [];
    },
    async begin(callback) {
      return callback(client);
    },
  };
  return { client, queries };
}

async function apply(database: PGlite, from: number, to: number): Promise<void> {
  for (const file of (await listMigrationFiles(migrationsDirectory())).slice(from, to)) {
    await database.exec(await readFile(file.path, 'utf8'));
  }
}

const accountReferences = [
  'user_roles',
  'user_permissions',
  'login_codes',
  'one_time_tokens',
  'caregivers',
];

/** Two agencies, each with one user who has a row in every table that references accounts. */
async function seedAccountReferences(database: PGlite): Promise<void> {
  await database.exec(`
    INSERT INTO agencies (id, name, status, created_at, updated_at)
      VALUES (gen_random_uuid(), 'A', 'active', now(), now()), (gen_random_uuid(), 'B', 'active', now(), now());
    INSERT INTO users (id, tenant_id, email, name, status, created_at, updated_at, created_by, updated_by)
      SELECT gen_random_uuid(), id, name || '@agency.test', name, 'invited', now(), now(), id, id FROM agencies;
    INSERT INTO user_roles SELECT tenant_id, id, 'scheduler' FROM users;
    INSERT INTO user_permissions SELECT tenant_id, id, 'identity.accounts.read' FROM users;
    INSERT INTO login_codes (id, tenant_id, user_id, challenge_hash, created_at, expires_at)
      SELECT gen_random_uuid(), tenant_id, id, md5(id::text), now(), now() FROM users;
    INSERT INTO one_time_tokens (id, tenant_id, user_id, purpose, token_hash, created_at, expires_at)
      SELECT gen_random_uuid(), tenant_id, id, 'invite', md5(id::text), now(), now() FROM users;
    INSERT INTO caregivers (id, tenant_id, user_id, name, status, skills, created_at, updated_at, created_by, updated_by)
      SELECT gen_random_uuid(), tenant_id, id, name, 'active', '{}'::text[], now(), now(), id, id FROM users
      UNION ALL
      SELECT gen_random_uuid(), id, NULL, 'Unlinked', 'active', '{}'::text[], now(), now(), id, id FROM agencies;`);
}

const swapTenant = (table: string) =>
  `UPDATE ${table} t SET tenant_id = (SELECT id FROM agencies WHERE id <> t.tenant_id)
   WHERE user_id IS NOT NULL`;

describe('migrations', () => {
  it('applies pending sql files in order and skips them on the next run', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'paro-care-migrations-'));
    await writeFile(path.join(directory, '0002_b.sql'), 'select 2');
    await writeFile(path.join(directory, 'notes.txt'), 'ignore');
    await writeFile(path.join(directory, '0001_a.sql'), 'select 1');
    const { client, queries } = createFakeClient();
    const now = new Date('2026-01-31T14:30:00.000Z');

    await expect(applyMigrations(client, directory, now)).resolves.toEqual([
      '0001_a.sql',
      '0002_b.sql',
    ]);
    await expect(applyMigrations(client, directory, now)).resolves.toEqual([]);
    expect(
      queries.some((query) => query.includes('CREATE TABLE IF NOT EXISTS schema_migrations')),
    ).toBe(true);
    expect(queries).toContain('select 1');
    expect(queries).toContain('select 2');
  });

  it('produces the columns the Drizzle tables expect', async () => {
    const database = new PGlite({ extensions: { btree_gist } });
    await apply(database, 0, Infinity);

    for (const table of Object.values(schema)) {
      const result = await database.query<{ column_name: string }>(
        'select column_name from information_schema.columns where table_name = $1',
        [getTableName(table)],
      );
      expect(result.rows.map((row) => row.column_name).sort()).toEqual(
        Object.values(getTableColumns(table))
          .map((column) => column.name)
          .sort(),
      );
    }
    await database.close();
  });

  it('carries existing users into agencies and statuses', async () => {
    const database = new PGlite({ extensions: { btree_gist } });
    await apply(database, 0, 2);
    await database.exec(`
      INSERT INTO users (id, tenant_id, email, name, password_hash, is_active,
        created_at, updated_at, created_by, updated_by)
      VALUES (gen_random_uuid(), 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'a@x.test', 'A', 'h',
        true, now(), now(), gen_random_uuid(), gen_random_uuid())`);

    await apply(database, 2, Infinity);

    const result = await database.query(
      'select u.status, a.status as agency from users u join agencies a on a.id = u.tenant_id',
    );
    expect(result.rows).toEqual([{ status: 'active', agency: 'active' }]);
    await database.close();
  });

  it('retains existing grants and rejects tenant mismatches on account references', async () => {
    const database = new PGlite({ extensions: { btree_gist } });
    await apply(database, 0, 17);
    await seedAccountReferences(database);
    const snapshot = async () => {
      const tables = [];
      for (const table of ['users', ...accountReferences]) {
        tables.push((await database.query(`SELECT * FROM ${table} t ORDER BY t::text`)).rows);
      }
      return tables;
    };
    const before = await snapshot();
    expect(before.map((rows) => rows.length)).toEqual([2, 2, 2, 2, 2, 4]);
    await apply(database, 17, 18);
    expect(await snapshot()).toEqual(before);
    for (const table of accountReferences) {
      await expect(database.exec(swapTenant(table)), table).rejects.toMatchObject({
        code: '23503',
      });
    }
    expect(await snapshot()).toEqual(before);
    await database.close();
  });

  it.each(accountReferences)(
    'rolls migration 0018 back when %s holds a reference into another agency',
    async (table) => {
      const database = new PGlite({ extensions: { btree_gist } });
      await apply(database, 0, 17);
      await seedAccountReferences(database);
      await database.exec(swapTenant(table));

      const [file] = (await listMigrationFiles(migrationsDirectory())).slice(17, 18);
      const directory = await mkdtemp(path.join(tmpdir(), 'paro-care-migrations-'));
      await copyFile(file!.path, path.join(directory, path.basename(file!.path)));
      const clientFor = (connection: Pick<PGlite, 'query' | 'exec'>): MigrationClient => ({
        unsafe: async (query, parameters) =>
          parameters
            ? (await connection.query<{ id: string }>(query, [...parameters])).rows
            : (await connection.exec(query), []),
        begin: (callback) => database.transaction((tx) => callback(clientFor(tx))),
      });

      await expect(
        applyMigrations(clientFor(database), directory, new Date()),
      ).rejects.toMatchObject({ code: '23503' });
      const left = await database.query(
        `SELECT conname FROM pg_constraint
         WHERE conname LIKE '%_account_fk' OR conname = 'users_tenant_id_id_unique'`,
      );
      expect(left.rows).toEqual([]);
      expect((await database.query('SELECT id FROM schema_migrations')).rows).toEqual([]);
      await database.close();
    },
  );

  it('ends operator sessions that began without a code, and no others', async () => {
    const database = new PGlite({ extensions: { btree_gist } });
    await apply(database, 0, 16);
    await database.exec(`
      INSERT INTO sessions (id, subject_id, audience, family_id, token_hash, created_at, expires_at)
      SELECT gen_random_uuid(), gen_random_uuid(), audience, gen_random_uuid(), audience,
        now(), now() + interval '14 days'
      FROM (VALUES ('agency'), ('platform')) AS kinds (audience)`);

    await apply(database, 16, Infinity);

    const result = await database.query(
      'select audience, revoked_at is not null as ended from sessions order by audience',
    );
    expect(result.rows).toEqual([
      { audience: 'agency', ended: false },
      { audience: 'platform', ended: true },
    ]);
    await database.close();
  });
});
