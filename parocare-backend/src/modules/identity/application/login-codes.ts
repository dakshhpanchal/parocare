import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

import type { SecretTokens } from '../../../shared/auth/secret-token.js';
import type { Clock } from '../../../shared/clock/clock.js';
import type { IdGenerator } from '../../../shared/ids/id-generator.js';
import type { EmailComposer, EmailDispatch } from '../../../shared/notifications/ports.js';
import type { Account } from '../domain/account.js';
import type { AccountRepository, LoginCode, LoginCodeRepository } from '../domain/repositories.js';
import type { RoleKey } from '../domain/roles.js';

export const LOGIN_CODE_EMAIL = 'identity.loginCode';
export const LOGIN_CODE_MINUTES = 10;
export const LOGIN_CODE_ATTEMPTS = 5;

/** Roles that confirm a password sign-in with an emailed code. */
const CODE_ROLES: readonly RoleKey[] = ['owner', 'admin'];

export type CodeStep = {
  codeRequired: true;
  /** Names this sign-in when the code is sent back. */
  challenge: string;
  /** The address the code went to, partly hidden. */
  sentTo: string;
  /** Only in demo mode: the code itself, shown on screen instead of emailed. */
  demoCode: string | null;
};

export type CodeCheck =
  { outcome: 'ok'; userId: string } | { outcome: 'wrong'; left: number } | { outcome: 'invalid' };

/** "alex@example.com" reads as "a***@example.com". */
export function maskEmail(email: string): string {
  const [name = '', domain = ''] = email.split('@');
  return `${name.slice(0, 1)}***@${domain}`;
}

export function needsCode(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => CODE_ROLES.includes(role));
}

/**
 * Second step of signing in. The code is written when the email is sent, so it is stored only
 * as a hash. In demo mode it is made at sign-in and shown on screen instead.
 */
export class LoginCodes {
  constructor(
    private readonly codes: LoginCodeRepository,
    private readonly accounts: AccountRepository,
    private readonly secrets: SecretTokens,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly mail: EmailDispatch,
    private readonly showCode: boolean,
  ) {}

  /** Call inside a unit of work. */
  async start(account: Account): Promise<CodeStep> {
    const { id, tenantId, email } = account.snapshot();
    const { token, hash } = this.secrets.create();
    const code: LoginCode & { challengeHash: string; createdAt: Date } = {
      id: this.ids.uuid(),
      tenantId,
      userId: id,
      challengeHash: hash,
      codeHash: null,
      attempts: 0,
      createdAt: this.clock.now(),
      expiresAt: this.expiry(),
      usedAt: null,
    };
    const demoCode = this.showCode ? newCode() : null;
    if (demoCode) {
      code.codeHash = hashCode(code.id, demoCode);
    }
    await this.codes.issue(code);
    if (!demoCode) {
      await this.mail.requestEmail({ tenantId, userId: id, kind: LOGIN_CODE_EMAIL });
    }
    return { codeRequired: true, challenge: token, sentTo: maskEmail(email), demoCode };
  }

  /** Sends a new code for the same sign-in. Call inside a unit of work. */
  async resend(challenge: string): Promise<CodeStep | null> {
    const found = await this.live(challenge);
    if (!found) {
      return null;
    }
    const account = await this.accounts.findById(found.tenantId, found.userId);
    if (!account) {
      return null;
    }
    let demoCode: string | null = null;
    if (this.showCode) {
      demoCode = newCode();
      await this.codes.setCode(found.id, hashCode(found.id, demoCode), this.expiry());
    } else {
      await this.mail.requestEmail({
        tenantId: found.tenantId,
        userId: found.userId,
        kind: LOGIN_CODE_EMAIL,
      });
    }
    return {
      codeRequired: true,
      challenge,
      sentTo: maskEmail(account.snapshot().email),
      demoCode,
    };
  }

  /** Call inside a unit of work; a wrong code still counts when the work commits. */
  async check(challenge: string, code: string): Promise<CodeCheck> {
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
    return { outcome: 'ok', userId: found.userId };
  }

  composers(): ReadonlyArray<[string, EmailComposer]> {
    return [[LOGIN_CODE_EMAIL, ({ userId }) => this.compose(userId)]];
  }

  private async compose(userId: string) {
    const found = await this.codes.latestFor(userId);
    if (!found || found.expiresAt <= this.clock.now()) {
      return null;
    }
    const account = await this.accounts.findForAuthentication({ id: userId });
    if (!account?.isActive) {
      return null;
    }
    const code = newCode();
    await this.codes.setCode(found.id, hashCode(found.id, code), this.expiry());
    return {
      to: account.snapshot().email,
      subject: `Your Parocare sign-in code: ${code}`,
      text: `Your sign-in code is ${code}. It works for ${LOGIN_CODE_MINUTES} minutes.\nIf you did not try to sign in, change your password.`,
    };
  }

  private async live(challenge: string): Promise<LoginCode | null> {
    const found = await this.codes.findForUpdate(this.secrets.hash(challenge));
    if (
      !found ||
      found.usedAt ||
      found.expiresAt <= this.clock.now() ||
      found.attempts >= LOGIN_CODE_ATTEMPTS
    ) {
      return null;
    }
    return found;
  }

  private expiry(): Date {
    return new Date(this.clock.now().getTime() + LOGIN_CODE_MINUTES * 60_000);
  }
}

function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

function hashCode(id: string, code: string): string {
  return createHash('sha256').update(`${id}:${code}`).digest('hex');
}
