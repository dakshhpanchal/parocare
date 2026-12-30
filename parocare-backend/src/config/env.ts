import { z } from 'zod';

import { LOGIN_LOCK } from './constants.js';

function optionalText() {
  return z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined);
}

/** Blank counts as unset here too. */
function countOr(fallback: number, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  return optionalText()
    .transform((value) => (value === undefined ? fallback : Number(value)))
    .pipe(z.number().int().min(min).max(max));
}

const databaseEnvSchema = z.object({
  DATABASE_URL: z
    .string()
    .regex(/^postgres(?:ql)?:\/\/\S+$/, 'DATABASE_URL must be a postgres URL'),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
  DB_IDLE_TIMEOUT_SECONDS: z.coerce.number().int().min(1).default(20),
  DB_CONNECT_TIMEOUT_SECONDS: z.coerce.number().int().min(1).default(10),
});

const serverEnvSchema = databaseEnvSchema.extend({
  /** Development when unset, but see LOGIN_CODE_DEMO. */
  NODE_ENV: z.enum(['development', 'test', 'production']).optional(),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN: z.string().min(1).default('15m'),
  /** Where invitation and reset links point. */
  WEB_APP_URL: z.url().default('http://localhost:3001'),
  /** Development only: write mail to this folder instead of the log. */
  MAIL_OUTBOX_DIR: z.string().optional(),
  SMTP_HOST: z.string().min(1).default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
  /** Blank counts as unset, so the example file can list them. */
  SMTP_USER: optionalText(),
  SMTP_PASSWORD: optionalText(),
  MAIL_FROM: optionalText(),
  /** Parocare staff address told of each demo request from the website. Blank: no email. */
  DEMO_REQUEST_NOTIFY_EMAIL: optionalText().pipe(z.email().optional()),
  /**
   * Local demos only: show sign-in codes on screen instead of emailing them.
   * Needs NODE_ENV set to development or test, so a server that forgets NODE_ENV refuses it too.
   */
  LOGIN_CODE_DEMO: z.enum(['true', 'false']).default('false'),
  /**
   * Wrong passwords in a row before an account or operator is locked, and for how long.
   * The defaults are the approved policy (documentation/DECISIONS.md). A server may be stricter;
   * the API refuses to start with anything weaker.
   */
  LOGIN_LOCK_FAILURES: countOr(LOGIN_LOCK.failures, { max: LOGIN_LOCK.failures }),
  LOGIN_LOCK_MINUTES: countOr(LOGIN_LOCK.minutes, { min: LOGIN_LOCK.minutes }),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
  CORS_ORIGINS: z.string().default(''),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(100),
  BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
});

const envSchema = serverEnvSchema
  .refine(
    ({ LOGIN_CODE_DEMO, NODE_ENV }) =>
      LOGIN_CODE_DEMO === 'false' || NODE_ENV === 'development' || NODE_ENV === 'test',
    {
      path: ['LOGIN_CODE_DEMO'],
      message: 'can be true only when NODE_ENV is set to development or test',
    },
  )
  .transform((env) => ({ ...env, NODE_ENV: env.NODE_ENV ?? ('development' as const) }));

export type Env = z.infer<typeof envSchema>;
export type DatabaseEnv = z.infer<typeof databaseEnvSchema>;

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
    .join('; ');
}

export function loadDatabaseEnv(source: NodeJS.ProcessEnv = process.env): DatabaseEnv {
  const parsed = databaseEnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${formatIssues(parsed.error)}`);
  }
  return parsed.data;
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${formatIssues(parsed.error)}`);
  }
  return parsed.data;
}

const provisionEnvSchema = z.object({
  OWNER_PASSWORD: z.string().min(12).optional(),
  OPERATOR_PASSWORD: z.string().min(12).optional(),
  SEED_PASSWORD: z.string().min(12).optional(),
});

/** Passwords for the provisioning script, kept out of command arguments. */
export function loadProvisionEnv(source: NodeJS.ProcessEnv = process.env) {
  const parsed = provisionEnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${formatIssues(parsed.error)}`);
  }
  return parsed.data;
}

export function loginLockPolicy(env: Env): { failures: number; minutes: number } {
  return { failures: env.LOGIN_LOCK_FAILURES, minutes: env.LOGIN_LOCK_MINUTES };
}

export function parseCorsOrigins(value: string): string[] {
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}
