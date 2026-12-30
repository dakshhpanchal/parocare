import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  loginCodesTable,
  operatorLoginCodesTable,
} from '../src/modules/identity/infrastructure/tables.js';
import { createHarness, engines, PASSWORD, type Harness } from './harness.js';

/** The approved policy, written out so that a change to it fails here. */
const DEADLINE = 10 * 60_000;
const LOCK = { failures: 5, minutes: 15 };

const areas = [
  { area: 'agency', url: '/api/v1/auth', table: loginCodesTable },
  { area: 'platform', url: '/api/platform/v1/auth', table: operatorLoginCodesTable },
] as const;

const wrongOf = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

type Step = { challenge: string; demoCode: string };

describe.each(engines)('sign-ins waiting for a code on $engine', ({ open, concurrent }) => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness(open);
  });

  afterAll(async () => {
    await h.close();
  });

  describe.each(areas)('$area', ({ area, url, table }) => {
    const person = async (label: string): Promise<string> => {
      const email = `${area}@${label}.test`;
      await (area === 'agency'
        ? h.identity.provisioning.createAgency({
            agencyName: label,
            ownerEmail: email,
            ownerName: 'Alex Owner',
            password: PASSWORD,
          })
        : h.identity.provisioning.createOperator({ email, name: 'Sam', password: PASSWORD }));
      return email;
    };
    const login = (email: string, password = PASSWORD) =>
      h.post(`${url}/login`, { email, password });
    const begin = async (email: string): Promise<Step> => {
      const response = await login(email);
      expect(response.statusCode).toBe(200);
      return response.json().data;
    };
    const enter = (challenge: string, code: string) =>
      h.post(`${url}/login/code`, { challenge, code });
    const resend = (challenge: string) => h.post(`${url}/login/code/resend`, { challenge });
    const waiting = async () =>
      (
        await h.context
          .current()
          .select()
          .from(table)
          .where(and(isNull(table.usedAt)))
      ).length;
    const lock = async (email: string) => {
      for (let i = 0; i < LOCK.failures; i += 1) {
        expect((await login(email, 'wrong-password')).statusCode).toBe(401);
      }
    };

    it('ends 10 minutes after the password, however often a code is resent', async () => {
      const email = await person('deadline');
      const { challenge } = await begin(email);
      for (let minute = 0; minute < 9; minute += 1) {
        h.clock.advance(60_000);
        expect((await resend(challenge)).statusCode).toBe(200);
      }
      h.clock.advance(DEADLINE - 9 * 60_000 - 1);
      const last = await resend(challenge);
      expect(last.statusCode).toBe(200);
      const before = await waiting();

      h.clock.advance(1);
      expect((await enter(challenge, last.json().data.demoCode)).statusCode).toBe(401);
      // Not only refused: it is ended for good.
      expect(await waiting()).toBe(before - 1);
      expect((await resend(challenge)).statusCode).toBe(401);
    });

    it('still accepts a resent code just before the deadline', async () => {
      const email = await person('in-time');
      const { challenge } = await begin(email);
      h.clock.advance(DEADLINE - 1);
      const { demoCode } = (await resend(challenge)).json().data;
      expect((await enter(challenge, demoCode)).statusCode).toBe(200);
    });

    it('is ended by a lock, during it and afterwards', async () => {
      const email = await person('locked');
      const { challenge, demoCode } = await begin(email);
      await lock(email);

      expect((await resend(challenge)).statusCode).toBe(401);
      expect((await enter(challenge, demoCode)).statusCode).toBe(401);
      expect((await login(email)).statusCode).toBe(401);

      h.clock.advance(LOCK.minutes * 60_000);
      expect((await enter(challenge, demoCode)).statusCode).toBe(401);
      const fresh = await begin(email);
      expect((await enter(fresh.challenge, fresh.demoCode)).statusCode).toBe(200);
    });

    it('cannot finish during a lock even if it was not ended', async () => {
      const email = await person('kept');
      const { challenge, demoCode } = await begin(email);
      await lock(email);
      await h.context.current().update(table).set({ usedAt: null });

      expect((await enter(challenge, demoCode)).statusCode).toBe(401);
    });

    it('does not count wrong codes as wrong passwords', async () => {
      const email = await person('separate');
      const step = await begin(email);
      for (let i = 0; i < 5; i += 1) {
        expect((await enter(step.challenge, wrongOf(step.demoCode))).statusCode).toBe(401);
      }
      for (let i = 0; i < LOCK.failures - 1; i += 1) {
        await login(email, 'wrong-password');
      }
      const next = await begin(email);
      expect((await enter(next.challenge, next.demoCode)).statusCode).toBe(200);
    });

    it('gives no fresh tries after 10 wrong codes, until 15 minutes pass', async () => {
      const email = await person('limited');
      for (let round = 0; round < 2; round += 1) {
        const step = await begin(email);
        for (let i = 0; i < 5; i += 1) {
          await enter(step.challenge, wrongOf(step.demoCode));
        }
      }
      const refused = await login(email);
      expect(refused.statusCode).toBe(429);
      expect(refused.json().error.code).toBe('RATE_LIMITED');
      expect(refused.cookies).toHaveLength(0);
      // Someone without the password learns nothing from the limit.
      expect((await login(email, 'wrong-password')).statusCode).toBe(401);

      h.clock.advance(15 * 60_000 + 1);
      const step = await begin(email);
      expect((await enter(step.challenge, step.demoCode)).statusCode).toBe(200);
    });

    it.runIf(concurrent)('never outlives a lock that arrives at the same moment', async () => {
      const email = await person('race');
      for (let round = 0; round < 5; round += 1) {
        const [first] = await Promise.all([
          login(email),
          ...Array.from({ length: LOCK.failures }, () => login(email, 'wrong-password')),
        ]);
        expect((await login(email)).statusCode).toBe(401);
        if (first.statusCode === 200) {
          const { challenge, demoCode } = first.json().data as Step;
          expect((await enter(challenge, demoCode)).statusCode).toBe(401);
        }
        h.clock.advance(LOCK.minutes * 60_000);
      }
    });
  });

  describe('password reset', () => {
    const resetLink = async (email: string) => {
      await h.post('/api/v1/auth/password/forgot', { email });
      await h.worker.drain();
      return h.mailer.tokenFor(email);
    };

    it('ends every sign-in that waits for a code', async () => {
      await h.agency('reset');
      const email = 'owner@reset.test';
      const token = await resetLink(email);
      const { challenge, demoCode } = (
        await h.post('/api/v1/auth/login', { email, password: PASSWORD })
      ).json().data as Step;

      const reset = await h.post('/api/v1/auth/password/reset', {
        token,
        password: 'a-brand-new-password',
      });
      expect(reset.statusCode).toBe(200);
      expect((await h.post('/api/v1/auth/login/code/resend', { challenge })).statusCode).toBe(401);
      expect(
        (await h.post('/api/v1/auth/login/code', { challenge, code: demoCode })).statusCode,
      ).toBe(401);
      await h.login(email, 'a-brand-new-password');
    });

    it('leaves the sign-ins of other accounts alone', async () => {
      await h.agency('reset-a');
      await h.agency('reset-b');
      const token = await resetLink('owner@reset-a.test');
      const other = (
        await h.post('/api/v1/auth/login', { email: 'owner@reset-b.test', password: PASSWORD })
      ).json().data as Step;
      await h.post('/api/v1/auth/password/reset', { token, password: 'a-brand-new-password' });

      const signed = await h.post('/api/v1/auth/login/code', {
        challenge: other.challenge,
        code: other.demoCode,
      });
      expect(signed.statusCode).toBe(200);
    });

    it('does not end a lock', async () => {
      await h.agency('reset-lock');
      const email = 'owner@reset-lock.test';
      const token = await resetLink(email);
      for (let i = 0; i < LOCK.failures; i += 1) {
        await h.post('/api/v1/auth/login', { email, password: 'wrong-password' });
      }
      const password = 'a-brand-new-password';
      await h.post('/api/v1/auth/password/reset', { token, password });
      expect((await h.post('/api/v1/auth/login', { email, password })).statusCode).toBe(401);
      h.clock.advance(LOCK.minutes * 60_000);
      await h.login(email, password);
    });

    it.runIf(concurrent)('leaves no way in for a sign-in at the same moment', async () => {
      for (let round = 0; round < 5; round += 1) {
        const owner = await h.agency(`reset-race-${round}`);
        const email = `owner@reset-race-${round}.test`;
        const token = await resetLink(email);
        const pending = (await h.post('/api/v1/auth/login', { email, password: PASSWORD })).json()
          .data as Step;
        const [, entered, begun] = await Promise.all([
          h.post('/api/v1/auth/password/reset', { token, password: 'a-brand-new-password' }),
          h.post('/api/v1/auth/login/code', {
            challenge: pending.challenge,
            code: pending.demoCode,
          }),
          h.post('/api/v1/auth/login', { email, password: PASSWORD }),
        ]);

        // Whatever the order, nothing begun with the old password is left.
        const cookies = [owner.cookie, entered.cookies[0]?.value ?? 'none'];
        for (const cookie of cookies) {
          const refreshed = await h.post('/api/v1/auth/refresh', undefined, {
            cookies: { parocare_refresh: cookie },
          });
          expect(refreshed.statusCode).toBe(401);
        }
        const { challenge = 'none-was-given-this-time', demoCode = '000000' } =
          begun.json().data ?? {};
        expect(
          (await h.post('/api/v1/auth/login/code', { challenge, code: demoCode })).statusCode,
        ).toBe(401);
        expect(
          await h.context
            .current()
            .select()
            .from(loginCodesTable)
            .where(and(eq(loginCodesTable.userId, owner.id), isNull(loginCodesTable.usedAt))),
        ).toHaveLength(0);
      }
    });
  });
});

describe('code requests from one address', () => {
  it.each(areas)('are limited across sign-ins ($area)', async ({ url }) => {
    const h = await createHarness(undefined, { authAttemptsPerMinute: 3 });
    const body = (n: number) => ({ challenge: `another-sign-in-altogether-${n}`, code: '000000' });
    for (let i = 0; i < 3; i += 1) {
      expect((await h.post(`${url}/login/code`, body(i))).statusCode).toBe(401);
    }
    expect((await h.post(`${url}/login/code`, body(3))).statusCode).toBe(429);
    await h.close();
  });
});
