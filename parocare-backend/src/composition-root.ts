import type { FastifyInstance } from 'fastify';
import pino from 'pino';

import { buildApp } from './app.js';
import { loadEnv, parseCorsOrigins, type Env } from './config/env.js';
import { createDatabase, type DatabaseClient } from './database/client.js';
import { DrizzleAuditLog } from './database/drizzle-audit-log.js';
import { DrizzleIdempotencyStore } from './database/drizzle-idempotency-store.js';
import { DrizzleOutbox } from './database/drizzle-outbox.js';
import { DatabaseContext } from './database/transaction.js';
import { createIdentityModule } from './modules/identity/identity.module.js';
import { BcryptPasswordHasher } from './shared/auth/bcrypt-password-hasher.js';
import { JwtAccessTokens } from './shared/auth/jwt-token.js';
import { SystemClock } from './shared/clock/clock.js';
import { createIdempotent } from './shared/http/idempotent.js';
import { IdempotencyService } from './shared/idempotency/idempotency.js';
import { SystemIdGenerator } from './shared/ids/id-generator.js';
import type { Logger } from './shared/logging/logger.js';
import { PinoLogger } from './shared/logging/pino-logger.js';
import { FileMailer, LogMailer, UnconfiguredMailer } from './shared/mail/dev-mailers.js';
import type { Mailer } from './shared/mail/mailer.js';
import { OutboxWorker } from './shared/outbox/outbox-worker.js';
import { REDACT_PATHS } from './config/constants.js';

function createMailer(env: Env, logger: Logger): Mailer {
  if (env.NODE_ENV === 'production') {
    return new UnconfiguredMailer();
  }
  return env.MAIL_OUTBOX_DIR ? new FileMailer(env.MAIL_OUTBOX_DIR) : new LogMailer(logger);
}

/** Everything behind the HTTP layer, shared by the server and command line scripts. */
export function createRuntime(env: Env, database: DatabaseClient) {
  const sink = pino({
    level: env.LOG_LEVEL,
    redact: { paths: [...REDACT_PATHS], censor: '[redacted]' },
  });
  const clock = new SystemClock();
  const ids = new SystemIdGenerator();
  const logger = new PinoLogger(sink);
  const context = new DatabaseContext(database.db);
  const outbox = new DrizzleOutbox(context, ids);
  const identity = createIdentityModule({
    database: context,
    passwords: new BcryptPasswordHasher(env.BCRYPT_ROUNDS),
    accessTokens: new JwtAccessTokens(env.JWT_SECRET, env.JWT_EXPIRES_IN),
    mailer: createMailer(env, logger),
    clock,
    ids,
    logger,
    audit: new DrizzleAuditLog(context, ids),
    outbox,
    webAppUrl: env.WEB_APP_URL,
  });
  // Modules add their event handlers here.
  const outboxWorker = new OutboxWorker(outbox, identity.outboxHandlers, context, clock, logger);
  const idempotency = new IdempotencyService(new DrizzleIdempotencyStore(context), context, clock);
  return { identity, outboxWorker, idempotency };
}

export async function buildProductionApp(
  env: Env,
  database: DatabaseClient,
): Promise<{ app: FastifyInstance; outboxWorker: OutboxWorker }> {
  const { identity, outboxWorker, idempotency } = createRuntime(env, database);
  const app = await buildApp({
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    corsOrigins: parseCorsOrigins(env.CORS_ORIGINS),
    rateLimitMax: env.RATE_LIMIT_MAX,
    authAttemptsPerMinute: env.AUTH_RATE_LIMIT_MAX,
    trustProxy: env.TRUST_PROXY === 'true',
    identity,
    idempotent: createIdempotent(idempotency, env.JWT_SECRET),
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
