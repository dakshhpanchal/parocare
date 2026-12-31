import type { AuditLog } from '../../../shared/audit/audit-log.js';
import type { AccessTokens } from '../../../shared/auth/jwt-token.js';
import type { PasswordHasher } from '../../../shared/auth/password-hasher.js';
import type { SecretTokens } from '../../../shared/auth/secret-token.js';
import type { Clock } from '../../../shared/clock/clock.js';
import {
  AuthenticationError,
  TooManyAttemptsError,
  ValidationError,
} from '../../../shared/errors/domain-error.js';
import type { Principal } from '../../../shared/http/actor.js';
import type { Logger } from '../../../shared/logging/logger.js';
import type { EmailDispatch, Notifier } from '../../../shared/notifications/ports.js';
import type { UnitOfWork } from '../../../shared/persistence/unit-of-work.js';
import { normalizeEmail, type Account } from '../domain/account.js';
import type {
  AccountRepository,
  Agency,
  AgencyRepository,
  OneTimeToken,
  OneTimeTokenRepository,
  SessionRepository,
  TokenPurpose,
} from '../domain/repositories.js';
import type { RoleKey } from '../domain/roles.js';
import { codeRefusal, TOO_MANY_CODES, type CodeStep } from './code-check.js';
import { needsCode, type LoginCodes } from './login-codes.js';
import type { LockTarget, LoginLock } from './login-lock.js';
import { IdentityEmail } from './one-time-links.js';
import type { IssuedSession, SessionIssuer } from './session-issuer.js';

export type ProfileView = {
  id: string;
  email: string;
  name: string;
  tenantId: string;
  agencyName: string;
  roles: RoleKey[];
  permissions: string[];
};

export type SignedIn = IssuedSession & { profile: ProfileView };

type Member = { account: Account; agency: Agency };

const INVALID_LOGIN = 'Email or password is incorrect';
const INVALID_LINK = 'This link is no longer valid';

function profileOf({ account, agency }: Member): ProfileView {
  const state = account.snapshot();
  return {
    id: state.id,
    email: state.email,
    name: state.name,
    tenantId: agency.id,
    agencyName: agency.name,
    roles: [...state.roles],
    permissions: account.permissions(),
  };
}

function lockTarget({ account }: Member): LockTarget {
  const { id, tenantId } = account.snapshot();
  return { subjectId: id, audience: 'agency', tenantId };
}

export class AuthService {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly agencies: AgencyRepository,
    private readonly oneTimeTokens: OneTimeTokenRepository,
    private readonly sessions: SessionRepository,
    private readonly issuer: SessionIssuer,
    private readonly accessTokens: AccessTokens,
    private readonly passwords: PasswordHasher,
    private readonly secrets: SecretTokens,
    private readonly clock: Clock,
    private readonly unitOfWork: UnitOfWork,
    private readonly audit: AuditLog,
    private readonly mail: EmailDispatch,
    private readonly notifier: Notifier,
    private readonly logger: Logger,
    private readonly loginCodes: LoginCodes,
    private readonly loginLock: LoginLock,
  ) {}

  private decoyHash: Promise<string> | null = null;

  /** Resolves a request's access token against the account as it is now. */
  async authenticate(accessToken: string): Promise<Principal> {
    const { subject, sessionId } = await this.accessTokens.verify(accessToken, 'agency');
    const member = await this.member({ id: subject });
    if (!member || !sessionId || !(await this.sessions.isUnrevoked(sessionId, subject))) {
      throw new AuthenticationError('Invalid or expired token');
    }
    const { id, tenantId, roles } = member.account.snapshot();
    return { actorId: id, sessionId, tenantId, roles, permissions: member.account.permissions() };
  }

  /** Owners and Admins get a code step instead of a session. */
  async login(
    input: { email: string; password: string },
    requestId: string,
  ): Promise<SignedIn | CodeStep> {
    const member = await this.member({ email: normalizeEmail(input.email) });
    const { id, passwordHash: hash } = member?.account.snapshot() ?? {};
    // Hash something even for an unknown email, so timing does not reveal which exist.
    this.decoyHash ??= this.passwords.hash('no-account-has-this-password');
    const matches = await this.passwords.verify(input.password, hash ?? (await this.decoyHash));
    const known = member && id && hash ? { member, id, hash } : null;
    // Returns instead of throwing, so that a wrong password is counted.
    const result = await this.unitOfWork.run(async () => {
      const target = known ? lockTarget(known.member) : null;
      const outcome = await this.loginLock.settle(target, matches, requestId);
      if (known && outcome === 'lockedNow') {
        await this.lockedOut(known.member);
      }
      if (!known || outcome !== 'open') {
        return outcome;
      }
      // A password changed since it was checked above no longer signs anyone in.
      if ((await this.accounts.holdPassword(known.id)) !== known.hash) {
        return 'wrong';
      }
      const current = await this.member({ id: known.id });
      if (!current) return 'wrong';
      if (needsCode(current.account.snapshot().roles)) {
        return (await this.loginCodes.start(current.account)) ?? 'tooManyCodes';
      }
      return this.signIn(current, 'identity.session.started', requestId);
    });
    if (result === 'tooManyCodes') {
      this.logger.info('sign-in rejected', { requestId, tooManyCodes: true });
      throw new TooManyAttemptsError(TOO_MANY_CODES);
    }
    if (typeof result === 'string') {
      const locked = result === 'locked';
      this.logger.info('sign-in rejected', { requestId, ...(locked ? { locked } : {}) });
      throw new AuthenticationError(INVALID_LOGIN);
    }
    return result;
  }

  /** Finishes a sign-in with the emailed code. */
  async verifyCode(
    input: { challenge: string; code: string },
    requestId: string,
  ): Promise<SignedIn> {
    // Runs to the end even for a wrong code, so the attempt is counted.
    const result = await this.unitOfWork.run(async () => {
      const subjectId = await this.loginCodes.ownerOf(input.challenge);
      if (!subjectId || (await this.loginLock.isLocked({ subjectId, audience: 'agency' }))) {
        return { outcome: 'invalid' as const };
      }
      const check = await this.loginCodes.check(input.challenge, input.code);
      if (check.outcome !== 'ok') {
        return check;
      }
      const member = await this.member({ id: check.found.userId });
      if (!member) {
        return { outcome: 'invalid' as const };
      }
      return this.signIn(member, 'identity.session.started', requestId);
    });
    if ('outcome' in result) {
      this.logger.info('sign-in code rejected', { requestId });
      throw new AuthenticationError(codeRefusal(result));
    }
    return result;
  }

  /** A new code for a sign-in that is still waiting. */
  async resendCode(challenge: string): Promise<CodeStep> {
    const step = await this.unitOfWork.run(async () => {
      // Serialize new challenges and resends for the subject before inspecting
      // pending deliveries. A concurrent login cannot insert another one here.
      const subjectId = await this.loginCodes.ownerOf(challenge);
      if (!subjectId || (await this.loginLock.isLocked({ subjectId, audience: 'agency' }))) {
        return null;
      }
      const member = await this.member({ id: subjectId });
      return member ? this.loginCodes.resend(challenge, member.account) : null;
    });
    if (!step) {
      throw new AuthenticationError(codeRefusal());
    }
    return step;
  }

  async refresh(refreshToken: string): Promise<SignedIn> {
    const { session, subject } = await this.issuer.rotate(refreshToken, 'agency', (current) =>
      this.member({ id: current.subjectId }),
    );
    return { ...session, profile: profileOf(subject) };
  }

  logout(refreshToken: string): Promise<void> {
    return this.issuer.end(refreshToken);
  }

  async profile(actorId: string): Promise<ProfileView> {
    const member = await this.member({ id: actorId });
    if (!member) {
      throw new AuthenticationError();
    }
    return profileOf(member);
  }

  /** What the accept-invitation page shows before the person sets a password. */
  async invitation(token: string): Promise<{ email: string; name: string; agencyName: string }> {
    return this.unitOfWork.run(async () => {
      const { account } = await this.redeemable(token, 'invite');
      const { email, name, tenantId } = account.snapshot();
      const agency = await this.agencies.findById(tenantId);
      return { email, name, agencyName: agency?.name ?? '' };
    });
  }

  async activate(
    input: { token: string; name: string; password: string },
    requestId: string,
  ): Promise<SignedIn> {
    const passwordHash = await this.passwords.hash(input.password);
    return this.unitOfWork.run(async () => {
      const { account, record } = await this.redeemable(input.token, 'invite');
      const { version, id } = account.snapshot();
      account.activate(input.name, passwordHash, this.clock.now());
      await this.redeem(account, version, record);
      const member = await this.member({ id });
      if (!member) {
        throw new ValidationError(INVALID_LINK);
      }
      await this.announceActivation(account);
      return this.signIn(member, 'identity.account.activated', requestId);
    });
  }

  /** Answers the same way whether or not the email has an account. */
  async requestPasswordReset(email: string): Promise<void> {
    await this.unitOfWork.run(async () => {
      const member = await this.member({ email: normalizeEmail(email) });
      if (member) {
        const { id, tenantId, version } = member.account.snapshot();
        // Never enqueue a reset requested before deactivation or a password change
        // after its cancellation sweep, even if the user is already active again.
        await this.agencies.lock(tenantId);
        const current = await this.member({ id });
        if (current?.account.snapshot().version !== version) return;
        await this.mail.requestEmail({
          tenantId,
          userId: id,
          kind: IdentityEmail.PasswordReset,
        });
      }
    });
  }

  async resetPassword(
    input: { token: string; password: string },
    requestId: string,
  ): Promise<void> {
    const passwordHash = await this.passwords.hash(input.password);
    await this.unitOfWork.run(async () => {
      // Take locks in lifecycle order: agency, deliveries, one-time link, account.
      // A failed redemption rolls back the cancellation too.
      const target = await this.oneTimeTokens.resetTarget(this.secrets.hash(input.token));
      if (!target) throw new ValidationError(INVALID_LINK);
      await this.agencies.lock(target.tenantId);
      await this.mail.cancelEmail({ ...target, kind: IdentityEmail.PasswordReset });
      const { account, record } = await this.redeemable(input.token, 'password_reset');
      const { version, id, tenantId } = account.snapshot();
      account.changePassword(passwordHash, this.clock.now());
      await this.redeem(account, version, record);
      // Codes first: one being entered right now finishes, and its session is then revoked.
      await this.loginCodes.cancelAll(id);
      await this.sessions.revokeAll(id, this.clock.now());
      await this.record(tenantId, id, 'identity.password.reset', requestId);
    });
  }

  /** Tells whoever sent the invitation that it was accepted. */
  private async announceActivation(account: Account): Promise<void> {
    const { id, tenantId, name, createdBy } = account.snapshot();
    const inviter = createdBy === id ? null : await this.accounts.findById(tenantId, createdBy);
    if (!inviter?.isActive) {
      return;
    }
    await this.notifier.notify({
      tenantId,
      userIds: [createdBy],
      category: 'staff',
      title: 'Invitation accepted',
      body: `${name} activated their account.`,
      link: `/staff/${id}`,
      email: true,
    });
  }

  /** An account that may sign in: active, in an active agency. */
  private async member(by: { id: string } | { email: string }): Promise<Member | null> {
    const account = await this.accounts.findForAuthentication(by);
    if (!account?.isActive) {
      return null;
    }
    const agency = await this.agencies.findById(account.snapshot().tenantId);
    return agency?.status === 'active' ? { account, agency } : null;
  }

  private async signIn(member: Member, action: string, requestId: string): Promise<SignedIn> {
    const { id, tenantId } = member.account.snapshot();
    await this.loginLock.clear({ subjectId: id, audience: 'agency' });
    const session = await this.issuer.start(id, 'agency');
    await this.record(tenantId, id, action, requestId);
    return { ...session, profile: profileOf(member) };
  }

  /** Nobody may finish a sign-in begun before the lock. */
  private async lockedOut(member: Member): Promise<void> {
    const { id, tenantId } = member.account.snapshot();
    await this.loginCodes.cancelAll(id);
    await this.notifier.notify({
      tenantId,
      userIds: [id],
      category: 'staff',
      ...this.loginLock.notice(),
      email: true,
    });
  }

  private async redeemable(
    token: string,
    purpose: TokenPurpose,
  ): Promise<{ account: Account; record: OneTimeToken }> {
    const record = await this.oneTimeTokens.findForUpdate(this.secrets.hash(token));
    if (
      !record ||
      record.purpose !== purpose ||
      record.usedAt ||
      record.expiresAt <= this.clock.now()
    ) {
      throw new ValidationError(INVALID_LINK);
    }
    const account = await this.accounts.findById(record.tenantId, record.userId);
    const expected = purpose === 'invite' ? 'invited' : 'active';
    if (!account || account.snapshot().status !== expected) {
      throw new ValidationError(INVALID_LINK);
    }
    return { account, record };
  }

  private async redeem(account: Account, version: number, record: OneTimeToken): Promise<void> {
    if (!(await this.accounts.update(account, version))) {
      throw new ValidationError(INVALID_LINK);
    }
    await this.oneTimeTokens.markUsed(record.id, this.clock.now());
  }

  private record(
    tenantId: string,
    accountId: string,
    action: string,
    requestId: string,
  ): Promise<void> {
    return this.audit.record({
      tenantId,
      actorId: accountId,
      action,
      entityType: 'account',
      entityId: accountId,
      requestId,
      occurredAt: this.clock.now(),
    });
  }
}
