import { createServer, type AddressInfo, type Server } from 'node:net';
import { Writable } from 'node:stream';

import { drizzle } from 'drizzle-orm/postgres-js';
import { sql } from 'drizzle-orm';
import { createTransport, type SendMailOptions } from 'nodemailer';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { RETRY_DELAYS_MS } from '../src/modules/notifications/domain/delivery.js';
import { ConflictError } from '../src/shared/errors/domain-error.js';
import { ERROR_CODE_PATTERN, errorCode } from '../src/shared/logging/error-code.js';
import { serializeError } from '../src/shared/logging/error-serializer.js';
import { UnconfiguredMailer } from '../src/shared/mail/dev-mailers.js';
import { RecordingLogger } from './fakes.js';
import { createHarness, engines, type Harness, type SignedIn } from './harness.js';
import { CONTACT } from './samples.js';

const NAME = 'Zelda Plantedname';
const MAILBOX = 'zelda.planted';
const EMAIL = `${MAILBOX}@private.test`;
const PHONE = '604-555-0199';

/**
 * A mail server on this machine that accepts everything except the commands given a reply here.
 * Replies may quote what the client sent, as real servers do.
 */
async function smtpServer() {
  const refuse: Record<string, (line: string) => string> = {};
  const lines: string[] = [];
  let greeting = '220 ready';
  const server: Server = createServer((socket) => {
    let inMessage = false;
    let pending = '';
    socket.on('error', () => undefined);
    if (greeting) socket.write(`${greeting}\r\n`);
    socket.on('data', (chunk) => {
      pending += chunk.toString();
      const parts = pending.split('\r\n');
      pending = parts.pop() ?? '';
      for (const line of parts) {
        lines.push(line);
        const verb = inMessage ? (line === '.' ? '.' : '') : (line.split(/[ :]/)[0] ?? '');
        if (!verb) continue;
        const refusal = refuse[verb]?.(line);
        if (refusal === 'HANG UP') {
          socket.destroy();
          return;
        }
        inMessage = verb === 'DATA' && !refusal;
        const usual =
          { EHLO: '250-local\r\n250 AUTH PLAIN', AUTH: '235 ok', DATA: '354 go on' }[verb] ??
          '250 ok';
        socket.write(`${refusal ?? usual}\r\n`);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    refuse,
    lines,
    greet: (text: string) => void (greeting = text),
    reset() {
      for (const verb of Object.keys(refuse)) delete refuse[verb];
      greeting = '220 ready';
      lines.length = 0;
    },
    send: (mail: SendMailOptions, options: object = {}) =>
      createTransport({ host: '127.0.0.1', port, ignoreTLS: true, ...options }).sendMail({
        from: 'Parocare <sender@parocare.test>',
        ...mail,
      }),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

type SmtpServer = Awaited<ReturnType<typeof smtpServer>>;

const caught = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => {
      throw new Error('Expected a failure');
    },
    (error: unknown) => error,
  );

/** Whatever a log or a stored error may hold, none of these. */
function expectPrivate(text: string, secrets: readonly string[]) {
  for (const secret of secrets) {
    expect(text.toLowerCase()).not.toContain(secret.toLowerCase());
  }
  // Every token hash is 64 hexadecimal digits.
  expect(text).not.toMatch(/[0-9a-f]{64}/i);
}

describe.each(engines)('privacy of failures on $engine', ({ open }) => {
  let h: Harness;
  let smtp: SmtpServer;
  const logger = new RecordingLogger();
  const requests: string[] = [];
  /** The plain text of every mail that was attempted, with its one-time link. */
  const mails: string[] = [];

  const rows = async (query: string): Promise<Array<Record<string, unknown>>> => {
    const result: unknown = await h.context.current().execute(sql.raw(query));
    return Array.isArray(result) ? result : (result as { rows: [] }).rows;
  };
  const storedErrors = async () =>
    (
      await rows(`SELECT last_error FROM email_deliveries WHERE last_error IS NOT NULL
        UNION ALL SELECT last_error FROM outbox_events WHERE last_error IS NOT NULL`)
    ).map((row) => String(row.last_error));
  const logs = () => JSON.stringify(logger.entries) + requests.join('');

  /** Lets every wait pass, for deliveries and for the outbox events behind them. */
  const exhaust = async (check?: () => Promise<void>) => {
    for (const delay of [0, ...RETRY_DELAYS_MS, ...Array<number>(10).fill(60 * 60_000)]) {
      h.clock.advance(delay);
      await h.worker.drain();
      await check?.();
    }
  };

  const secrets = () => [
    NAME,
    'Plantedname',
    MAILBOX,
    PHONE,
    'has not received an email',
    'Failed query',
    ...mails.flatMap((text) => /#token=([\w-]+)/.exec(text)?.[1] ?? []),
  ];

  beforeAll(async () => {
    smtp = await smtpServer();
    const logStream = new Writable({
      write(chunk: Buffer, _encoding, done) {
        requests.push(chunk.toString());
        done();
      },
    });
    h = await createHarness(open, { logStream }, logger);
    h.mailer.send = async (mail) => {
      mails.push(mail.text);
      await smtp.send(mail);
    };
    // What PostgreSQL says when it refuses a row can quote the whole row.
    await h.exec(`
      CREATE FUNCTION refuse_row() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'refused %', row_to_json(NEW) USING DETAIL = row_to_json(NEW)::text;
      END $$;`);
  });

  beforeEach(async () => {
    await h.worker.drain();
    smtp.reset();
    logger.entries.length = 0;
    requests.length = 0;
    mails.length = 0;
    await h.exec('DELETE FROM email_deliveries; DELETE FROM outbox_events;');
  });

  afterAll(async () => {
    await h.close();
    await smtp.close();
  });

  const invite = (actor: SignedIn, label: string) =>
    h.post(
      '/api/v1/identity/accounts',
      { email: `${MAILBOX}@${label}.test`, name: NAME, roles: ['scheduler'] },
      { headers: actor.headers },
    );

  it('keeps an address a mail server quotes out of logs and stored errors, on every attempt', async () => {
    const owner = await h.agency('smtprefuses');
    smtp.refuse.RCPT = (line) => `550 5.1.1 ${line}: ${NAME} (${PHONE}) is not known here`;
    const invited = await invite(owner, 'smtprefuses');
    expect(invited.statusCode).toBe(201);

    await exhaust(async () => {
      expectPrivate(logs() + JSON.stringify(await storedErrors()), secrets());
      for (const error of await storedErrors()) {
        expect(error).toMatch(ERROR_CODE_PATTERN);
      }
    });

    // The refusal really quoted it.
    expect(smtp.lines.some((line) => line.includes(MAILBOX))).toBe(true);
    expect(mails[0]).toContain('#token=');
    const [delivery, ...others] = await rows(
      `SELECT id, status, attempts, last_error, needs_follow_up FROM email_deliveries
       WHERE user_id = '${invited.json().data.id}'`,
    );
    expect(others).toEqual([]);
    expect(delivery).toMatchObject({
      status: 'failed',
      attempts: RETRY_DELAYS_MS.length + 1,
      last_error: 'MAIL_RECIPIENT_REJECTED_550',
      needs_follow_up: true,
    });
    const failures = logger.entries.filter((entry) => entry.fields?.deliveryId === delivery?.id);
    expect(failures.map(({ fields }) => [fields?.attempts, fields?.final])).toEqual([
      [1, false],
      [2, false],
      [3, false],
      [4, false],
      [5, true],
    ]);
    for (const { fields } of failures) {
      expect(fields?.error).toBe('MAIL_RECIPIENT_REJECTED_550');
    }
    expectPrivate(logs(), secrets());
  });

  it('keeps query parameters out when the database refuses a link, then the warning about it', async () => {
    const owner = await h.agency('databaserefuses');
    await h.exec(`
      CREATE TRIGGER refuse_token BEFORE INSERT ON one_time_tokens
        FOR EACH ROW EXECUTE FUNCTION refuse_row();
      CREATE TRIGGER refuse_notification BEFORE INSERT ON notifications
        FOR EACH ROW EXECUTE FUNCTION refuse_row();`);
    try {
      expect((await invite(owner, 'databaserefuses')).statusCode).toBe(201);
      await exhaust(async () => {
        expectPrivate(logs() + JSON.stringify(await storedErrors()), secrets());
        for (const error of await storedErrors()) {
          expect(error).toMatch(ERROR_CODE_PATTERN);
        }
      });
    } finally {
      await h.exec(`DROP TRIGGER refuse_token ON one_time_tokens;
        DROP TRIGGER refuse_notification ON notifications;`);
    }

    // Both kinds of failure happened, and the outbox gave up on the warning to staff.
    const failed = await rows(
      'SELECT id, attempts, last_error FROM outbox_events WHERE failed_at IS NOT NULL',
    );
    expect(failed.length).toBeGreaterThan(0);
    for (const event of failed) {
      expect(event.last_error).toBe('DB_P0001');
      expect(logger.entries).toContainEqual({
        level: 'error',
        message: 'outbox event failed permanently',
        fields: expect.objectContaining({
          eventId: event.id,
          attempts: event.attempts,
          error: 'DB_P0001',
        }),
      });
    }
    const deliveryErrors = logger.entries.filter((entry) => entry.fields?.deliveryId);
    expect(deliveryErrors.length).toBeGreaterThan(0);
    for (const { fields } of deliveryErrors) {
      expect(fields?.error).toBe('DB_P0001');
    }
    expectPrivate(logs(), secrets());
  });

  it('answers with the client’s name, and logs only the code of the rule', async () => {
    const client = 'Margaret Private';
    h.clock.set(new Date('2026-02-01T17:00:00Z'));
    const owner = await h.agency('clientname');
    const send = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
      const response = await h.app.inject({
        method,
        url: `/api/v1${url}`,
        headers: { ...owner.headers, 'x-request-id': 'trace-ep0' },
        ...(payload ? { payload } : {}),
      });
      return { status: response.statusCode, body: response.json() };
    };
    const { data: person } = (
      await send('POST', '/clients', {
        name: client,
        preferredName: null,
        dateOfBirth: null,
        serviceNotes: null,
        status: 'active',
        contact: CONTACT,
        location: {
          label: 'Home',
          addressLine1: '1 Oak',
          addressLine2: null,
          city: 'Vancouver',
          province: 'BC',
          postalCode: 'V6H 1C1',
          accessNotes: null,
        },
      })
    ).body;
    const {
      data: [place],
    } = (await send('GET', `/clients/${person.id}/locations`)).body;
    const needs = await send('PUT', `/clients/${person.id}/requirements`, {
      serviceType: null,
      careNotes: null,
      requiredCredentialTypeIds: [],
      requiredSkills: [],
      excludedCaregiverIds: [],
      version: 0,
      priority: 'EP0',
    });
    expect(needs.status).toBe(200);
    const { data: visit } = (
      await send('POST', '/schedule/visits', {
        clientId: person.id,
        locationId: place.id,
        date: '2026-02-12',
        startMinute: 600,
        endMinute: 660,
        service: 'Personal care',
        instructions: null,
        caregiverId: null,
        overrideReason: null,
      })
    ).body;

    const refused = await send('POST', `/coverage/visits/${visit.id}/move`, {
      date: '2026-02-19',
      startMinute: 600,
      endMinute: 660,
      familyAgreement: 'Daughter agreed by phone',
      version: visit.version,
    });

    expect(refused.status).toBe(422);
    expect(refused.body.error.message).toContain(`${client} is an EP0 client`);
    expect(requests.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({
        level: 30,
        msg: 'request refused',
        reqId: 'trace-ep0',
        code: refused.body.error.code,
        statusCode: 422,
        method: 'POST',
        route: '/api/v1/coverage/visits/:id/move',
      }),
    );
    expectPrivate(logs(), [client, 'Margaret', 'EP0 client', 'Daughter', visit.id]);
  });

  it('names real database errors by their SQLSTATE, inside Drizzle’s error or not', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const database = h.context.current();
    const missing = await caught(database.execute(sql`select ${NAME} from missing_table`));
    expect(errorCode(missing)).toBe('DB_42P01');
    const invalid = await caught(database.execute(sql`select ${NAME}::uuid`));
    expect(errorCode(invalid)).toBe('DB_22P02');
    // The cause quotes the value too.
    expect(errorCode((invalid as Error).cause)).toBe('DB_22P02');
    expect(errorCode(await caught(h.exec(`select '${NAME}'::uuid`)))).toBe('DB_22P02');
    expect(
      errorCode(new Error(`Could not save ${NAME}`, { cause: new Error(id, { cause: invalid }) })),
    ).toBe('DB_22P02');
    for (const error of [invalid, (invalid as Error).cause]) {
      expect(JSON.stringify(serializeError(error))).not.toContain('Plantedname');
    }
  });
});

describe('error codes', () => {
  let smtp: SmtpServer;
  const mail = { to: EMAIL, subject: 'Hello', text: 'Planted body' };
  const quote = (reply: string) => (line: string) => `${reply} ${line} ${NAME}`;

  beforeAll(async () => {
    smtp = await smtpServer();
  });
  afterEach(() => smtp.reset());
  afterAll(() => smtp.close());

  it.each([
    ['the recipient, for good', 'RCPT', '550', 'MAIL_RECIPIENT_REJECTED_550'],
    ['the recipient, for now', 'RCPT', '451', 'MAIL_RECIPIENT_REJECTED_451'],
    ['the sender', 'MAIL', '553', 'MAIL_SENDER_REJECTED_553'],
    ['the login', 'AUTH', '535', 'MAIL_LOGIN_REJECTED_535'],
    ['a message', 'DATA', '554', 'MAIL_MESSAGE_REJECTED_554'],
    ['the message’s contents', '.', '552', 'MAIL_MESSAGE_REJECTED_552'],
  ])('tells apart a mail server that refuses %s', async (_what, verb, reply, code) => {
    smtp.refuse[verb] = quote(reply);
    const auth = { user: 'sender@parocare.test', pass: 'planted-password' };
    const error = await caught(smtp.send(mail, { auth }));
    expect((error as Error).message).toContain('Plantedname');
    expect(errorCode(error)).toBe(code);
    expect(errorCode(new Error('Sending failed', { cause: error }))).toBe(code);
    expect(JSON.stringify(serializeError(error))).not.toMatch(/planted/i);
  });

  it('tells apart the ways a connection fails', async () => {
    smtp.greet('421 too busy');
    expect(errorCode(await caught(smtp.send(mail)))).toBe('MAIL_UNEXPECTED_REPLY_421');
    smtp.greet('');
    expect(errorCode(await caught(smtp.send(mail, { greetingTimeout: 50 })))).toBe('MAIL_TIMEOUT');
    smtp.reset();
    smtp.refuse.EHLO = () => 'HANG UP';
    expect(errorCode(await caught(smtp.send(mail)))).toBe('MAIL_CONNECTION_CLOSED');
    smtp.reset();
    smtp.refuse.STARTTLS = () => '502 no';
    expect(errorCode(await caught(smtp.send(mail, { ignoreTLS: false, requireTLS: true })))).toBe(
      'MAIL_TLS_FAILED_502',
    );
    smtp.reset();
    expect(errorCode(await caught(smtp.send(mail, { secure: true })))).toBe('MAIL_TLS_FAILED');
    expect(errorCode(await caught(smtp.send({ ...mail, to: [] })))).toBe('MAIL_ADDRESS_INVALID');

    const closed = await smtpServer();
    await closed.close();
    expect(errorCode(await caught(closed.send(mail)))).toBe('MAIL_CONNECTION_REFUSED');
    const client = postgres(`postgres://nobody@127.0.0.1:${closed.port}/none`, { max: 1 });
    try {
      const direct = await caught(Promise.resolve(client`select 1`));
      expect(errorCode(direct)).toBe('NETWORK_CONNECTION_REFUSED');
      const query = await caught(drizzle(client).execute(sql`select 1`));
      expect(errorCode(query)).toBe('DB_CONNECTION_REFUSED');
    } finally {
      await client.end({ timeout: 1 });
    }
  });

  it('names the failures that are not a server’s answer', async () => {
    expect(errorCode(await caught(new UnconfiguredMailer().send()))).toBe('MAIL_NOT_CONFIGURED');
    expect(errorCode(new ConflictError('OFFER_EXISTS', `${NAME} already has an offer`))).toBe(
      'APP_OFFER_EXISTS',
    );
    // The shape Nodemailer gives a host name that does not resolve.
    const dns = Object.assign(new Error(`getaddrinfo ${NAME}`), {
      code: 'EDNS',
      originalCode: 'ENOTFOUND',
      command: 'CONN',
    });
    expect(errorCode(dns)).toBe('MAIL_DNS_FAILED');
    // The mailer's own deadline.
    const deadline = Object.assign(new Error(NAME), { code: 'ETIMEDOUT' });
    expect(errorCode(deadline)).toBe('NETWORK_TIMEOUT');
    expect(errorCode(new Error(NAME))).toBe('UNEXPECTED');
    expect(errorCode(new TypeError(NAME))).toBe('UNEXPECTED_TYPE_ERROR');
    expect(errorCode(await caught(Promise.resolve().then(() => JSON.parse(NAME))))).toBe(
      'UNEXPECTED_SYNTAX_ERROR',
    );
  });

  it('never repeats a field that is not what it should be, and never throws', () => {
    const cyclic = new Error(NAME);
    cyclic.cause = new Error(NAME, { cause: cyclic });
    const hostile = Object.defineProperty(new Error(NAME), 'code', {
      get() {
        throw new Error(NAME);
      },
    });
    const endless = (): object => ({
      get cause() {
        return endless();
      },
    });
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const withFields = (fields: object) => Object.assign(new Error(NAME), fields);
    for (const error of [
      null,
      undefined,
      NAME,
      42,
      Symbol(NAME),
      cyclic,
      hostile,
      endless(),
      revoked.proxy,
      new ConflictError(NAME, NAME),
      new ConflictError('A'.repeat(200), NAME),
      withFields({ code: NAME }),
      withFields({ code: 'PLANTEDNAME' }),
      withFields({ code: 'constructor' }),
      withFields({ code: 'EENVELOPE', command: NAME, responseCode: NAME }),
      // Nodemailer reads every leading digit of a reply.
      withFields({ code: 'EENVELOPE', command: 'RCPT TO', responseCode: 6045550199 }),
      withFields({ code: 'ESOCKET', command: 'CONN', originalCode: NAME }),
      new AggregateError([new Error(NAME)], NAME),
    ]) {
      const code = errorCode(error);
      expect(code).toMatch(ERROR_CODE_PATTERN);
      expect(code).not.toMatch(/planted|604/i);
      expect(JSON.stringify(serializeError(error))).not.toContain('Zelda');
    }
  });
});
