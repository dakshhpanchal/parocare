import { isUniqueViolation } from '../../../database/postgres-errors.js';
import { DuplicateError, ValidationError } from '../../../shared/errors/domain-error.js';
import type { UserListQuery, UserListResult, UserRepository } from '../domain/user-repository.js';
import type { User } from '../domain/user.js';
import { toUser, toUserInsert } from './user.mapper.js';
import type { UserDao } from './user.dao.js';

export class DrizzleUserRepository implements UserRepository {
  constructor(private readonly dao: UserDao) {}

  async save(user: User): Promise<void> {
    try {
      await this.dao.insert(toUserInsert(user));
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicateError('User', 'email', { cause: error });
      }
      throw error;
    }
  }

  async update(user: User, expectedVersion: number): Promise<boolean> {
    const state = user.snapshot();
    if (state.version !== expectedVersion + 1) {
      throw new ValidationError('User version was not incremented');
    }
    return this.dao.update({
      id: state.id,
      tenantId: state.tenantId,
      expectedVersion,
      name: state.name,
      isActive: state.isActive,
      updatedAt: state.updatedAt,
      updatedBy: state.updatedBy,
      deletedAt: state.deletedAt,
      deletedBy: state.deletedBy,
      version: state.version,
    });
  }

  async findById(tenantId: string, id: string): Promise<User | null> {
    const row = await this.dao.findById(tenantId, id);
    return row ? toUser(row) : null;
  }

  async findByEmail(tenantId: string, email: string): Promise<User | null> {
    const row = await this.dao.findByEmail(tenantId, email);
    return row ? toUser(row) : null;
  }

  async list(tenantId: string, query: UserListQuery): Promise<UserListResult> {
    const page = await this.dao.list(tenantId, query);
    return {
      items: page.rows.map((row) => toUser(row)),
      totalItems: page.totalItems,
    };
  }
}
