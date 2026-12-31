import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { maskEmail } from '../src/modules/identity/application/code-check.js';
import { createHarness, engines, PASSWORD, type Harness } from './harness.js';

const login = (h: Harness, email: string, password = PASSWORD) =>
  h.post('/api/v1/auth/login', { email, password });
const enter = (h: Harness, challenge: string, code: string) =>
  h.post('/api/v1/auth/login/code', { challenge, code });
const wrongOf = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

describe('sign-in codes', () => {
  it('hides most of an address', () => {
    expect(maskEmail('alex@example.com')).toBe('a***@example.com');
  });
});

describe.each(engines)('sign-in codes on $engine (demo mode)', ({ open }) => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness(open);
  });
  afterAll(async () => {
    await h.close();
  });

  it('asks an Owner for a code before giving a session, and the code works once', async () => {
    await h.agency('code-ok');
    const step = await login(h, 'owner@code-ok.test');
    expect(step.statusCode).toBe(200);
    expect(step.cookies).toHaveLength(0);
    const data = step.json().data;
    expect(data).toMatchObject({ codeRequired: true, sentTo: 'o***@code-ok.test' });
    expect(data.demoCode).toMatch(/^\d{6}$/);
    expect(data.accessToken).toBeUndefined();

    const signed = await enter(h, data.challenge, data.demoCode);
    expect(signed.statusCode).toBe(200);
    expect(signed.json().data.accessToken).toBeTruthy();
    expect(signed.cookies[0]?.name).toBe('parocare_refresh');

    expect((await enter(h, data.challenge, data.demoCode)).statusCode).toBe(401);
  });

  it('counts wrong codes and stops after five', async () => {
    await h.agency('code-wrong');
    const { challenge, demoCode } = (await login(h, 'owner@code-wrong.test')).json().data;
    const first = await enter(h, challenge, wrongOf(demoCode));
    expect(first.statusCode).toBe(401);
    expect(first.json().error.message).toContain('4 tries left');
    for (let i = 0; i < 4; i += 1) {
      await enter(h, challenge, wrongOf(demoCode));
    }
    const locked = await enter(h, challenge, demoCode);
    expect(locked.statusCode).toBe(401);
    expect(locked.json().error.message).toContain('Sign in again');
  });

  it('keeps counting wrong codes after a new code is sent', async () => {
    await h.agency('code-resend');
    const { challenge, demoCode } = (await login(h, 'owner@code-resend.test')).json().data;
    for (let i = 0; i < 4; i += 1) {
      await enter(h, challenge, wrongOf(demoCode));
    }
    const resent = await h.post('/api/v1/auth/login/code/resend', { challenge });
    const fresh = resent.json().data.demoCode as string;
    const last = await enter(h, challenge, wrongOf(fresh));
    expect(last.json().error.message).toContain('Sign in again');
    expect((await enter(h, challenge, fresh)).statusCode).toBe(401);
    expect((await h.post('/api/v1/auth/login/code/resend', { challenge })).statusCode).toBe(401);
  });

  it('lets a code expire after 10 minutes, and a resend gives a new one', async () => {
    await h.agency('code-late');
    const { challenge, demoCode } = (await login(h, 'owner@code-late.test')).json().data;
    const resent = await h.post('/api/v1/auth/login/code/resend', { challenge });
    expect(resent.statusCode).toBe(200);
    const fresh = resent.json().data.demoCode as string;
    if (fresh !== demoCode) {
      expect((await enter(h, challenge, demoCode)).statusCode).toBe(401);
    }
    h.clock.advance(11 * 60_000);
    expect((await enter(h, challenge, fresh)).statusCode).toBe(401);
    expect((await h.post('/api/v1/auth/login/code/resend', { challenge })).statusCode).toBe(401);
  });

  it('signs a Scheduler in without a code', async () => {
    const owner = await h.agency('code-sched');
    await h.invite(owner, 'sam@code-sched.test', ['scheduler']);
    await h.worker.drain();
    const token = h.mailer.tokenFor('sam@code-sched.test');
    await h.post('/api/v1/auth/invitations/accept', { token, name: 'Sam', password: PASSWORD });
    const response = await login(h, 'sam@code-sched.test');
    expect(response.json().data.accessToken).toBeTruthy();
    expect(response.json().data.codeRequired).toBeUndefined();
  });

  it('rejects a wrong password before any code', async () => {
    await h.agency('code-pw');
    const response = await login(h, 'owner@code-pw.test', 'not-the-password');
    expect(response.statusCode).toBe(401);
  });
});

describe('sign-in codes by email', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness(undefined, {}, undefined, { emailLoginCodes: true });
  });
  afterAll(async () => {
    await h.close();
  });

  it('emails the code and never returns it', async () => {
    await h.identity.provisioning.createAgency({
      agencyName: 'mailed',
      ownerEmail: 'owner@mailed.test',
      ownerName: 'Alex Owner',
      password: PASSWORD,
    });
    await h.worker.drain();
    h.mailer.sent.length = 0;
    const data = (await login(h, 'owner@mailed.test')).json().data;
    expect(data.demoCode).toBeNull();
    await h.worker.drain();
    const mail = h.mailer.sent.find((item) => item.to === 'owner@mailed.test');
    const code = /(\d{6})/.exec(mail?.subject ?? '')?.[1];
    expect(code).toBeDefined();
    expect((await enter(h, data.challenge, wrongOf(code!))).statusCode).toBe(401);
    expect((await enter(h, data.challenge, code!)).statusCode).toBe(200);
  });

  it('keeps counting wrong codes when a new one is emailed', async () => {
    await h.identity.provisioning.createAgency({
      agencyName: 'remailed',
      ownerEmail: 'owner@remailed.test',
      ownerName: 'Alex Owner',
      password: PASSWORD,
    });
    const { challenge } = (await login(h, 'owner@remailed.test')).json().data;
    const emailed = async () => {
      await h.worker.drain();
      const mail = h.mailer.sent.filter((item) => item.to === 'owner@remailed.test').at(-1);
      return /(\d{6})/.exec(mail?.subject ?? '')?.[1] ?? '';
    };
    const code = await emailed();
    for (let i = 0; i < 4; i += 1) {
      await enter(h, challenge, wrongOf(code));
    }
    await h.post('/api/v1/auth/login/code/resend', { challenge });
    const fresh = await emailed();
    await enter(h, challenge, wrongOf(fresh));
    expect((await enter(h, challenge, fresh)).statusCode).toBe(401);
  });
});
