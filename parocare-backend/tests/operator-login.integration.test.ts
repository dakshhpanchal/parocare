import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RecordingLogger } from './fakes.js';
import { createHarness, engines, PASSWORD, type Harness } from './harness.js';

const AUTH = '/api/platform/v1/auth';
const wrongOf = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

const operator = (h: Harness, email: string) =>
  h.identity.provisioning.createOperator({ email, name: 'Sam', password: PASSWORD });
const login = (h: Harness, email: string, password = PASSWORD) =>
  h.post(`${AUTH}/login`, { email, password });
const enter = (h: Harness, challenge: string, code: string, area = 'platform/v1') =>
  h.post(`/api/${area}/auth/login/code`, { challenge, code });
const resend = (h: Harness, challenge: string, area = 'platform/v1') =>
  h.post(`/api/${area}/auth/login/code/resend`, { challenge });

describe.each(engines)('operator sign-in on $engine', ({ open, concurrent }) => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness(open);
  });

  afterAll(async () => {
    await h.close();
  });

  it('never gives a session for the password alone', async () => {
    await operator(h, 'ops@alone.test');
    const sessions = await h.count('sessions');
    const step = await login(h, 'ops@alone.test');

    expect(step.statusCode).toBe(200);
    expect(step.cookies).toHaveLength(0);
    expect(step.json().data).toEqual({
      codeRequired: true,
      challenge: expect.any(String),
      sentTo: 'o***@alone.test',
      demoCode: expect.stringMatching(/^\d{6}$/),
    });
    expect(await h.count('sessions')).toBe(sessions);

    // The challenge is not a token or a refresh cookie.
    const { challenge } = step.json().data;
    const me = await h.app.inject({
      method: 'GET',
      url: '/api/platform/v1/me',
      headers: { authorization: `Bearer ${challenge}` },
    });
    expect(me.statusCode).toBe(401);
    const refreshed = await h.post(`${AUTH}/refresh`, undefined, {
      cookies: { parocare_admin_refresh: challenge },
    });
    expect(refreshed.statusCode).toBe(401);
  });

  it('signs in with the code, once', async () => {
    await operator(h, 'ops@once.test');
    const { challenge, demoCode } = (await login(h, 'ops@once.test')).json().data;

    const signed = await enter(h, challenge, demoCode);
    expect(signed.statusCode).toBe(200);
    expect(signed.cookies[0]).toMatchObject({
      name: 'parocare_admin_refresh',
      httpOnly: true,
      sameSite: 'Strict',
    });
    const refreshed = await h.post(`${AUTH}/refresh`, undefined, {
      cookies: { parocare_admin_refresh: signed.cookies[0]?.value ?? '' },
    });
    expect(refreshed.statusCode).toBe(200);

    expect((await enter(h, challenge, demoCode)).statusCode).toBe(401);
    expect((await resend(h, challenge)).statusCode).toBe(401);
  });

  it('stops after five wrong codes, even when a new one is sent', async () => {
    await operator(h, 'ops@wrong.test');
    const { challenge, demoCode } = (await login(h, 'ops@wrong.test')).json().data;
    const first = await enter(h, challenge, wrongOf(demoCode));
    expect(first.json().error.message).toContain('4 tries left');
    for (let i = 0; i < 3; i += 1) {
      await enter(h, challenge, wrongOf(demoCode));
    }
    const fresh = (await resend(h, challenge)).json().data.demoCode as string;
    await enter(h, challenge, wrongOf(fresh));

    expect((await enter(h, challenge, fresh)).statusCode).toBe(401);
    expect((await resend(h, challenge)).statusCode).toBe(401);
  });

  it('lets a code expire, and a new sign-in replaces the old one', async () => {
    await operator(h, 'ops@late.test');
    const first = (await login(h, 'ops@late.test')).json().data;
    const second = (await login(h, 'ops@late.test')).json().data;
    expect((await enter(h, first.challenge, first.demoCode)).statusCode).toBe(401);

    h.clock.advance(10 * 60_000);
    expect((await enter(h, second.challenge, second.demoCode)).statusCode).toBe(401);
  });

  it('keeps operator and agency codes apart', async () => {
    await operator(h, 'ops@apart.test');
    await h.agency('apart');
    const platform = (await login(h, 'ops@apart.test')).json().data;
    const agency = (
      await h.post('/api/v1/auth/login', { email: 'owner@apart.test', password: PASSWORD })
    ).json().data;

    expect((await enter(h, platform.challenge, platform.demoCode, 'v1')).statusCode).toBe(401);
    expect((await resend(h, platform.challenge, 'v1')).statusCode).toBe(401);
    expect((await enter(h, agency.challenge, agency.demoCode)).statusCode).toBe(401);
    expect((await resend(h, agency.challenge)).statusCode).toBe(401);
    // Another operator's code does not fit either.
    await operator(h, 'ops2@apart.test');
    const other = (await login(h, 'ops2@apart.test')).json().data;
    if (other.demoCode !== platform.demoCode) {
      expect((await enter(h, platform.challenge, other.demoCode)).statusCode).toBe(401);
    }
    expect((await enter(h, platform.challenge, platform.demoCode)).statusCode).toBe(200);
  });

  it('refuses an operator turned off between the password and the code', async () => {
    const id = await operator(h, 'ops@off.test');
    const { challenge, demoCode } = (await login(h, 'ops@off.test')).json().data;
    await h.exec(`UPDATE platform_operators SET is_active = false WHERE id = '${id}'`);

    expect((await resend(h, challenge)).statusCode).toBe(401);
    expect((await enter(h, challenge, demoCode)).statusCode).toBe(401);
  });

  it('sends no code while locked', async () => {
    await operator(h, 'ops@locked.test');
    for (let i = 0; i < 5; i += 1) {
      await login(h, 'ops@locked.test', 'wrong-password');
    }
    const codes = await h.count('operator_login_codes');
    expect((await login(h, 'ops@locked.test')).statusCode).toBe(401);
    expect(await h.count('operator_login_codes')).toBe(codes);
  });

  it.runIf(concurrent)('accepts one of two uses of a code at once', async () => {
    await operator(h, 'ops@twice.test');
    const { challenge, demoCode } = (await login(h, 'ops@twice.test')).json().data;
    const results = await Promise.all([
      enter(h, challenge, demoCode),
      enter(h, challenge, demoCode),
    ]);
    expect(results.filter((response) => response.statusCode === 200)).toHaveLength(1);
  });
});

describe('operator sign-in codes by email', () => {
  it('emails the code and never returns or logs it', async () => {
    const logger = new RecordingLogger();
    const h = await createHarness(undefined, {}, logger, { emailLoginCodes: true });
    await operator(h, 'ops@mailed.test');
    const codeSent = () => /(\d{6})/.exec(h.mailer.sent.at(-1)?.subject ?? '')?.[1] ?? '';

    const step = await login(h, 'ops@mailed.test');
    const first = codeSent();
    expect(h.mailer.sent.at(-1)?.to).toBe('ops@mailed.test');
    expect(step.json().data.demoCode).toBeNull();
    expect(step.body).not.toContain(first);
    const { challenge } = step.json().data;
    expect((await resend(h, challenge)).json().data.demoCode).toBeNull();
    expect((await enter(h, challenge, codeSent())).statusCode).toBe(200);
    expect(JSON.stringify(logger.entries)).not.toContain(first);
    await h.close();
  });

  it('gives no session when the email fails', async () => {
    const logger = new RecordingLogger();
    const h = await createHarness(undefined, {}, logger, { emailLoginCodes: true });
    const operatorId = await operator(h, 'ops@failing.test');
    // Mail servers repeat the address, and some repeat the subject, which holds the code.
    let subject = '';
    h.mailer.send = async (mail) => {
      subject = mail.subject;
      throw Object.assign(new Error(`550 <${mail.to}> refused: ${mail.subject}`), {
        code: 'EENVELOPE',
        command: 'RCPT TO',
        responseCode: 550,
      });
    };

    const step = await h.post(
      `${AUTH}/login`,
      { email: 'ops@failing.test', password: PASSWORD },
      { headers: { 'x-request-id': 'trace-operator' } },
    );
    expect(step.json().data).toMatchObject({ codeRequired: true, demoCode: null });
    expect(step.cookies).toHaveLength(0);
    expect(logger.entries.at(-1)).toEqual({
      level: 'error',
      message: 'operator sign-in code email failed',
      fields: {
        requestId: 'trace-operator',
        operatorId,
        error: 'MAIL_RECIPIENT_REJECTED_550',
      },
    });
    const logs = JSON.stringify(logger.entries);
    expect(logs).not.toContain('ops@failing.test');
    expect(subject).toMatch(/\d{6}/);
    expect(logs).not.toContain(/\d{6}/.exec(subject)?.[0]);
    await h.close();
  });
});
