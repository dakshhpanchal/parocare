import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getTableColumns, getTableName } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { applyMigrations, type MigrationClient } from '../src/database/migrate.js';
import {
  auditLogTable,
  idempotencyKeysTable,
  outboxEventsTable,
} from '../src/database/platform.tables.js';
import { usersTable } from '../src/modules/users/infrastructure/user.table.js';

const migrationPath = fileURLToPath(
  new URL('../src/database/migrations/0001_users.sql', import.meta.url),
);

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

  it('keeps the platform sql aligned with the drizzle tables', async () => {
    const sqlText = await readFile(
      fileURLToPath(new URL('../src/database/migrations/0002_platform.sql', import.meta.url)),
      'utf8',
    );
    for (const table of [auditLogTable, outboxEventsTable, idempotencyKeysTable]) {
      expect(sqlText).toContain(`CREATE TABLE ${getTableName(table)} (`);
      for (const column of Object.values(getTableColumns(table))) {
        expect(sqlText).toContain(`  ${column.name} `);
      }
    }
  });

  it('keeps the users sql aligned with the drizzle table', async () => {
    const sqlText = await readFile(migrationPath, 'utf8');
    const columnNames = Object.values(getTableColumns(usersTable)).map((column) => column.name);

    for (const name of columnNames) {
      expect(sqlText).toContain(name);
    }
    expect(sqlText).toContain('users_tenant_email_active_uidx');
    expect(sqlText).toContain('WHERE deleted_at IS NULL');
    expect(sqlText).toContain('CONSTRAINT users_version_positive CHECK (version >= 1)');
    expect(sqlText.indexOf('(tenant_id, email)')).toBeGreaterThan(-1);
  });
});
