export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_BODY_BYTES = 64 * 1024;
/** Wrong passwords in a row before a lock, and its length. Approved 30 December 2026. */
export const LOGIN_LOCK = { failures: 5, minutes: 15 } as const;
/**
 * After this many wrong sign-in codes on one account in this many minutes, no new code is
 * issued until the window passes. Not the password lock, which wrong codes never touch.
 */
export const LOGIN_CODE_LIMIT = { wrong: 10, minutes: 15 } as const;
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers["x-support-session-id"]',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'req.body.password',
  'req.body.token',
  'password',
  'passwordHash',
  'refreshToken',
  'SMTP_PASSWORD',
  'accessToken',
] as const;
export const IDEMPOTENCY_KEY_PATTERN = /^[\w-]{8,128}$/;
export const OUTBOX_POLL_INTERVAL_MS = 2_000;
export const REQUEST_ID_PATTERN = /^[\w-]{1,100}$/;
