import { MAX_PAGE_SIZE } from '../../../config/constants.js';
import { ACCESS_REDUCED } from '../../../shared/application/ports.js';
import type { AuditLog } from '../../../shared/audit/audit-log.js';
import { AGENCY_PERMISSIONS, hasPermission, Permission } from '../../../shared/auth/permissions.js';
import type { Clock } from '../../../shared/clock/clock.js';
import {
  AuthorizationError,
  ConcurrentModificationError,
  DuplicateError,
  ForbiddenActionError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { IdGenerator } from '../../../shared/ids/id-generator.js';
import type { EmailDispatch, Notifier } from '../../../shared/notifications/ports.js';
import type { Outbox } from '../../../shared/outbox/outbox.js';
import type { UnitOfWork } from '../../../shared/persistence/unit-of-work.js';
import { Account, normalizeEmail, type Grants } from '../domain/account.js';
import type {
  AccountListQuery,
  AccountRepository,
  AgencyRepository,
  SessionRepository,
  OneTimeTokenRepository,
} from '../domain/repositories.js';
import { canBeExtra, effectivePermissions, ROLES, type Role } from '../domain/roles.js';
import {
  toAccountView,
  type AccountDetailView,
  type AccountMutationView,
  type AccountView,
} from './account-view.js';
import type { LoginCodes } from './login-codes.js';
import { IdentityEmail } from './one-time-links.js';

export type InviteCommand = Grants & { email: string; name: string };

type Change = (account: Account, now: Date, current: ActorContext) => void;

export class AccountService {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly agencies: AgencyRepository,
    private readonly sessions: SessionRepository,
    private readonly tokens: OneTimeTokenRepository,
    private readonly codes: LoginCodes,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly unitOfWork: UnitOfWork,
    private readonly audit: AuditLog,
    private readonly mail: EmailDispatch,
    private readonly notifier: Notifier,
    private readonly outbox: Outbox,
  ) {}

  roles(actor: ActorContext) {
    if (!hasPermission(actor.permissions, Permission.identity.accounts.invite)) {
      this.authorize(actor, Permission.identity.accounts.read);
    }
    return Object.values(ROLES).map((role) => ({
      ...role,
      assignable: this.mayAssign(actor, role),
    }));
  }

  async list(
    actor: ActorContext,
    query: AccountListQuery,
  ): Promise<{ items: AccountView[]; totalItems: number }> {
    this.authorize(actor, Permission.identity.accounts.read);
    if (query.page < 1 || query.pageSize < 1 || query.pageSize > MAX_PAGE_SIZE) {
      throw new ValidationError('Pagination is invalid');
    }
    const result = await this.accounts.list(actor.tenantId, query);
    return { items: result.items.map(toAccountView), totalItems: result.totalItems };
  }

  async get(actor: ActorContext, id: string): Promise<AccountDetailView> {
    this.authorize(actor, Permission.identity.accounts.read);
    return this.detail(actor, await this.require(actor.tenantId, id));
  }

  private async detail(actor: ActorContext, account: Account): Promise<AccountDetailView> {
    const read = hasPermission(actor.permissions, Permission.identity.grants.read);
    const ownerProtected = account.isOwner && !actor.roles.includes('owner');
    const edit =
      read &&
      !ownerProtected &&
      hasPermission(actor.permissions, Permission.identity.grants.update);
    return {
      ...toAccountView(account),
      extraPermissions: read ? [...account.snapshot().extraPermissions] : [],
      effectivePermissions: read ? account.permissions() : [],
      grantableExtras: edit
        ? AGENCY_PERMISSIONS.filter((p) => canBeExtra(p) && this.mayHandOut(actor, p))
        : [],
      restrictedExtras: read ? AGENCY_PERMISSIONS.filter((p) => !canBeExtra(p)) : [],
      reactivationRequiresInvite: account.reactivationRequiresInvite,
      ownerProtected,
      lastActiveOwner:
        account.isOwner &&
        account.isActive &&
        (await this.accounts.countActiveOwners(actor.tenantId)) === 1,
    };
  }

  /** A write-only delegate can acknowledge the target, never read an existing directory entry. */
  private async mutationView(
    actor: ActorContext,
    account: Account,
    invited?: Grants,
  ): Promise<AccountMutationView> {
    if (hasPermission(actor.permissions, Permission.identity.accounts.read)) {
      return this.detail(actor, account);
    }
    // Only echo the grants in this invitation. A replay cannot reveal later changes.
    const grants =
      invited && hasPermission(actor.permissions, Permission.identity.grants.read) ? invited : null;
    return {
      id: account.snapshot().id,
      extraPermissions: grants ? [...new Set(grants.extraPermissions)].sort() : [],
      effectivePermissions: grants
        ? effectivePermissions(grants.roles, grants.extraPermissions)
        : [],
      grantableExtras: [],
    };
  }

  /** Call at the start of the operational unit of work, before acquiring resource locks. */
  async authorizeSensitive(actor: ActorContext, permission: string): Promise<void> {
    await this.lockActor(actor, permission);
  }

  /** Called inside the caregiver transaction before locking the caregiver. */
  async authorizeCaregiverLink(actor: ActorContext, userId: string | null): Promise<void> {
    await this.lockActor(actor, Permission.caregivers.profiles.linkAccount);
    if (
      userId !== null &&
      !(await this.accounts.findById(actor.tenantId, userId))?.canLinkCaregiver
    ) {
      throw new ValidationError('Choose an active or invited account with caregiver access');
    }
  }

  /** Also checked before an idempotent replay, which skips the write itself. */
  authorizeInvite(actor: ActorContext, input: InviteCommand): void {
    this.authorize(actor, Permission.identity.accounts.invite);
    this.assertMayGrant(actor, null, input);
  }

  async replayInvite(
    actor: ActorContext,
    input: InviteCommand,
    id: string,
  ): Promise<AccountMutationView> {
    return this.unitOfWork.run(async () => {
      const current = await this.lockActor(actor, Permission.identity.accounts.invite);
      this.authorizeInvite(current, input);
      return this.mutationView(current, await this.require(current.tenantId, id), input);
    });
  }

  async invite(actor: ActorContext, input: InviteCommand): Promise<AccountMutationView> {
    return this.unitOfWork.run(async () => {
      const current = await this.lockActor(actor, Permission.identity.accounts.invite);
      this.authorizeInvite(current, input);
      const account = Account.invite({
        ...input,
        id: this.ids.uuid(),
        tenantId: actor.tenantId,
        actorId: actor.actorId,
        now: this.clock.now(),
      });
      const { id } = account.snapshot();
      if (await this.accounts.findForAuthentication({ email: normalizeEmail(input.email) })) {
        throw new DuplicateError('Account', 'email');
      }
      await this.accounts.insert(account);
      await this.record(current, 'identity.account.invited', id, {
        addedRoles: account.snapshot().roles,
        addedExtras: account.snapshot().extraPermissions,
      });
      await this.requestInvitation(actor.tenantId, id);
      return this.mutationView(current, account, input);
    });
  }

  async resendInvitation(actor: ActorContext, id: string): Promise<AccountMutationView> {
    return this.unitOfWork.run(async () => {
      const current = await this.lockActor(actor, Permission.identity.accounts.invite);
      const account = await this.require(actor.tenantId, id);
      this.checkOwner(current, account);
      if (account.snapshot().status !== 'invited') {
        throw new ValidationError('Only a pending invitation can be sent again');
      }
      await this.record(actor, 'identity.account.invitationResent', id);
      await this.requestInvitation(actor.tenantId, id);
      return this.mutationView(current, account);
    });
  }

  rename(actor: ActorContext, id: string, input: { name: string; version: number }) {
    return this.change(
      actor,
      Permission.identity.accounts.update,
      id,
      input.version,
      'identity.account.updated',
      (account, now) => account.rename(input.name, actor.actorId, now),
    );
  }

  setGrants(actor: ActorContext, id: string, input: Grants & { version: number }) {
    return this.change(
      actor,
      Permission.identity.grants.update,
      id,
      input.version,
      'identity.grants.updated',
      (account, now, current) => {
        this.assertMayGrant(current, account, input);
        account.setGrants(input, actor.actorId, now);
      },
      (account) => this.announceAccessChange(actor, account),
    );
  }

  deactivate(actor: ActorContext, id: string, input: { version: number }) {
    return this.change(
      actor,
      Permission.identity.accounts.deactivate,
      id,
      input.version,
      'identity.account.deactivated',
      (account, now) => account.deactivate(actor.actorId, now),
    );
  }

  reactivate(actor: ActorContext, id: string, input: { version: number }) {
    return this.change(
      actor,
      Permission.identity.accounts.deactivate,
      id,
      input.version,
      'identity.account.reactivated',
      (account, now, current) => {
        if (account.reactivationRequiresInvite)
          this.authorize(current, Permission.identity.accounts.invite);
        account.reactivate(current.actorId, now);
      },
    );
  }

  /** Applies a change under the agency lock, so the owner rules hold under concurrency. */
  private change(
    actor: ActorContext,
    permission: string,
    id: string,
    version: number,
    action: string,
    apply: Change,
    after?: (account: Account) => Promise<void>,
  ): Promise<AccountMutationView> {
    return this.unitOfWork.run(async () => {
      const current = await this.lockActor(actor, permission);
      const account = await this.require(actor.tenantId, id);
      if (account.snapshot().version !== version) {
        throw new ConcurrentModificationError('Account', id);
      }
      this.checkOwner(current, account);
      const previous = account.snapshot();
      const held = account.permissions();
      const wasActiveOwner = account.isOwner && account.isActive;
      const now = this.clock.now();
      apply(account, now, current);
      if (
        wasActiveOwner &&
        !(account.isOwner && account.isActive) &&
        (await this.accounts.countActiveOwners(actor.tenantId)) <= 1
      ) {
        throw new ForbiddenActionError('LAST_OWNER', 'The agency must keep one active owner');
      }
      const next = account.snapshot();
      const deactivated = previous.status !== 'deactivated' && next.status === 'deactivated';
      if (deactivated) {
        // A worker holds its delivery row until the link it issued commits, and only then
        // sends the mail. Wait for that row before sweeping links, then update the user
        // (redemption order).
        for (const kind of Object.values(IdentityEmail)) {
          await this.mail.cancelEmail({ tenantId: current.tenantId, userId: id, kind });
        }
        await this.tokens.cancelAll(id, now);
      }
      if (!(await this.accounts.update(account, version))) {
        throw new ConcurrentModificationError('Account', id);
      }
      if (deactivated) {
        await this.codes.cancelAll(id);
        await this.sessions.revokeAll(id, now);
      }
      if (previous.status === 'deactivated' && next.status === 'invited') {
        await this.requestInvitation(actor.tenantId, id);
      }
      await this.record(
        actor,
        action,
        id,
        action === 'identity.grants.updated'
          ? {
              addedRoles: next.roles.filter((role) => !previous.roles.includes(role)),
              removedRoles: previous.roles.filter((role) => !next.roles.includes(role)),
              addedExtras: next.extraPermissions.filter(
                (p) => !previous.extraPermissions.includes(p),
              ),
              removedExtras: previous.extraPermissions.filter(
                (p) => !next.extraPermissions.includes(p),
              ),
            }
          : undefined,
      );
      const kept = account.permissions();
      if (deactivated || held.some((permission) => !kept.includes(permission))) {
        // Handled once this has committed, so other modules see the account as it is now.
        await this.outbox.publish({
          tenantId: actor.tenantId,
          type: ACCESS_REDUCED,
          payload: { accountId: id, changedBy: actor.actorId },
          occurredAt: now,
        });
      }
      await after?.(account);
      return this.mutationView(
        id === current.actorId
          ? { ...current, roles: next.roles, permissions: account.permissions() }
          : current,
        account,
      );
    });
  }

  private async announceAccessChange(actor: ActorContext, account: Account): Promise<void> {
    const { id, tenantId } = account.snapshot();
    if (!account.isActive || id === actor.actorId) {
      return;
    }
    await this.notifier.notify({
      tenantId,
      userIds: [id],
      category: 'staff',
      title: 'Your access changed',
      body: 'An administrator updated what you can do in Parocare.',
      email: true,
    });
  }

  /** Nobody hands out access they lack, and only an owner makes another owner. */
  private assertMayGrant(actor: ActorContext, current: Account | null, next: Grants): void {
    if (next.roles.includes('owner') && !actor.roles.includes('owner')) {
      throw new ForbiddenActionError('OWNER_ONLY', 'Only an owner can add an owner');
    }
    const previous = current?.snapshot();
    const newRoles = next.roles.filter((key) => !previous?.roles.includes(key));
    const newExtras = next.extraPermissions.filter((p) => !previous?.extraPermissions.includes(p));
    if (
      newRoles.some((key) => !this.mayAssign(actor, ROLES[key])) ||
      newExtras.some((p) => !canBeExtra(p) || !this.mayHandOut(actor, p))
    ) {
      throw new ForbiddenActionError('GRANT_NOT_HELD', 'You cannot delegate this access');
    }
  }

  private mayAssign(actor: ActorContext, role: Role): boolean {
    return (
      (role.key !== 'owner' || actor.roles.includes('owner')) &&
      role.permissions.every((p) => this.mayHandOut(actor, p))
    );
  }

  /** Office staff may set up caregivers, whose own-record permissions nobody else holds. */
  private mayHandOut(actor: ActorContext, permission: string): boolean {
    return (
      hasPermission(actor.permissions, permission) ||
      ROLES.caregiver.permissions.includes(permission)
    );
  }

  private checkOwner(actor: ActorContext, account: Account): void {
    if (account.isOwner && !actor.roles.includes('owner')) {
      throw new ForbiddenActionError('OWNER_ONLY', 'Only an owner can change an owner');
    }
  }

  /** Recheck after waiting for concurrent grants, deactivation or agency suspension. */
  private async lockActor(actor: ActorContext, permission: string): Promise<ActorContext> {
    this.authorize(actor, permission);
    await this.agencies.lock(actor.tenantId);
    if (actor.sessionId && !(await this.sessions.isUnrevoked(actor.sessionId, actor.actorId))) {
      throw new AuthorizationError(permission);
    }
    const agency = await this.agencies.findById(actor.tenantId);
    const member = await this.accounts.findById(actor.tenantId, actor.actorId);
    if (agency?.status !== 'active' || !member?.isActive) throw new AuthorizationError(permission);
    const current = { ...actor, roles: member.snapshot().roles, permissions: member.permissions() };
    this.authorize(current, permission);
    return current;
  }

  private requestInvitation(tenantId: string, userId: string): Promise<void> {
    return this.mail.requestEmail({ tenantId, userId, kind: IdentityEmail.Invitation });
  }

  private record(
    actor: ActorContext,
    action: string,
    accountId: string,
    details?: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record({
      tenantId: actor.tenantId,
      actorId: actor.actorId,
      action,
      ...(details ? { details } : {}),
      entityType: 'account',
      entityId: accountId,
      requestId: actor.requestId,
      occurredAt: this.clock.now(),
    });
  }

  private authorize(actor: ActorContext, permission: string): void {
    if (!hasPermission(actor.permissions, permission)) {
      throw new AuthorizationError(permission);
    }
  }

  private async require(tenantId: string, id: string): Promise<Account> {
    const account = await this.accounts.findById(tenantId, id);
    if (!account) {
      throw new NotFoundError('Account', id);
    }
    return account;
  }
}
