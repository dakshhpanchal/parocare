import { Writable } from 'node:stream';

import Fastify from 'fastify';
import pino from 'pino';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { requestLogOptions } from '../src/app.js';
import { ConflictError, DomainError } from '../src/shared/errors/domain-error.js';
import { serializeError } from '../src/shared/logging/error-serializer.js';
import { PinoLogger } from '../src/shared/logging/pino-logger.js';
import { createHarness, PASSWORD } from './harness.js';

it('logs route templates without staff search terms or path identifiers', async () => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  const app = Fastify({ logger: { ...requestLogOptions('info'), stream } });
  app.get('/identity/accounts/:id', () => ({ ok: true }));
  try {
    await app.inject('/identity/accounts/private-id?q=hidden-name%40example.test');
    const logs = lines.join('');
    expect(logs).toContain('/identity/accounts/:id');
    expect(logs).toContain('"remoteAddress":"127.0.0.1"');
    expect(logs).not.toContain('hidden-name');
    expect(logs).not.toContain('private-id');
  } finally {
    await app.close();
  }
});

it('keeps search terms out of every log the running API writes, including failures', async () => {
  const lines: string[] = [];
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  const h = await createHarness(undefined, { logStream });
  try {
    const owner = await h.agency('logging');
    await h.identity.provisioning.createOperator({
      email: 'operator@logging.test',
      name: 'Operator',
      password: PASSWORD,
    });
    const login = await h.operatorLogin('operator@logging.test');
    const operator = { authorization: `Bearer ${login.json().data.accessToken as string}` };
    const started = await h.post(
      `/api/platform/v1/agencies/${owner.tenantId}/support-sessions`,
      { justification: 'Customer requested assistance' },
      { headers: operator },
    );
    const support = { ...operator, 'x-support-session-id': started.json().data.id as string };
    const term = 'hidden-name%40example.test';
    lines.length = 0;
    // PostgreSQL rejects the null character, which stands in for any failed query.
    for (const [url, headers, status] of [
      [`/api/v1/identity/accounts?q=${term}`, owner.headers, 200],
      [`/api/v1/caregivers?q=${term}`, owner.headers, 200],
      [`/api/v1/identity/accounts?q=${term}&page=none`, owner.headers, 422],
      [`/api/v1/identity/accounts?q=${term}`, {}, 401],
      [`/api/v1/missing/hidden-name?q=${term}`, owner.headers, 404],
      [`/api/v1/%zz/hidden-name?q=${term}`, owner.headers, 400],
      [`/api/v1/identity/accounts?q=${term}`, support, 200],
      [`/api/platform/v1/agencies?search=${term}`, operator, 200],
      [`/api/platform/v1/agencies?search=${term}`, support, 403],
      [`/api/v1/identity/accounts?q=${term}%00`, owner.headers, 500],
      [`/api/v1/caregivers?q=${term}%00`, owner.headers, 500],
    ] as const) {
      const response = await h.app.inject({ url, headers });
      expect(response.statusCode, url).toBe(status);
    }
    const logs = lines.join('');
    expect(logs).not.toContain('hidden-name');
    // The failures stay diagnosable.
    const failures = lines
      .map((line) => JSON.parse(line))
      .filter((line) => line.msg === 'unhandled error');
    expect(failures).toHaveLength(2);
    for (const { err } of failures) {
      expect(err.message).toMatch(/^Failed query: select /);
      expect(err.stack).toContain('\n    at ');
      expect(err.cause.code).toBe('22021');
    }
  } finally {
    await h.close();
  }
});

it('logs a thrown value without its contents, and an error as its code and place', () => {
  for (const thrown of [null, undefined, 'hidden-name']) {
    expect(JSON.stringify(serializeError(thrown))).not.toContain('hidden-name');
  }
  const cause = Object.assign(new Error('refused by hidden-name'), { code: 'ECONNREFUSED' });
  // Several lines, one of them written like a place in the code.
  const error = new TypeError('hidden-name\n    at hidden-name (/a.ts:1:1)\nhidden-name', {
    cause,
  });
  // Nodemailer adds the server's reply to the message after the stack was made.
  const extended = new Error('hidden-name was rejected');
  extended.message += ': 550 hidden-name';
  for (const logged of [serializeError(error), serializeError(extended)]) {
    expect(JSON.stringify(logged)).not.toContain('hidden-name');
    expect(logged.stack).toMatch(/^\n {4}at .*request-logging\.test\.ts:\d+:\d+/);
  }
  expect(serializeError(error)).toMatchObject({
    type: 'TypeError',
    message: 'NETWORK_CONNECTION_REFUSED',
    cause: { type: 'Error', code: 'ECONNREFUSED' },
  });
  // Causes in a circle end.
  cause.cause = error;
  expect(JSON.stringify(serializeError(error))).not.toContain('hidden-name');
});

it('keeps errors safe in what services log, outside a request', () => {
  const lines: string[] = [];
  const logger = new PinoLogger(pino({}, { write: (line: string) => void lines.push(line) }));
  const error = Object.assign(new Error('hidden-name'), { detail: 'hidden-name' });
  logger.error('failed', { err: error, requestId: 'trace-1' });
  logger.info('failed', { err: error });
  expect(lines).toHaveLength(2);
  expect(lines.join('')).not.toContain('hidden-name');
  expect(JSON.parse(lines[0] ?? '')).toMatchObject({
    msg: 'failed',
    requestId: 'trace-1',
    err: { type: 'Error', message: 'UNEXPECTED' },
  });
});

it('logs every kind of failed request by its code, never by its text', async () => {
  const lines: string[] = [];
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  const h = await createHarness(undefined, { logStream });
  const secret = 'hidden-name';
  const routes: Record<string, () => unknown> = {
    refused: () => {
      throw new ConflictError('OFFER_EXISTS', `${secret} already has an offer`);
    },
    broken: () => {
      throw new DomainError('UPSTREAM_FAILED', 502, `${secret} was not answered`, {
        cause: new Error(secret),
      });
    },
    unexpected: () => {
      throw new TypeError(`Cannot read ${secret}`);
    },
    thrown: () => {
      throw secret;
    },
    named: () => {
      throw Object.assign(new Error(secret), { method: secret });
    },
  };
  for (const [name, handler] of Object.entries(routes)) {
    h.app.get(`/test/${name}/:id`, { config: { public: true } }, handler);
  }
  h.app.get(
    '/test/serialized/:id',
    {
      config: { public: true },
      schema: { response: { 200: z.object({ people: z.array(z.object({ name: z.number() })) }) } },
    },
    () => ({ people: [{ name: secret }] }) as never,
  );
  h.app.get('/test/twice/:id', { config: { public: true } }, (_request, reply) => {
    void reply.send('one');
    void reply.send('two');
  });
  h.app.post('/test/body', { config: { public: true } }, () => 'ok');
  const get = (name: string) =>
    h.app.inject({
      url: `/test/${name}/${secret}?q=${secret}`,
      headers: { 'x-request-id': `trace-${name}` },
    });
  const lineFor = (name: string, msg: string) =>
    lines
      .map((line) => JSON.parse(line))
      .find((line) => line.reqId === `trace-${name}` && line.msg === msg);
  try {
    const refused = await get('refused');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toEqual({
      code: 'OFFER_EXISTS',
      message: `${secret} already has an offer`,
    });
    expect(lineFor('refused', 'request refused')).toMatchObject({
      level: 30,
      code: 'OFFER_EXISTS',
      statusCode: 409,
      method: 'GET',
      route: '/test/refused/:id',
    });

    expect((await get('broken')).statusCode).toBe(502);
    expect(lineFor('broken', 'request failed')).toMatchObject({
      level: 50,
      code: 'UPSTREAM_FAILED',
      statusCode: 502,
      err: { type: 'DomainError', message: 'APP_UPSTREAM_FAILED', cause: { type: 'Error' } },
    });

    for (const name of ['unexpected', 'thrown', 'named']) {
      const response = await get(name);
      expect(response.statusCode, name).toBe(500);
      expect(response.body, name).not.toContain(secret);
      expect(lineFor(name, 'unhandled error'), name).toMatchObject({
        level: 50,
        route: `/test/${name}/:id`,
      });
    }
    expect(lineFor('unexpected', 'unhandled error').err).toMatchObject({
      type: 'TypeError',
      stack: expect.stringContaining('request-logging.test.ts'),
    });

    expect((await get('serialized')).statusCode).toBe(500);
    expect(lineFor('serialized', 'response serialization failed')).toMatchObject({
      level: 50,
      route: '/test/serialized/:id',
      problems: [{ code: 'invalid_type', path: 'people.0.name' }],
    });

    await get('twice');
    const body = await h.app.inject({
      method: 'POST',
      url: '/test/body',
      headers: { 'content-type': 'application/json' },
      payload: `{"name": ${secret}`,
    });
    expect(body.statusCode).toBe(400);

    const logs = lines.join('');
    expect(logs).not.toContain(secret);
    expect(logs).toContain('FST_ERR_REP_ALREADY_SENT');
    expect(logs).toContain('"remoteAddress":"127.0.0.1"');
  } finally {
    await h.close();
  }
});
