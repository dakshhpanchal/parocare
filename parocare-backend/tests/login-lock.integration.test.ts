import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { auditLogTable } from '../src/database/platform.tables.js';
import { PLATFORM_TENANT_ID } from '../src/shared/audit/audit-log.js';
import { RecordingLogger } from './fakes.js';
import { createHarness, engines, PASSWORD, type Harness } from './harness.js';

/** The approved policy, written out so that a change to the default fails here. */
const LOCK = { failures: 5, minutes: 15 };
const MINUTE = 60_000;

const signInUrl = { agency: '/api/v1/auth/login', platform: '/api/platform/v1/auth/login' };

describe.each(engines)('sign-in lock on $engine', ({ open, concurrent }) => {
  let h: Harness;
  const logger = new RecordingLogger();

  const operator = (email: string) =>
    h.identity.provisioning.createOperator({ email, name: 'Sam', password: PASSWORD });

  const attempt = (area: keyof typeof signInUrl, email: string, password = 'wrong-password') =>
    h.post(signInUrl[area], { email, password });

  const fail = async (area: keyof typeof signInUrl, email: string, times: number) => {
    for (let i = 0; i < times; i += 1) {
      expect((await attempt(area, email)).statusCode).toBe(401);
    }
  };

  beforeAll(async () => {
    h = await createHarness(open, {}, logger);
  });

  afterAll(async () => {
    await h.close();
  });

  it.each([
    { area: 'agency' as const, email: 'owner@lock.test' },
    { area: 'platform' as const, email: 'ops@lock.test' },
  ])('refuses the right password after too many wrong ones ($area)', async ({ area, email }) => {
    await (area === 'agency' ? h.agency('lock') : operator(email));
    await fail(area, email, LOCK.failures - 1);
    const wrong = await attempt(area, email);

    const locked = await attempt(area, email, PASSWORD);
    expect(locked.statusCode).toBe(401);
    expect(locked.cookies).toHaveLength(0);
    // The answer does not say that the account is locked, or that it exists.
    expect(locked.json().error).toEqual(wrong.json().error);
    const entry = logger.entries.at(-1);
    expect(entry?.fields).toMatchObject({ locked: true });
    expect(JSON.stringify(entry)).not.toContain(email);

    h.clock.advance(LOCK.minutes * MINUTE - 1);
    expect((await attempt(area, email, PASSWORD)).statusCode).toBe(401);
    h.clock.advance(1);
    expect((await attempt(area, email, PASSWORD)).statusCode).toBe(200);
  });

  it.each([
    { area: 'agency' as const, email: 'owner@again.test' },
    { area: 'platform' as const, email: 'ops@again.test' },
  ])('starts the count again after a completed sign-in ($area)', async ({ area, email }) => {
    await (area === 'agency' ? h.agency('again') : operator(email));
    for (let round = 0; round < 2; round += 1) {
      await fail(area, email, LOCK.failures - 1);
      if (area === 'agency') {
        await h.login(email);
      } else {
        expect((await h.operatorLogin(email)).statusCode).toBe(200);
      }
    }
  });

  it.each([
    { area: 'agency' as const, email: 'owner@half.test' },
    { area: 'platform' as const, email: 'ops@half.test' },
  ])('keeps the count when only the password was right ($area)', async ({ area, email }) => {
    await (area === 'agency' ? h.agency('half') : operator(email));
    await fail(area, email, LOCK.failures - 1);
    expect((await attempt(area, email, PASSWORD)).statusCode).toBe(200);
    await fail(area, email, 1);
    expect((await attempt(area, email, PASSWORD)).statusCode).toBe(401);
  });

  it('starts the count again when someone without a code step signs in', async () => {
    const owner = await h.agency('plain');
    await h.join(owner, 'sam@plain.test', ['scheduler']);
    for (let round = 0; round < 2; round += 1) {
      await fail('agency', 'sam@plain.test', LOCK.failures - 1);
      await h.login('sam@plain.test');
    }
  });

  const lockEvents = async (id: string) => {
    const rows = await h.context
      .current()
      .select()
      .from(auditLogTable)
      .where(eq(auditLogTable.entityId, id));
    return rows
      .filter(({ action }) => action.startsWith('identity.login.'))
      .sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
  };

  it.each([
    { area: 'agency' as const, label: 'audit', next: 'nobody signs in' },
    { area: 'platform' as const, label: 'audit', next: 'nobody signs in' },
    { area: 'agency' as const, label: 'audit-next', next: 'a sign-in comes first' },
    { area: 'platform' as const, label: 'audit-next', next: 'a sign-in comes first' },
  ])('audits the lock and its end once, when $next ($area)', async ({ area, label, next }) => {
    const email = area === 'agency' ? `owner@${label}.test` : `ops@${label}.test`;
    const owner = area === 'agency' ? await h.agency(label) : null;
    const id = owner?.id ?? (await operator(email));
    await h.worker.drain();
    const lockedAt = h.clock.now();
    await fail(area, email, LOCK.failures + 2);
    await h.worker.drain();
    expect(await lockEvents(id)).toHaveLength(1);

    h.clock.advance(LOCK.minutes * MINUTE);
    if (next === 'a sign-in comes first') {
      expect((await attempt(area, email, PASSWORD)).statusCode).toBe(200);
    }
    await h.worker.drain();
    h.clock.advance(MINUTE);
    await h.worker.drain();

    const common = {
      tenantId: owner?.tenantId ?? PLATFORM_TENANT_ID,
      entityType: area === 'agency' ? 'account' : 'operator',
      details: {},
    };
    expect(await lockEvents(id)).toMatchObject([
      { ...common, action: 'identity.login.locked', occurredAt: lockedAt },
      {
        ...common,
        action: 'identity.login.unlocked',
        occurredAt: new Date(lockedAt.getTime() + LOCK.minutes * MINUTE),
      },
    ]);
  });

  it.each([
    { area: 'agency' as const, email: 'owner@told.test' },
    { area: 'platform' as const, email: 'ops@told.test' },
  ])('tells the person once per lock ($area)', async ({ area, email }) => {
    const owner = area === 'agency' ? await h.agency('told') : null;
    if (!owner) {
      await operator(email);
    }
    const notices = () =>
      h.mailer.sent.filter((mail) => mail.to === email && mail.subject.includes('locked'));
    await fail(area, email, LOCK.failures - 1);
    await h.worker.drain();
    expect(notices()).toHaveLength(0);

    await fail(area, email, 3);
    await h.worker.drain();
    expect(notices()).toHaveLength(1);
    expect(notices()[0]?.text).toContain('15 minutes');
    if (owner) {
      const inbox = await h.app.inject({
        method: 'GET',
        url: '/api/v1/notifications',
        headers: owner.headers,
      });
      expect(inbox.body).toContain('Sign-in to your account is locked');
    }
  });

  it('locks and answers the same when the notice cannot be emailed', async () => {
    await operator('ops@unmailed.test');
    h.mailer.failing = true;
    await fail('platform', 'ops@unmailed.test', LOCK.failures);
    h.mailer.failing = false;
    expect(logger.entries.at(-1)?.message).toBe('operator lock notice email failed');
    expect((await attempt('platform', 'ops@unmailed.test', PASSWORD)).statusCode).toBe(401);
  });

  it('starts the count again after a lock ends', async () => {
    await h.agency('ended');
    await fail('agency', 'owner@ended.test', LOCK.failures);
    h.clock.advance(LOCK.minutes * MINUTE);

    await fail('agency', 'owner@ended.test', LOCK.failures - 1);
    await h.login('owner@ended.test');
  });

  it('leaves other accounts and open sessions alone', async () => {
    const owner = await h.agency('target');
    await h.agency('neighbour');
    await operator('ops@target.test');
    await fail('agency', 'owner@target.test', LOCK.failures + 1);

    await h.login('owner@neighbour.test');
    expect((await attempt('platform', 'ops@target.test', PASSWORD)).statusCode).toBe(200);
    const refreshed = await h.post('/api/v1/auth/refresh', undefined, {
      cookies: { parocare_refresh: owner.cookie },
    });
    expect(refreshed.statusCode).toBe(200);
  });

  it('stores nothing for an unknown email', async () => {
    const before = await h.count('login_attempts');
    await fail('agency', 'nobody@lock.test', LOCK.failures + 1);
    await fail('platform', 'nobody@lock.test', LOCK.failures + 1);
    expect(await h.count('login_attempts')).toBe(before);
  });

  it.runIf(concurrent)('holds the limit when guesses arrive at once', async () => {
    await h.agency('burst');
    const from = logger.entries.length;
    await Promise.all(Array.from({ length: 10 }, () => attempt('agency', 'owner@burst.test')));

    const refused = logger.entries.slice(from).filter((entry) => entry.fields?.locked);
    expect(refused).toHaveLength(10 - LOCK.failures);
    expect((await attempt('agency', 'owner@burst.test', PASSWORD)).statusCode).toBe(401);
  });
});
