import { once } from 'node:events';
import { createServer, type AddressInfo, type Socket } from 'node:net';

import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { RETRY_DELAYS_MS } from '../src/modules/notifications/domain/delivery.js';
import { MAIL_DEADLINE_MS } from '../src/shared/mail/mailer.js';
import { SmtpMailer } from '../src/shared/mail/smtp-mailer.js';
import { SLOW_WORK_LEASE_MS } from '../src/shared/outbox/outbox-worker.js';
import type { HeldSend } from './fakes.js';
import { createHarness, engines, PASSWORD, type Harness, type SignedIn } from './harness.js';

// "Not blocked" is shown by an operation finishing while the mail server still has not
// answered. Nothing here measures time: work that waits for the mail server never finishes.

const PERIOD = { startsOn: '2026-01-05', endsOn: '2026-01-18' };
const accounts = '/api/v1/identity/accounts';
const NEW_PASSWORD = 'another-correct-horse';

/** What a mail server sends once connected; it never gets as far as taking a message. */
type Behaviour = (socket: Socket) => void;

/** Accepts the connection, then says nothing. */
const stall: Behaviour = () => undefined;

/** Greets, then answers the first command with a reply that never ends. */
const drip: Behaviour = (socket) => {
  socket.write('220 slow.test ESMTP\r\n');
  socket.once('data', () => {
    const timer = setInterval(() => socket.write('250-slow.test\r\n'), 10);
    socket.once('close', () => clearInterval(timer));
  });
};

async function smtpServer(behaviour: Behaviour) {
  const closed: Array<Promise<unknown>> = [];
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    closed.push(new Promise((resolve) => socket.once('close', resolve)));
    socket.resume();
    behaviour(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    closed,
    mailer: (deadlineMs: number) =>
      new SmtpMailer(
        { host: '127.0.0.1', port, user: 'u', password: 'p', from: 'Parocare <u@slow.test>' },
        deadlineMs,
      ),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe('the longest a send may take', () => {
  it('leaves a clear margin before another worker may take over', () => {
    expect(SLOW_WORK_LEASE_MS).toBeGreaterThanOrEqual(2 * MAIL_DEADLINE_MS);
  });

  it.each([
    ['stalls', stall],
    ['drips', drip],
  ])('gives up and hangs up on a server that %s', async (_name, behaviour) => {
    const server = await smtpServer(behaviour);
    try {
      const send = server.mailer(300).send({ to: 'a@b.test', subject: 'x', text: 'x' });
      await expect(send).rejects.toMatchObject({ code: 'ETIMEDOUT' });
      // Cut off, so it cannot still deliver after being reported as failed.
      expect(server.closed).toHaveLength(1);
      await Promise.all(server.closed);
    } finally {
      await server.close();
    }
  });
});

describe.each(engines)('a slow mail server on $engine', ({ open, concurrent }) => {
  let h: Harness;
  let held: HeldSend | null = null;
  let sending: Promise<unknown> = Promise.resolve();

  const post = (url: string, actor: SignedIn, payload?: object) =>
    h.post(url, payload, { headers: actor.headers });
  const forgot = (email: string) => h.post('/api/v1/auth/password/forgot', { email });
  const reset = async (token: string) =>
    (await h.post('/api/v1/auth/password/reset', { token, password: NEW_PASSWORD })).statusCode;
  const openLinks = (userId: string) =>
    h.count(`one_time_tokens where user_id = '${userId}' and used_at is null`);
  const deliveries = (userId: string, where: string) =>
    h.count(`email_deliveries where user_id = '${userId}' and ${where}`);
  const mailTo = (email: string) => h.mailer.sent.filter((mail) => mail.to === email);

  /** Leaves the worker waiting for the mail server to answer for the next message. */
  const holdSend = async () => {
    const hold = h.mailer.holdNext();
    held = hold;
    sending = h.worker.drain();
    await hold.started;
    return hold;
  };

  /** A Scheduler whose reset email the server has received but not confirmed. */
  const heldReset = async (label: string) => {
    const owner = await h.agency(label);
    const email = `staff@${label}.test`;
    const staff = await h.join(owner, email, ['scheduler']);
    await h.worker.drain();
    h.mailer.sent.length = 0;
    expect((await forgot(email)).statusCode).toBe(200);
    const hold = await holdSend();
    return { owner, email, staff, hold, token: h.mailer.tokenFor(email) };
  };

  beforeAll(async () => {
    h = await createHarness(open);
  });

  afterEach(async () => {
    held?.confirm();
    held = null;
    await sending;
    await h.worker.drain();
  });

  afterAll(async () => {
    await h.close();
  });

  it('sends with no transaction open', async () => {
    const outside = h.context.current();
    const inTransaction: boolean[] = [];
    const send = vi.spyOn(h.mailer, 'send').mockImplementation(async () => {
      inTransaction.push(h.context.current() !== outside);
    });
    const owner = await h.agency('outside');
    await h.invite(owner, 'x@outside.test', ['scheduler']);
    await h.worker.drain();
    send.mockRestore();

    expect(inTransaction).toEqual([false]);
  });

  it('does not hold up staff management or other work of the agency', async () => {
    const { owner, staff, hold, email } = await heldReset('busy');
    const invited = await h.invite(owner, 'new@busy.test', ['scheduler']);
    expect(invited.statusCode).toBe(201);
    const { id } = invited.json().data;
    expect((await post(`${accounts}/${id}/invitation`, owner)).statusCode).toBe(200);

    const { version } = (
      await h.app.inject({ url: `${accounts}/${staff.id}`, headers: owner.headers })
    ).json().data;
    const renamed = await h.app.inject({
      method: 'PATCH',
      url: `${accounts}/${staff.id}`,
      headers: owner.headers,
      payload: { name: 'Renamed', version },
    });
    expect(renamed.statusCode).toBe(200);

    const settings = '/api/v1/agency/settings';
    const current = (await h.app.inject({ url: settings, headers: owner.headers })).json().data;
    const saved = await h.app.inject({
      method: 'PUT',
      url: settings,
      headers: owner.headers,
      payload: { ...current, name: 'Busy Care' },
    });
    expect(saved.statusCode).toBe(200);

    expect((await post('/api/v1/timesheets/submit', owner, PERIOD)).statusCode).toBe(200);
    const approved = await post('/api/v1/timesheets/approve', owner, { ...PERIOD, version: 1 });
    expect(approved.statusCode).toBe(200);

    const deactivated = await post(`${accounts}/${staff.id}/deactivate`, owner, {
      version: version + 1,
    });
    expect(deactivated.statusCode).toBe(200);

    // All of that happened before the server answered for its one message.
    expect(h.mailer.sent.map((mail) => mail.to)).toEqual([email]);
    hold.confirm();
    await sending;
  });

  it('lets the invited person be sent a new invitation while the first is on its way', async () => {
    const owner = await h.agency('reinvite');
    const email = 'x@reinvite.test';
    const { id } = (await h.invite(owner, email, ['scheduler'])).json().data;
    const hold = await holdSend();
    const first = h.mailer.tokenFor(email);

    expect((await post(`${accounts}/${id}/invitation`, owner)).statusCode).toBe(200);
    hold.confirm();
    await sending;
    await h.worker.drain();

    const accept = (token: string) =>
      h.post('/api/v1/auth/invitations/accept', { token, name: 'X', password: PASSWORD });
    expect(mailTo(email)).toHaveLength(2);
    expect(await openLinks(id)).toBe(1);
    expect((await accept(first)).statusCode).toBe(422);
    expect((await accept(h.mailer.tokenFor(email))).statusCode).toBe(200);
  });

  it('answers a second reset request at once, and only its link works', async () => {
    const { email, staff, hold, token } = await heldReset('second');

    expect((await forgot(email)).statusCode).toBe(200);
    // The first message no longer counts, whatever the server says about it.
    expect(await deliveries(staff.id, "status = 'cancelled'")).toBe(1);
    hold.confirm();
    await sending;
    await h.worker.drain();

    expect(mailTo(email)).toHaveLength(2);
    expect(await deliveries(staff.id, "status = 'cancelled'")).toBe(1);
    expect(await openLinks(staff.id)).toBe(1);
    expect(await reset(token)).toBe(422);
    expect(await reset(h.mailer.tokenFor(email))).toBe(200);
  });

  it.each(['confirmed', 'failed'])(
    'keeps a link dead after deactivation and reactivation when its send is then %s',
    async (answer) => {
      const { owner, email, staff, hold, token } = await heldReset(`revive-${answer}`);
      const change = (action: string, version: number) =>
        post(`${accounts}/${staff.id}/${action}`, owner, { version });

      expect((await change('deactivate', 2)).statusCode).toBe(200);
      expect((await change('reactivate', 3)).statusCode).toBe(200);
      expect(await openLinks(staff.id)).toBe(0);
      if (answer === 'confirmed') hold.confirm();
      else hold.fail();
      await sending;
      h.clock.advance(RETRY_DELAYS_MS[0]);
      await h.worker.drain();

      expect(await reset(token)).toBe(422);
      expect(mailTo(email)).toHaveLength(1);
      expect(await openLinks(staff.id)).toBe(0);
      expect(await deliveries(staff.id, "status = 'pending' or needs_follow_up")).toBe(0);
      expect(
        await deliveries(staff.id, "kind = 'identity.passwordReset' and status = 'cancelled'"),
      ).toBe(1);
    },
  );

  it('ends a reset still queued when an earlier link is used', async () => {
    const { email, staff, hold, token } = await heldReset('earlier');
    hold.confirm();
    await sending;
    await forgot(email);

    expect(await reset(token)).toBe(200);
    await h.worker.drain();

    expect(mailTo(email)).toHaveLength(1);
    expect(await openLinks(staff.id)).toBe(0);
  });

  it('ends an earlier link before the next one goes out', async () => {
    const { email, staff, hold, token } = await heldReset('replaced');
    hold.confirm();
    await sending;
    await forgot(email);
    await holdSend();

    expect(await reset(token)).toBe(422);
    expect(await openLinks(staff.id)).toBe(1);
    expect(await reset(h.mailer.tokenFor(email))).toBe(200);
  });

  it('sends once more after a crash while sending, and not before the lease ends', async () => {
    const { email, staff, token } = await heldReset('crash');
    // Nothing ever hears back from this send, as when the process dies.
    held = null;
    sending = Promise.resolve();

    expect(await h.worker.drain()).toBe(0);
    h.clock.advance(SLOW_WORK_LEASE_MS - 1);
    expect(await h.worker.drain()).toBe(0);
    expect(mailTo(email)).toHaveLength(1);
    h.clock.advance(1);
    expect(await h.worker.drain()).toBe(1);

    expect(mailTo(email)).toHaveLength(2);
    expect(await deliveries(staff.id, "status = 'sent' and attempts = 2")).toBe(1);
    expect(await openLinks(staff.id)).toBe(1);
    expect(await reset(token)).toBe(422);
    expect(await reset(h.mailer.tokenFor(email))).toBe(200);
  });

  it.each(['confirmed', 'failed'])(
    'ignores a send that is %s after another worker took over',
    async (answer) => {
      const { email, staff, hold: late } = await heldReset(`late-${answer}`);
      const lateSend = sending;
      h.clock.advance(SLOW_WORK_LEASE_MS);
      const second = await holdSend();
      expect(mailTo(email)).toHaveLength(2);

      if (answer === 'confirmed') late.confirm();
      else late.fail();
      await lateSend;
      // The second attempt is still the one that counts, its link still works, and its event
      // is still due again should that worker crash too.
      expect(await h.count('outbox_events where processed_at is null')).toBe(1);
      expect(await deliveries(staff.id, "status = 'pending' and attempts = 2")).toBe(1);
      expect(await openLinks(staff.id)).toBe(1);
      second.confirm();
      await sending;

      expect(await deliveries(staff.id, "status = 'sent' and attempts = 2")).toBe(1);
      expect(await h.count('outbox_events where processed_at is null')).toBe(0);
      expect(await reset(h.mailer.tokenFor(email))).toBe(200);
    },
  );

  it('ends the link of a failed send, and sends a new one after the usual wait', async () => {
    const { email, staff, hold, token } = await heldReset('failed');
    hold.fail();
    await sending;

    expect(await openLinks(staff.id)).toBe(0);
    expect(await reset(token)).toBe(422);
    expect(await deliveries(staff.id, "status = 'pending' and attempts = 1")).toBe(1);
    expect(await h.worker.drain()).toBe(0);
    h.clock.advance(RETRY_DELAYS_MS[0]);
    await h.worker.drain();

    expect(await deliveries(staff.id, "status = 'sent' and attempts = 2")).toBe(1);
    expect(await openLinks(staff.id)).toBe(1);
    expect(await reset(h.mailer.tokenFor(email))).toBe(200);
  });

  it('keeps a password set with a link whose send then fails', async () => {
    const { email, staff, hold, token } = await heldReset('arrived');
    expect(await reset(token)).toBe(200);
    hold.fail();
    await sending;
    h.clock.advance(RETRY_DELAYS_MS[0]);
    await h.worker.drain();

    await h.login(email, NEW_PASSWORD);
    expect(mailTo(email)).toHaveLength(1);
    expect(await openLinks(staff.id)).toBe(0);
  });

  it('finishes the send in progress on shutdown and leaves the rest queued', async () => {
    const own = await createHarness(open);
    const owner = await own.agency('shutdown');
    await own.invite(owner, 'one@shutdown.test', ['scheduler']);
    own.clock.advance(1);
    await own.invite(owner, 'two@shutdown.test', ['scheduler']);
    const hold = own.mailer.holdNext();
    try {
      own.worker.start(1);
      await hold.started;
      let stopped = false;
      const stopping = own.worker.stop().then(() => (stopped = true));
      // Real queries give a stop that does not wait every chance to finish first.
      expect(await own.count('outbox_events where processed_at is null')).toBe(2);
      expect(stopped).toBe(false);
      hold.confirm();
      await stopping;

      expect(own.mailer.sent.map((mail) => mail.to)).toEqual(['one@shutdown.test']);
      expect(await own.count("email_deliveries where status = 'sent'")).toBe(1);
      expect(await own.count('outbox_events where processed_at is null')).toBe(1);
    } finally {
      hold.confirm();
      await own.worker.stop();
      await own.close();
    }
  });

  it.runIf(concurrent)('leaves one working link after many requests at once', async () => {
    const { email, staff, hold } = await heldReset('many');
    const requests = await Promise.all(Array.from({ length: 6 }, () => forgot(email)));
    expect(requests.map((response) => response.statusCode)).toEqual(Array(6).fill(200));
    // Requests, workers and the late answer all at once.
    hold.confirm();
    await Promise.all([
      sending,
      h.worker.drain(),
      forgot(email),
      h.worker.drain(),
      forgot(email),
      h.worker.drain(),
    ]);
    await h.worker.drain();

    expect(await openLinks(staff.id)).toBe(1);
    expect(await deliveries(staff.id, "status = 'pending'")).toBe(0);
    const tokens = mailTo(email).map((mail) => mail.text.match(/#token=([\w-]+)/)?.[1] ?? '');
    const results: number[] = [];
    for (const token of tokens) results.push(await reset(token));
    expect(results.filter((status) => status === 200)).toHaveLength(1);
    // Using it left nothing behind that could be used later.
    expect(await openLinks(staff.id)).toBe(0);
  });

  it('gives up on a real server that never finishes, and tries again later', async () => {
    const server = await smtpServer(drip);
    const smtp = server.mailer(300);
    const owner = await h.agency('real');
    const email = 'x@real.test';
    const { id } = (await h.invite(owner, email, ['scheduler'])).json().data;
    const send = vi.spyOn(h.mailer, 'send').mockImplementation((mail) => smtp.send(mail));
    try {
      await h.worker.drain();
    } finally {
      send.mockRestore();
      await server.close();
    }
    expect(
      await deliveries(id, "status = 'pending' and attempts = 1 and last_error = 'MAIL_TIMEOUT'"),
    ).toBe(1);
    expect(await openLinks(id)).toBe(0);

    h.clock.advance(RETRY_DELAYS_MS[0]);
    await h.worker.drain();
    expect(mailTo(email)).toHaveLength(1);
    expect(await openLinks(id)).toBe(1);
  });
});

describe.each(engines)('a slow mail server and sign-in codes on $engine', ({ open }) => {
  let h: Harness;
  let held: HeldSend;
  let sending: Promise<unknown>;
  const email = 'owner@codes.test';

  const login = async () =>
    (await h.post('/api/v1/auth/login', { email, password: PASSWORD })).json().data
      .challenge as string;
  const resend = (challenge: string) => h.post('/api/v1/auth/login/code/resend', { challenge });
  const enter = async (challenge: string, code: string) =>
    (await h.post('/api/v1/auth/login/code', { challenge, code })).statusCode;
  const mailed = () => /(\d{6})/.exec(h.mailer.sent.at(-1)?.subject ?? '')?.[1] ?? '';
  const wrongOf = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  const holdSend = async () => {
    held = h.mailer.holdNext();
    sending = h.worker.drain();
    await held.started;
  };

  beforeAll(async () => {
    h = await createHarness(open, {}, undefined, { emailLoginCodes: true });
    await h.identity.provisioning.createAgency({
      agencyName: 'Codes',
      ownerName: 'Owner',
      ownerEmail: email,
      password: PASSWORD,
    });
  });

  afterEach(async () => {
    held.confirm();
    await sending;
    await h.worker.drain();
    await h.context.current().execute(sql`delete from login_codes`);
  });

  afterAll(async () => {
    await h.close();
  });

  it('accepts a code that arrives before the server has confirmed it', async () => {
    const challenge = await login();
    await holdSend();
    expect(await enter(challenge, mailed())).toBe(200);
    // A send reported as failed must not bring the finished sign-in back.
    held.fail();
    await sending;
    h.clock.advance(RETRY_DELAYS_MS[0]);
    const { length } = h.mailer.sent;
    await h.worker.drain();
    expect(h.mailer.sent).toHaveLength(length);
  });

  it('answers a new sign-in at once, and ends the earlier one', async () => {
    const first = await login();
    await holdSend();
    const firstCode = mailed();

    const second = await login();
    expect(await enter(first, firstCode)).toBe(401);
    held.confirm();
    await sending;
    await h.worker.drain();
    expect(await enter(second, mailed())).toBe(200);
  });

  it('answers a resend at once, and still counts wrong codes across both', async () => {
    const challenge = await login();
    await holdSend();
    const first = mailed();
    for (let i = 0; i < 3; i += 1) expect(await enter(challenge, wrongOf(first))).toBe(401);

    expect((await resend(challenge)).statusCode).toBe(200);
    held.confirm();
    await sending;
    await h.worker.drain();
    const second = mailed();
    // The fourth and fifth wrong tries, so the right code comes too late.
    for (let i = 0; i < 2; i += 1) expect(await enter(challenge, wrongOf(second))).toBe(401);
    expect(await enter(challenge, second)).toBe(401);
    expect((await resend(challenge)).statusCode).toBe(401);
  });
});
