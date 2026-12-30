import { randomUUID } from 'node:crypto';

import type { AuditLog } from '../../../shared/audit/audit-log.js';
import type { Clock } from '../../../shared/clock/clock.js';
import type { Outbox, OutboxEvent } from '../../../shared/outbox/outbox.js';
import type { LoginAttemptRepository, LoginSubject } from '../domain/repositories.js';

/** Both numbers come from configuration, where the approved policy is the default. */
export type LoginLockPolicy = {
  /** Wrong passwords in a row before the lock. */
  failures: number;
  minutes: number;
};

/** Who is signing in. For operators the tenant is `PLATFORM_TENANT_ID`. */
export type LockTarget = LoginSubject & { tenantId: string };

export type LoginOutcome =
  /** The password is right and the account is not locked. */
  | 'open'
  | 'wrong'
  /** Wrong, and the last one allowed: the account is locked from now. */
  | 'lockedNow'
  | 'locked';

export const LOGIN_UNLOCKED = 'identity.login.unlocked';

/**
 * Refuses sign-in to one account for a while after too many wrong passwords in a row. Only
 * time ends a lock. Call everything here inside a unit of work, before touching codes or
 * sessions, so that sign-ins of one account take turns.
 */
export class LoginLock {
  constructor(
    private readonly attempts: LoginAttemptRepository,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
    private readonly clock: Clock,
    private readonly policy: LoginLockPolicy,
  ) {}

  /**
   * Decides a password try. The password is checked first and counted here, one try at a time,
   * so guesses sent at the same moment cannot get past the limit.
   */
  async settle(
    target: LockTarget | null,
    passwordMatches: boolean,
    requestId: string,
  ): Promise<LoginOutcome> {
    if (!target) {
      await this.pretend();
      return 'wrong';
    }
    const now = this.clock.now();
    let { failures, lockedUntil } = await this.attempts.findForUpdate(target);
    if (lockedUntil && lockedUntil > now) {
      return 'locked';
    }
    if (lockedUntil) {
      await this.unlock(target, lockedUntil, requestId);
      failures = 0;
    }
    if (passwordMatches) {
      return 'open';
    }
    failures += 1;
    lockedUntil =
      failures >= this.policy.failures
        ? new Date(now.getTime() + this.policy.minutes * 60_000)
        : null;
    await this.attempts.save(target, { failures, lockedUntil });
    if (!lockedUntil) {
      return 'wrong';
    }
    await this.record('identity.login.locked', target, now, requestId);
    const { subjectId, audience, tenantId } = target;
    await this.outbox.publish({
      tenantId,
      type: LOGIN_UNLOCKED,
      payload: { subjectId, audience },
      occurredAt: lockedUntil,
    });
    return 'lockedNow';
  }

  async isLocked(subject: LoginSubject): Promise<boolean> {
    const { lockedUntil } = await this.attempts.findForUpdate(subject);
    return lockedUntil !== null && lockedUntil > this.clock.now();
  }

  /** The person has signed in completely, so wrong passwords no longer count. */
  clear(subject: LoginSubject): Promise<void> {
    return this.attempts.save(subject, { failures: 0, lockedUntil: null });
  }

  /** Runs when a lock ends. A sign-in just after that moment may already have ended it. */
  async release({ tenantId, payload }: OutboxEvent): Promise<void> {
    const target: LockTarget = {
      tenantId,
      subjectId: String(payload.subjectId),
      audience: payload.audience === 'platform' ? 'platform' : 'agency',
    };
    const { lockedUntil } = await this.attempts.findForUpdate(target);
    if (lockedUntil && lockedUntil <= this.clock.now()) {
      await this.unlock(target, lockedUntil, 'login-lock-ended');
    }
  }

  /** What the person is told when their account is locked. */
  notice(): { title: string; body: string } {
    const { failures, minutes } = this.policy;
    return {
      title: 'Sign-in to your account is locked',
      body: `Someone entered a wrong password ${failures} times in a row, so nobody can sign in to your account for ${minutes} minutes. After that it opens again by itself.\nIf this was not you, someone may be trying to get into your account.`,
    };
  }

  private async unlock(target: LockTarget, at: Date, requestId: string): Promise<void> {
    await this.clear(target);
    await this.record(LOGIN_UNLOCKED, target, at, requestId);
  }

  private record(action: string, target: LockTarget, at: Date, requestId: string): Promise<void> {
    return this.audit.record({
      tenantId: target.tenantId,
      actorId: target.subjectId,
      action,
      entityType: target.audience === 'platform' ? 'operator' : 'account',
      entityId: target.subjectId,
      requestId,
      occurredAt: at,
    });
  }

  /** The same work for an unknown email, so that timing does not reveal which exist. */
  private async pretend(): Promise<void> {
    const nobody: LoginSubject = { subjectId: randomUUID(), audience: 'agency' };
    await this.attempts.findForUpdate(nobody);
    await this.attempts.save(nobody, { failures: 1, lockedUntil: null });
    await this.attempts.remove(nobody);
  }
}
