import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js';
import type { FastifyInstance } from 'fastify';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { DrizzleAuditLog } from '../src/database/drizzle-audit-log.js';
import { DrizzleIdempotencyStore } from '../src/database/drizzle-idempotency-store.js';
import { DrizzleOutbox } from '../src/database/drizzle-outbox.js';
import { listMigrationFiles, migrationsDirectory } from '../src/database/migrate.js';
import { schema, type AppDatabase } from '../src/database/schema.js';
import { DatabaseContext } from '../src/database/transaction.js';
import { createUserModule } from '../src/modules/users/user.module.js';
import { JwtTokenVerifier, secretKey, signAccessToken } from '../src/shared/auth/jwt-token.js';
import { createIdempotent } from '../src/shared/http/idempotent.js';
import { IdempotencyService } from '../src/shared/idempotency/idempotency.js';
import { SystemIdGenerator } from '../src/shared/ids/id-generator.js';
import { OutboxWorker, type OutboxHandler } from '../src/shared/outbox/outbox-worker.js';
import { actor, FakeClock, FakeHasher, NoopLogger } from './fakes.js';

type Harness = {
  db: AppDatabase;
  exec(script: string): Promise<void>;
  close(): Promise<void>;
};

async function pgliteHarness(): Promise<Harness> {
  const client = new PGlite();
  return {
    db: drizzlePglite(client, { schema }) as unknown as AppDatabase,
    exec: async (script) => void (await client.exec(script)),
    close: () => client.close(),
  };
}

/** A throwaway schema on a real server, which also exercises concurrent transactions. */
async function postgresHarness(url: string): Promise<Harness> {
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const client = postgres(url, {
    max: 5,
    connection: { search_path: name },
    onnotice: () => undefined,
  });
  await client.unsafe(`CREATE SCHEMA ${name}`);
  return {
    db: drizzlePostgres(client, { schema }),
    exec: async (script) => void (await client.unsafe(script)),
    close: async () => {
      await client.unsafe(`DROP SCHEMA ${name} CASCADE`);
      await client.end({ timeout: 5 });
    },
  };
}

const serverUrl = process.env.TEST_DATABASE_URL;
const engines = [
  { engine: 'PGlite', create: pgliteHarness, concurrent: false },
  ...(serverUrl
    ? [{ engine: 'PostgreSQL', create: () => postgresHarness(serverUrl), concurrent: true }]
    : []),
];

const secret = 'test-secret-test-secret-test-secret';
const start = new Date('2026-01-31T14:30:00.000Z');

describe.each(engines)('platform on $engine', ({ create, concurrent }) => {
  let harness: Harness;
  let context: DatabaseContext;
  let outbox: DrizzleOutbox;
  let app: FastifyInstance;
  let token: string;

  const ids = new SystemIdGenerator();
  const current = actor();

  const count = async (table: string): Promise<number> => {
    const result: unknown = await context
      .current()
      .execute(sql.raw(`select count(*)::int as total from ${table}`));
    const rows = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as Array<{
      total: number;
    }>;
    return rows[0]?.total ?? 0;
  };

  const event = () => ({
    tenantId: current.tenantId,
    type: 'test.thing.happened',
    payload: { thingId: '1' },
    occurredAt: start,
  });

  const worker = (handler: OutboxHandler, clock = new FakeClock(start)) =>
    new OutboxWorker(
      outbox,
      new Map([['test.thing.happened', [handler]]]),
      context,
      clock,
      new NoopLogger(),
      { maxAttempts: 2, baseDelayMs: 1_000, batchSize: 10 },
    );

  const createUser = (headers: Record<string, string>, name = 'Ada', email = 'ada@example.com') =>
    app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { authorization: `Bearer ${token}`, ...headers },
      payload: { email, name, password: 'correct-horse' },
    });

  beforeAll(async () => {
    harness = await create();
    for (const file of await listMigrationFiles(migrationsDirectory())) {
      await harness.exec(readFileSync(file.path, 'utf8'));
    }
    context = new DatabaseContext(harness.db);
    outbox = new DrizzleOutbox(context, ids);
    const clock = new FakeClock(start);
    const idempotency = new IdempotencyService(
      new DrizzleIdempotencyStore(context),
      context,
      clock,
    );
    const tokens = new JwtTokenVerifier(secretKey(secret));
    app = await buildApp({
      nodeEnv: 'test',
      logLevel: 'info',
      corsOrigins: [],
      rateLimitMax: 1000,
      trustProxy: false,
      users: createUserModule({
        database: context,
        passwords: new FakeHasher(),
        clock,
        ids,
        logger: new NoopLogger(),
        audit: new DrizzleAuditLog(context, ids),
        outbox,
      }),
      idempotent: createIdempotent(idempotency, secret),
      verifyToken: (value) => tokens.verify(value),
      checkDatabase: async () => true,
    });
    token = await signAccessToken(secretKey(secret), current, '1h');
  });

  beforeEach(async () => {
    await harness.exec('TRUNCATE users, outbox_events, idempotency_keys');
  });

  afterAll(async () => {
    await app.close();
    await harness.close();
  });

  it('commits a change with its audit entry and event, or none of them', async () => {
    const audited = await count('audit_log');
    await expect(
      context.run(async () => {
        await outbox.publish(event());
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(await count('outbox_events')).toBe(0);

    expect((await createUser({})).statusCode).toBe(201);
    expect(await count('audit_log')).toBe(audited + 1);
    expect(await count('outbox_events')).toBe(1);

    expect((await createUser({})).statusCode).toBe(409);
    expect(await count('audit_log')).toBe(audited + 1);
    expect(await count('outbox_events')).toBe(1);
  });

  it('refuses to change the audit log', async () => {
    await createUser({});
    for (const statement of [
      "UPDATE audit_log SET action = 'x'",
      'DELETE FROM audit_log',
      'TRUNCATE audit_log',
    ]) {
      await expect(harness.exec(statement)).rejects.toThrow(/append-only/);
    }
  });

  it('processes an event once', async () => {
    const seen: string[] = [];
    const subject = worker(async (item) => void seen.push(item.type));
    await outbox.publish(event());

    expect(await subject.drain()).toBe(1);
    expect(await subject.drain()).toBe(0);
    expect(seen).toEqual(['test.thing.happened']);
  });

  it('undoes a failed handler, retries after a delay, then gives up', async () => {
    const clock = new FakeClock(start);
    let calls = 0;
    const subject = worker(async () => {
      calls += 1;
      await outbox.publish({ ...event(), type: 'test.side.effect' });
      // A database error, which must not poison the surrounding transaction.
      await context.current().execute(sql`select * from missing_table`);
    }, clock);
    await outbox.publish(event());

    expect(await subject.processNext()).toBe(true);
    expect(await count('outbox_events')).toBe(1);
    expect(await subject.processNext()).toBe(false);

    clock.advance(1_000);
    expect(await subject.processNext()).toBe(true);
    clock.advance(60_000);
    expect(await subject.processNext()).toBe(false);
    expect(calls).toBe(2);
    expect(await count('outbox_events WHERE failed_at IS NOT NULL AND attempts = 2')).toBe(1);
  });

  it.runIf(concurrent)('does not hand one event to two workers', async () => {
    let calls = 0;
    const subject = worker(async () => {
      calls += 1;
      await context.current().execute(sql`select pg_sleep(0.2)`);
    });
    await outbox.publish(event());

    const results = await Promise.all([subject.processNext(), subject.processNext()]);
    expect(results.sort()).toEqual([false, true]);
    expect(calls).toBe(1);
  });

  it('replays a repeated request and rejects a reused key', async () => {
    const headers = { 'idempotency-key': 'key-00000001' };
    const first = await createUser(headers);
    const second = await createUser(headers);

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect(await count('users')).toBe(1);

    const reused = await createUser(headers, 'Someone Else');
    expect(reused.statusCode).toBe(422);
    expect(reused.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('releases the key when the request fails', async () => {
    await createUser({});
    const headers = { 'idempotency-key': 'key-00000002' };

    expect((await createUser(headers)).statusCode).toBe(409);
    expect(await count('idempotency_keys')).toBe(0);
    expect((await createUser(headers)).statusCode).toBe(409);
  });

  it('rejects a malformed key', async () => {
    expect((await createUser({ 'idempotency-key': 'short' })).statusCode).toBe(422);
  });

  it.runIf(concurrent)('creates once when the same key arrives twice together', async () => {
    const headers = { 'idempotency-key': 'key-00000003' };
    const responses = await Promise.all([createUser(headers), createUser(headers)]);

    expect(responses.map((response) => response.statusCode)).toEqual([201, 201]);
    expect(responses[0]?.json().data.id).toBe(responses[1]?.json().data.id);
    expect(await count('users')).toBe(1);
  });
});
