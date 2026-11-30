import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';

import { buildApp } from '../src/app.js';
import { Permission } from '../src/shared/auth/permissions.js';
import { JwtTokenVerifier, secretKey, signAccessToken } from '../src/shared/auth/jwt-token.js';
import { SystemIdGenerator } from '../src/shared/ids/id-generator.js';
import { UserService } from '../src/modules/users/application/user-service.js';
import { UserController } from '../src/modules/users/presentation/user.controller.js';
import {
  actor,
  DirectUnitOfWork,
  FakeClock,
  FakeHasher,
  InMemoryUserRepository,
  NoopLogger,
  RecordingAuditLog,
  RecordingOutbox,
} from './fakes.js';

const secret = secretKey('test-secret-test-secret-test-secret');
const now = new Date('2026-01-31T14:30:00.000Z');

async function createApp(options?: {
  permissions?: readonly string[];
  checkDatabase?: () => Promise<boolean>;
}): Promise<{ app: FastifyInstance; token: string }> {
  const current = actor({ permissions: options?.permissions ?? actor().permissions });
  const app = await buildApp({
    nodeEnv: 'test',
    logLevel: 'info',
    corsOrigins: [],
    rateLimitMax: 1000,
    trustProxy: false,
    users: new UserController(
      new UserService(
        new InMemoryUserRepository(),
        new FakeHasher(),
        new FakeClock(now),
        new SystemIdGenerator(),
        new NoopLogger(),
        new DirectUnitOfWork(),
        new RecordingAuditLog(),
        new RecordingOutbox(),
      ),
    ),
    idempotent: (_request, reply, statusCode, work) => {
      reply.code(statusCode);
      return work();
    },
    verifyToken: (token) => new JwtTokenVerifier(secret).verify(token),
    checkDatabase: options?.checkDatabase ?? (async () => true),
  });
  const token = await signAccessToken(secret, current, '1h');
  return { app, token };
}

describe('HTTP', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it('serves liveness without a token and readiness from the database check', async () => {
    ({ app } = await createApp());

    const health = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-request-id': 'trace-1' },
    });
    expect(health.statusCode).toBe(200);
    expect(health.headers['x-request-id']).toBe('trace-1');
    expect(health.json()).toMatchObject({
      success: true,
      data: { status: 'up' },
      meta: { requestId: 'trace-1' },
    });

    const ready = await app.inject({ method: 'GET', url: '/ready' });
    expect(ready.statusCode).toBe(200);

    await app.close();
    ({ app } = await createApp({ checkDatabase: async () => false }));
    const unavailable = await app.inject({ method: 'GET', url: '/ready' });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json().error.code).toBe('NOT_READY');
  });

  it('requires a bearer token and rejects an invalid body', async () => {
    ({ app } = await createApp());

    const missing = await app.inject({ method: 'GET', url: '/api/v1/users' });
    expect(missing.statusCode).toBe(401);
    expect(missing.json().error.code).toBe('UNAUTHENTICATED');

    const token = await signAccessToken(secret, actor(), '1h');
    const invalid = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { authorization: `Bearer ${token}` },
      payload: { email: 'ada@example.com', name: 'Ada', password: 'short', tenantId: 'nope' },
    });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('creates a user without returning the password', async () => {
    const started = await createApp();
    app = started.app;
    const password = 'correct-horse';

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { authorization: `Bearer ${started.token}` },
      payload: { email: 'Ada@Example.com', name: 'Ada', password },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.data.email).toBe('ada@example.com');
    expect(body.message).toBe('User created');
    expect(JSON.stringify(body)).not.toContain(password);
    expect(body.data.passwordHash).toBeUndefined();
  });

  it('forbids a token that lacks users.create', async () => {
    const started = await createApp({ permissions: [Permission.UsersRead] });
    app = started.app;

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { authorization: `Bearer ${started.token}` },
      payload: { email: 'ada@example.com', name: 'Ada', password: 'correct-horse' },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('FORBIDDEN');
  });

  it('preserves a client error status instead of hiding it as 500', async () => {
    const started = await createApp();
    app = started.app;
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: {
        authorization: `Bearer ${started.token}`,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        email: 'ada@example.com',
        name: 'Ada',
        password: 'x'.repeat(70_000),
      }),
    });
    expect(response.statusCode).toBe(413);
    expect(response.json().error.code).toBe('REQUEST_REJECTED');
  });

  it('returns the error envelope for an unknown route', async () => {
    const started = await createApp();
    app = started.app;
    const response = await app.inject({
      method: 'GET',
      url: '/missing',
      headers: { authorization: `Bearer ${started.token}` },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NOT_FOUND');
  });
});
