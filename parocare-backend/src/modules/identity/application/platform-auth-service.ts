import type { AccessTokens } from '../../../shared/auth/jwt-token.js';
import type { PasswordHasher } from '../../../shared/auth/password-hasher.js';
import { PLATFORM_PERMISSIONS } from '../../../shared/auth/permissions.js';
import { PLATFORM_TENANT_ID } from '../../../shared/audit/audit-log.js';
import { AuthenticationError, TooManyAttemptsError } from '../../../shared/errors/domain-error.js';
import type { OperatorPrincipal } from '../../../shared/http/actor.js';
import type { Logger } from '../../../shared/logging/logger.js';
import type { UnitOfWork } from '../../../shared/persistence/unit-of-work.js';
import { normalizeEmail } from '../domain/account.js';
import type { Operator, OperatorRepository } from '../domain/repositories.js';
import { codeRefusal, TOO_MANY_CODES, type CodeStep } from './code-check.js';
import type { LoginLock } from './login-lock.js';
import type { OperatorLoginCodes } from './operator-login-codes.js';
import type { OperatorMail } from './operator-mail.js';
import type { IssuedSession, SessionIssuer } from './session-issuer.js';

export type OperatorView = {
  id: string;
  email: string;
  name: string;
  permissions: string[];
};

export type OperatorSignedIn = IssuedSession & { profile: OperatorView };

function viewOf({ id, email, name }: Operator): OperatorView {
  return { id, email, name, permissions: [...PLATFORM_PERMISSIONS] };
}

/** Parocare staff. Separate accounts with no access to agency routes. */
export class PlatformAuthService {
  constructor(
    private readonly operators: OperatorRepository,
    private readonly issuer: SessionIssuer,
    private readonly accessTokens: AccessTokens,
    private readonly passwords: PasswordHasher,
    private readonly logger: Logger,
    private readonly loginLock: LoginLock,
    private readonly loginCodes: OperatorLoginCodes,
    private readonly mail: OperatorMail,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  private decoyHash: Promise<string> | null = null;

  async authenticate(accessToken: string): Promise<OperatorPrincipal> {
    const { subject } = await this.accessTokens.verify(accessToken, 'platform');
    const operator = await this.active({ id: subject });
    if (!operator) {
      throw new AuthenticationError('Invalid or expired token');
    }
    return { operatorId: operator.id, permissions: PLATFORM_PERMISSIONS };
  }

  /** The password alone never gives a session: every operator also enters a code. */
  async login(input: { email: string; password: string }, requestId: string): Promise<CodeStep> {
    const operator = await this.active({ email: normalizeEmail(input.email) });
    this.decoyHash ??= this.passwords.hash('no-account-has-this-password');
    const hash = operator?.passwordHash ?? (await this.decoyHash);
    const matches = await this.passwords.verify(input.password, hash);
    // Returns instead of throwing, so that a wrong password is counted.
    const result = await this.unitOfWork.run(async () => {
      const target = operator
        ? { subjectId: operator.id, audience: 'platform' as const, tenantId: PLATFORM_TENANT_ID }
        : null;
      const outcome = await this.loginLock.settle(target, matches, requestId);
      if (operator && outcome === 'lockedNow') {
        // Nobody may finish a sign-in begun before the lock.
        await this.loginCodes.cancelAll(operator.id);
      }
      return operator && outcome === 'open'
        ? ((await this.loginCodes.start(operator)) ?? 'tooManyCodes')
        : outcome;
    });
    if (operator && result === 'lockedNow') {
      const { title: subject, body: text } = this.loginLock.notice();
      this.mail.send(operator, { subject, text }, 'lock notice', requestId);
    }
    if (result === 'tooManyCodes') {
      this.logger.info('operator sign-in rejected', { requestId, tooManyCodes: true });
      throw new TooManyAttemptsError(TOO_MANY_CODES);
    }
    if (typeof result === 'string') {
      const locked = result === 'locked';
      this.logger.info('operator sign-in rejected', { requestId, ...(locked ? { locked } : {}) });
      throw new AuthenticationError('Email or password is incorrect');
    }
    return this.loginCodes.deliver(result, requestId);
  }

  /** Finishes a sign-in with the emailed code. The only place an operator session starts. */
  async verifyCode(
    input: { challenge: string; code: string },
    requestId: string,
  ): Promise<OperatorSignedIn> {
    // Runs to the end even for a wrong code, so the attempt is counted.
    const result = await this.unitOfWork.run(async () => {
      const subjectId = await this.loginCodes.ownerOf(input.challenge);
      if (!subjectId || (await this.loginLock.isLocked({ subjectId, audience: 'platform' }))) {
        return { outcome: 'invalid' as const };
      }
      const check = await this.loginCodes.check(input.challenge, input.code);
      if (check.outcome !== 'ok') {
        return check;
      }
      const operator = await this.active({ id: check.found.operatorId });
      if (!operator) {
        return { outcome: 'invalid' as const };
      }
      await this.loginLock.clear({ subjectId, audience: 'platform' });
      return { ...(await this.issuer.start(operator.id, 'platform')), profile: viewOf(operator) };
    });
    if ('outcome' in result) {
      this.logger.info('operator sign-in code rejected', { requestId });
      throw new AuthenticationError(codeRefusal(result));
    }
    this.logger.info('operator signed in', { requestId, operatorId: result.profile.id });
    return result;
  }

  /** A new code for a sign-in that is still waiting. */
  async resendCode(challenge: string, requestId: string): Promise<CodeStep> {
    const step = await this.loginCodes.resend(
      challenge,
      (operatorId) => this.active({ id: operatorId }),
      requestId,
    );
    if (!step) {
      throw new AuthenticationError(codeRefusal());
    }
    return step;
  }

  async refresh(refreshToken: string): Promise<OperatorSignedIn> {
    const { session, subject } = await this.issuer.rotate(refreshToken, 'platform', (current) =>
      this.active({ id: current.subjectId }),
    );
    return { ...session, profile: viewOf(subject) };
  }

  logout(refreshToken: string): Promise<void> {
    return this.issuer.end(refreshToken);
  }

  async profile(operatorId: string): Promise<OperatorView> {
    const operator = await this.active({ id: operatorId });
    if (!operator) {
      throw new AuthenticationError();
    }
    return viewOf(operator);
  }

  private async active(by: { id: string } | { email: string }): Promise<Operator | null> {
    const operator = await this.operators.findForAuthentication(by);
    return operator?.isActive ? operator : null;
  }
}
