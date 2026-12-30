import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

import { LOGIN_CODE_LIMIT } from '../../../config/constants.js';
import type { SecretTokens } from '../../../shared/auth/secret-token.js';
import type { Clock } from '../../../shared/clock/clock.js';
import type { PendingCode, PendingCodeRepository } from '../domain/repositories.js';

export const LOGIN_CODE_MINUTES = 10;
export const LOGIN_CODE_ATTEMPTS = 5;

export type CodeStep = {
  codeRequired: true;
  /** Names this sign-in when the code is sent back. */
  challenge: string;
  /** The address the code went to, partly hidden. */
  sentTo: string;
  /** Only in demo mode: the code itself, shown on screen instead of emailed. */
  demoCode: string | null;
};

export type CodeCheck<T> =
  { outcome: 'ok'; found: T } | { outcome: 'wrong'; left: number } | { outcome: 'invalid' };

/** The rules for a sign-in code, the same for agency accounts and platform operators. */
export class CodeChecker<T extends PendingCode> {
  constructor(
    private readonly codes: PendingCodeRepository<T>,
    private readonly secrets: SecretTokens,
    private readonly clock: Clock,
  ) {}

  /** The sign-in still waiting for a code. Call inside a unit of work. */
  async live(challenge: string): Promise<T | null> {
    const now = this.clock.now();
    const found = await this.codes.findForUpdate(this.secrets.hash(challenge));
    if (!found || found.usedAt) {
      return null;
    }
    if (found.expiresAt <= now || found.attempts >= LOGIN_CODE_ATTEMPTS) {
      await this.codes.markUsed(found.id, now);
      return null;
    }
    return found;
  }

  ownerOf(challenge: string): Promise<string | null> {
    return this.codes.ownerOf(this.secrets.hash(challenge));
  }

  cancelAll(ownerId: string): Promise<void> {
    return this.codes.cancelAll(ownerId, this.clock.now());
  }

  /** Too many wrong codes across recent sign-ins, so signing in again gives no fresh tries. */
  async exhausted(ownerId: string): Promise<boolean> {
    const since = new Date(this.clock.now().getTime() - LOGIN_CODE_LIMIT.minutes * 60_000);
    return (await this.codes.wrongSince(ownerId, since)) >= LOGIN_CODE_LIMIT.wrong;
  }

  /** Call inside a unit of work; a wrong code still counts when the work commits. */
  async check(challenge: string, code: string): Promise<CodeCheck<T>> {
    const found = await this.live(challenge);
    if (!found?.codeHash) {
      return { outcome: 'invalid' };
    }
    const expected = Buffer.from(found.codeHash, 'hex');
    const given = Buffer.from(hashCode(found.id, code.trim()), 'hex');
    if (!timingSafeEqual(expected, given)) {
      await this.codes.countAttempt(found.id);
      return { outcome: 'wrong', left: LOGIN_CODE_ATTEMPTS - found.attempts - 1 };
    }
    await this.codes.markUsed(found.id, this.clock.now());
    return { outcome: 'ok', found };
  }

  /** The deadline of a sign-in whose password was just accepted. */
  expiry(): Date {
    return new Date(this.clock.now().getTime() + LOGIN_CODE_MINUTES * 60_000);
  }

  email(to: string, code: string, expiresAt: Date) {
    const minutes = Math.ceil((expiresAt.getTime() - this.clock.now().getTime()) / 60_000);
    return {
      to,
      subject: `Your Parocare sign-in code: ${code}`,
      text: `Your sign-in code is ${code}. It works for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.\nIf you did not try to sign in, change your password.`,
    };
  }
}

/** "alex@example.com" reads as "a***@example.com". */
export function maskEmail(email: string): string {
  const [name = '', domain = ''] = email.split('@');
  return `${name.slice(0, 1)}***@${domain}`;
}

export function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function hashCode(id: string, code: string): string {
  return createHash('sha256').update(`${id}:${code}`).digest('hex');
}

export const TOO_MANY_CODES = `Too many wrong codes. Wait ${LOGIN_CODE_LIMIT.minutes} minutes, then sign in again.`;
const EXPIRED_CODE = 'This sign-in has expired. Sign in again to get a new code.';

/** What the person is told about a code that was not accepted. */
export function codeRefusal(check?: Exclude<CodeCheck<unknown>, { outcome: 'ok' }>): string {
  return check?.outcome === 'wrong' && check.left > 0
    ? `That code isn’t right. ${check.left} ${check.left === 1 ? 'try' : 'tries'} left.`
    : EXPIRED_CODE;
}
