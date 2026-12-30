import type { SecretTokens } from '../../../shared/auth/secret-token.js';
import type { Clock } from '../../../shared/clock/clock.js';
import type { IdGenerator } from '../../../shared/ids/id-generator.js';
import type { EmailComposer, EmailDispatch } from '../../../shared/notifications/ports.js';
import type { Account } from '../domain/account.js';
import type { AccountRepository, LoginCode, LoginCodeRepository } from '../domain/repositories.js';
import type { RoleKey } from '../domain/roles.js';
import { CodeChecker, hashCode, maskEmail, newCode, type CodeStep } from './code-check.js';

export const LOGIN_CODE_EMAIL = 'identity.loginCode';

/** Roles that confirm a password sign-in with an emailed code. */
const CODE_ROLES: readonly RoleKey[] = ['owner', 'admin'];

export function needsCode(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => CODE_ROLES.includes(role));
}

/**
 * Second step of signing in. The code is written when the email is sent, so it is stored only
 * as a hash. In demo mode it is made at sign-in and shown on screen instead.
 */
export class LoginCodes {
  private readonly checker: CodeChecker<LoginCode>;

  constructor(
    private readonly codes: LoginCodeRepository,
    private readonly accounts: AccountRepository,
    private readonly secrets: SecretTokens,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly mail: EmailDispatch,
    private readonly showCode: boolean,
  ) {
    this.checker = new CodeChecker(codes, secrets, clock);
  }

  /** Null after too many wrong codes. Call inside a unit of work. */
  async start(account: Account): Promise<CodeStep | null> {
    const { id, tenantId, email } = account.snapshot();
    if (await this.checker.exhausted(id)) {
      return null;
    }
    const { token, hash } = this.secrets.create();
    const code: LoginCode & { challengeHash: string; createdAt: Date } = {
      id: this.ids.uuid(),
      tenantId,
      userId: id,
      challengeHash: hash,
      codeHash: null,
      attempts: 0,
      createdAt: this.clock.now(),
      expiresAt: this.checker.expiry(),
      usedAt: null,
    };
    const demoCode = this.showCode ? newCode() : null;
    if (demoCode) {
      code.codeHash = hashCode(code.id, demoCode);
    }
    // The sender holds the delivery before locking the challenge. Match that
    // order for both a new password sign-in and a resend of the existing code.
    if (!demoCode) await this.mail.lockEmail({ tenantId, userId: id, kind: LOGIN_CODE_EMAIL });
    await this.codes.issue(code);
    if (!demoCode) {
      await this.mail.requestEmail({ tenantId, userId: id, kind: LOGIN_CODE_EMAIL });
    }
    return { codeRequired: true, challenge: token, sentTo: maskEmail(email), demoCode };
  }

  /** Sends a new code for the same sign-in. Call inside a unit of work. */
  async resend(challenge: string, account: Account): Promise<CodeStep | null> {
    const { tenantId, id } = account.snapshot();
    if (!this.showCode) await this.mail.lockEmail({ tenantId, userId: id, kind: LOGIN_CODE_EMAIL });
    const found = await this.checker.live(challenge);
    if (!found || found.userId !== id || found.tenantId !== tenantId) {
      return null;
    }
    let demoCode: string | null = null;
    if (this.showCode) {
      demoCode = newCode();
      await this.codes.setCode(found.id, hashCode(found.id, demoCode));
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
  check(challenge: string, code: string) {
    return this.checker.check(challenge, code);
  }

  ownerOf(challenge: string): Promise<string | null> {
    return this.checker.ownerOf(challenge);
  }

  /** Ends every sign-in of the account that still waits for a code. */
  cancelAll(userId: string): Promise<void> {
    return this.checker.cancelAll(userId);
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
    await this.codes.setCode(found.id, hashCode(found.id, code));
    return this.checker.email(account.snapshot().email, code, found.expiresAt);
  }
}
