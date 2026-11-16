import { MAX_PAGE_SIZE } from '../../../config/constants.js';
import type { Clock } from '../../../shared/clock/clock.js';
import { hasPermission, Permission } from '../../../shared/auth/permissions.js';
import type { PasswordHasher } from '../../../shared/auth/password-hasher.js';
import {
  AuthorizationError,
  ConcurrentModificationError,
  DuplicateError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { IdGenerator } from '../../../shared/ids/id-generator.js';
import type { Logger } from '../../../shared/logging/logger.js';
import type { UserRepository } from '../domain/user-repository.js';
import { User } from '../domain/user.js';
import type { CreateUserCommand, ListUsersCommand, UpdateUserCommand } from './user-commands.js';
import { toUserView, type UserView } from './user-view.js';

export class UserService {
  constructor(
    private readonly users: UserRepository,
    private readonly passwords: PasswordHasher,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly logger: Logger,
  ) {}

  async create(actor: ActorContext, input: CreateUserCommand): Promise<UserView> {
    this.authorize(actor, Permission.UsersCreate);
    const email = input.email.trim().toLowerCase();
    const existing = await this.users.findByEmail(actor.tenantId, email);
    if (existing) {
      throw new DuplicateError('User', 'email');
    }
    const user = User.create({
      id: this.ids.uuid(),
      tenantId: actor.tenantId,
      email,
      name: input.name,
      passwordHash: await this.passwords.hash(input.password),
      actorId: actor.actorId,
      now: this.clock.now(),
    });
    await this.users.save(user);
    this.log(actor, 'user.created', user.snapshot().id);
    return toUserView(user);
  }

  async getById(actor: ActorContext, id: string): Promise<UserView> {
    this.authorize(actor, Permission.UsersRead);
    return toUserView(await this.requireUser(actor.tenantId, id));
  }

  async list(
    actor: ActorContext,
    query: ListUsersCommand,
  ): Promise<{ items: UserView[]; totalItems: number }> {
    this.authorize(actor, Permission.UsersRead);
    this.assertPage(query.page, query.pageSize);
    const result = await this.users.list(actor.tenantId, query);
    return {
      items: result.items.map((user) => toUserView(user)),
      totalItems: result.totalItems,
    };
  }

  async update(actor: ActorContext, id: string, input: UpdateUserCommand): Promise<UserView> {
    this.authorize(actor, Permission.UsersUpdate);
    const user = await this.requireUser(actor.tenantId, id);
    const expectedVersion = this.claimVersion(user.snapshot().version, input.version, id);
    user.rename(input.name, actor.actorId, this.clock.now());
    await this.persist(user, expectedVersion, id);
    this.log(actor, 'user.updated', id);
    return toUserView(user);
  }

  async softDelete(actor: ActorContext, id: string): Promise<{ id: string; deleted: true }> {
    this.authorize(actor, Permission.UsersDelete);
    const user = await this.requireUser(actor.tenantId, id);
    const expectedVersion = user.snapshot().version;
    user.softDelete(actor.actorId, this.clock.now());
    await this.persist(user, expectedVersion, id);
    this.log(actor, 'user.deleted', id);
    return { id, deleted: true };
  }

  private authorize(actor: ActorContext, permission: string): void {
    if (!hasPermission(actor.permissions, permission)) {
      throw new AuthorizationError(permission);
    }
  }

  private assertPage(page: number, pageSize: number): void {
    if (page < 1 || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
      throw new ValidationError('Pagination is invalid');
    }
  }

  private claimVersion(current: number, expected: number, id: string): number {
    if (current !== expected) {
      throw new ConcurrentModificationError('User', id);
    }
    return expected;
  }

  private async persist(user: User, expectedVersion: number, id: string): Promise<void> {
    const saved = await this.users.update(user, expectedVersion);
    if (!saved) {
      throw new ConcurrentModificationError('User', id);
    }
  }

  private async requireUser(tenantId: string, id: string): Promise<User> {
    const user = await this.users.findById(tenantId, id);
    if (!user) {
      throw new NotFoundError('User', id);
    }
    return user;
  }

  private log(actor: ActorContext, message: string, userId: string): void {
    this.logger.info(message, {
      tenantId: actor.tenantId,
      userId,
      requestId: actor.requestId,
    });
  }
}
