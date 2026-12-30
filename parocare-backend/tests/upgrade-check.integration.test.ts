import { readFile } from 'node:fs/promises';

import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { listMigrationFiles, migrationsDirectory } from '../src/database/migrate.js';
import { schema, type AppDatabase } from '../src/database/schema.js';
import {
  countStaleDeliveries,
  expireStaleMail,
  HISTORICAL_ERROR,
  inspectUpgrade,
  needsReview,
  removeOldErrors,
} from '../src/database/upgrade-check.js';
import { startWhenClear } from '../src/outbox-gate.js';
import { RecordingLogger } from './fakes.js';
import { createHarness, engines, PASSWORD, type Harness, type SignedIn } from './harness.js';

describe.each(engines)('upgrade check on $engine', ({ open }) => {
  let h: Harness;
  afterEach(() => h.close());

  const db = () => h.context.current();
  const accept = (token: string) =>
    h.post('/api/v1/auth/invitations/accept', { token, name: 'Person', password: PASSWORD });
  const invite = async (owner: SignedIn, email: string) =>
    (await h.invite(owner, email, ['scheduler'])).json().data.id as string;

  /** What older versions left: the account is invited again, its mail and link untouched. */
  async function deactivatedByOldVersion(owner: SignedIn, id: string) {
    const rows = `email_deliveries set status = 'pending' where user_id = '${id}'`;
    const pending = await h.count(
      `email_deliveries where user_id = '${id}' and status = 'pending'`,
    );
    const open = await h.count(`one_time_tokens where user_id = '${id}' and used_at is null`);
    h.clock.advance(1000);
    const actor = { ...(await h.identity.auth.authenticate(owner.token)), requestId: 'old' };
    await h.identity.accounts.deactivate(actor, id, { version: 1 });
    if (pending) await h.exec(`update ${rows}`);
    if (open) await h.exec(`update one_time_tokens set used_at = null where user_id = '${id}'`);
    await h.exec(`update users set status = 'invited' where id = '${id}'`);
  }

  it('finds and ends only what an old version should have cancelled', async () => {
    h = await createHarness(open);
    const owner = await h.agency('upgrade');
    const [stale, current] = ['stale@upgrade.test', 'current@upgrade.test'];
    const staleId = await invite(owner, stale);
    await invite(owner, current);
    await h.worker.drain();
    const queuedId = await invite(owner, 'queued@upgrade.test');
    expect(needsReview(await inspectUpgrade(db(), h.clock.now()))).toBe(false);

    await deactivatedByOldVersion(owner, staleId);
    await deactivatedByOldVersion(owner, queuedId);
    const before = await h.count('audit_log');
    const found = await inspectUpgrade(db(), h.clock.now());
    expect(found).toMatchObject({ staleDeliveries: 1, staleLinks: 1, openLinks: 2 });
    expect(needsReview(found)).toBe(true);
    // Looking changes nothing.
    expect(await inspectUpgrade(db(), h.clock.now())).toEqual(found);

    expect(await expireStaleMail(db(), h.clock.now(), false)).toEqual({ deliveries: 1, links: 1 });
    expect(await expireStaleMail(db(), h.clock.now(), false)).toEqual({ deliveries: 0, links: 0 });
    expect(needsReview(await inspectUpgrade(db(), h.clock.now()))).toBe(false);
    expect(await h.count('audit_log')).toBe(before);
    const mailed = h.mailer.sent.length;
    await h.worker.drain();
    expect(h.mailer.sent).toHaveLength(mailed);
    expect((await accept(h.mailer.tokenFor(stale))).statusCode).toBe(422);
    expect((await accept(h.mailer.tokenFor(current))).statusCode).toBe(200);
  });

  it('ends every unused link when asked, and a new invitation still works', async () => {
    h = await createHarness(open);
    const owner = await h.agency('all');
    const email = 'person@all.test';
    const id = await invite(owner, email);
    await h.worker.drain();
    expect(await expireStaleMail(db(), h.clock.now(), true)).toEqual({ deliveries: 0, links: 1 });
    expect((await accept(h.mailer.tokenFor(email))).statusCode).toBe(422);
    await h.post(`/api/v1/identity/accounts/${id}/invitation`, undefined, {
      headers: owner.headers,
    });
    await h.worker.drain();
    expect((await accept(h.mailer.tokenFor(email))).statusCode).toBe(200);
  });

  it('never holds back mail queued by this version', async () => {
    h = await createHarness(open);
    const owner = await h.agency('steady');
    const email = 'person@steady.test';
    const actor = { ...(await h.identity.auth.authenticate(owner.token)), requestId: 'steady' };
    const person = await h.join(owner, email, ['scheduler']);
    // A failed invitation can still await a follow-up when its account later resets a password.
    await h.exec(`update email_deliveries set status = 'failed', needs_follow_up = true
      where kind = 'identity.invitation' and user_id = '${person.id}'`);
    await h.identity.auth.requestPasswordReset(email);
    await h.worker.drain();
    h.clock.advance(1000);
    const reset = { token: h.mailer.tokenFor(email), password: PASSWORD };
    expect((await h.post('/api/v1/auth/password/reset', reset)).statusCode).toBe(200);
    expect(await countStaleDeliveries(db())).toBe(0);
    h.clock.advance(1000);
    const { version } = await h.identity.accounts.get(actor, person.id);
    await h.identity.auth.requestPasswordReset(email);
    await h.identity.accounts.deactivate(actor, person.id, { version });
    expect(needsReview(await inspectUpgrade(db(), h.clock.now()))).toBe(false);
  });

  it('counts rows that migration 0018 would refuse', async () => {
    h = await createHarness(open);
    const owner = await h.agency('left');
    await h.agency('right');
    await h.exec(`alter table user_roles drop constraint user_roles_account_fk;
      update user_roles set tenant_id = (select id from agencies where id <> '${owner.tenantId}')
      where user_id = '${owner.id}'`);
    const found = await inspectUpgrade(db(), h.clock.now());
    expect(found.mismatchedAccounts).toMatchObject({ user_roles: 1, caregivers: 0 });
    expect(needsReview(found)).toBe(true);
  });

  it('clears old error text and keeps error codes', async () => {
    h = await createHarness(open);
    const owner = await h.agency('errors');
    await invite(owner, 'one@errors.test');
    await invite(owner, 'two@errors.test');
    await h.exec(`update email_deliveries set last_error = 'Error: 550 <one@errors.test> rejected'
        where user_id = (select id from users where email = 'one@errors.test');
      update email_deliveries set last_error = 'UNEXPECTED'
        where user_id = (select id from users where email = 'two@errors.test');
      update outbox_events set last_error = E'Error: Failed query\\nparams: Jordan'`);
    const events = await h.count('outbox_events');
    expect((await inspectUpgrade(db(), h.clock.now())).oldErrors).toBe(events + 1);
    expect(await removeOldErrors(db())).toBe(events + 1);
    expect(await removeOldErrors(db())).toBe(0);
    expect(await h.count(`email_deliveries where last_error = 'UNEXPECTED'`)).toBe(1);
    expect(await h.count(`outbox_events where last_error = '${HISTORICAL_ERROR}'`)).toBe(events);
  });
});

describe('the check before migrating', () => {
  it('reads every database version that has an email queue', async () => {
    const files = await listMigrationFiles(migrationsDirectory());
    const first = files.findIndex((file) => file.path.includes('0004_'));
    const client = await PGlite.create({ extensions: { btree_gist } });
    try {
      const database = drizzle(client, { schema }) as unknown as AppDatabase;
      for (const [index, file] of files.entries()) {
        await client.exec(await readFile(file.path, 'utf8'));
        if (index >= first) {
          expect(needsReview(await inspectUpgrade(database, new Date())), file.path).toBe(false);
        }
      }
      expect(files.length - first).toBeGreaterThan(10);
    } finally {
      await client.close();
    }
  });
});

describe('background work after an upgrade', () => {
  afterEach(() => void vi.useRealTimers());

  it('waits for the mail review, logs counts only, and then starts once', async () => {
    vi.useFakeTimers();
    const logger = new RecordingLogger();
    const start = vi.fn();
    const countStale = vi
      .fn<() => Promise<number>>()
      .mockResolvedValueOnce(2)
      .mockRejectedValueOnce(new Error('failed for person@private.test'))
      .mockResolvedValue(0);
    startWhenClear({ countStale, start, logger, retryMs: 1000 });
    await vi.advanceTimersByTimeAsync(1999);
    expect(countStale).toHaveBeenCalledTimes(2);
    expect(start).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(start).toHaveBeenCalledOnce();
    expect(countStale).toHaveBeenCalledTimes(3);
    expect(logger.entries).toHaveLength(2);
    expect(JSON.stringify(logger.entries)).not.toContain('private.test');
  });

  it('never starts after shutdown, even if a check was under way', async () => {
    let answer!: (n: number) => void;
    const start = vi.fn();
    const gate = startWhenClear({
      countStale: () => new Promise((resolve) => (answer = resolve)),
      start,
      logger: new RecordingLogger(),
      retryMs: 1,
    });
    const stopping = gate.stop();
    answer(0);
    await stopping;
    expect(start).not.toHaveBeenCalled();
  });
});
