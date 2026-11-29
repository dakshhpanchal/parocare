import type { FastifyInstance } from 'fastify';
import pino from 'pino';

import { buildApp } from './app.js';
import { createDatabase, type DatabaseClient } from './database/client.js';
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
): Promise<FastifyInstance> {
  const sink = pino({
    level: env.LOG_LEVEL,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
  });
  const users = createUserModule({
    database: database.db,
    passwords: new BcryptPasswordHasher(env.BCRYPT_ROUNDS),
    clock: new SystemClock(),
    ids: new SystemIdGenerator(),
    logger: new PinoLogger(sink),
  });
  const tokens = new JwtTokenVerifier(secretKey(env.JWT_SECRET));

  return buildApp({
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    corsOrigins: parseCorsOrigins(env.CORS_ORIGINS),
    rateLimitMax: env.RATE_LIMIT_MAX,
    trustProxy: env.TRUST_PROXY === 'true',
    users,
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
}

export function createAppDatabase(env: Env): DatabaseClient {
  return createDatabase(env);
}

export { loadEnv };
