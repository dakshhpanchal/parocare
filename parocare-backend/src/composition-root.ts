import type { FastifyInstance } from 'fastify';
import pino from 'pino';

import { buildApp } from './app.js';
import { createDatabase, type DatabaseClient } from './database/client.js';
import { DrizzleAuditLog } from './database/drizzle-audit-log.js';
import { DrizzleIdempotencyStore } from './database/drizzle-idempotency-store.js';
import { DrizzleOutbox } from './database/drizzle-outbox.js';
import { DatabaseContext } from './database/transaction.js';
import { createIdempotent } from './shared/http/idempotent.js';
import { IdempotencyService } from './shared/idempotency/idempotency.js';
import { OutboxWorker, type OutboxHandlers } from './shared/outbox/outbox-worker.js';
import { BcryptPasswordHasher } from './shared/auth/bcrypt-password-hasher.js';
import { JwtTokenVerifier, secretKey } from './shared/auth/jwt-token.js';
import { SystemClock } from './shared/clock/clock.js';
import { SystemIdGenerator } from './shared/ids/id-generator.js';
import { PinoLogger } from './shared/logging/pino-logger.js';
import { loadEnv, parseCorsOrigins, type Env } from './config/env.js';
import { createUserModule } from './modules/users/user.module.js';

const REDACT_PATHS = ['req.headers.authorization', 'req.body.password', 'password', 'passwordHash'];

export async function buildProductionApp(
  env: Env,
  database: DatabaseClient,
): Promise<{ app: FastifyInstance; outboxWorker: OutboxWorker }> {
  const sink = pino({
    level: env.LOG_LEVEL,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
  });
  const clock = new SystemClock();
  const ids = new SystemIdGenerator();
  const logger = new PinoLogger(sink);
  const context = new DatabaseContext(database.db);
  const outbox = new DrizzleOutbox(context, ids);
  // Modules register their event handlers here as they are added.
  const handlers: OutboxHandlers = new Map();
  const outboxWorker = new OutboxWorker(outbox, handlers, context, clock, logger);
  const idempotency = new IdempotencyService(new DrizzleIdempotencyStore(context), context, clock);
  const users = createUserModule({
    database: context,
    passwords: new BcryptPasswordHasher(env.BCRYPT_ROUNDS),
    clock,
    ids,
    logger,
    audit: new DrizzleAuditLog(context, ids),
    outbox,
  });
  const tokens = new JwtTokenVerifier(secretKey(env.JWT_SECRET));

  const app = await buildApp({
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    corsOrigins: parseCorsOrigins(env.CORS_ORIGINS),
    rateLimitMax: env.RATE_LIMIT_MAX,
    trustProxy: env.TRUST_PROXY === 'true',
    users,
    idempotent: createIdempotent(idempotency, env.JWT_SECRET),
    verifyToken: (token) => tokens.verify(token),
    checkDatabase: async () => {
      try {
        await database.ping();
        return true;
      } catch {
        return false;
      }
    },
  });
  return { app, outboxWorker };
}

export function createAppDatabase(env: Env): DatabaseClient {
  return createDatabase(env);
}

export { loadEnv };
