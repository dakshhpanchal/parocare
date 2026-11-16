import { User, type UserState } from '../domain/user.js';
import type { UserInsert, UserRow } from './user.table.js';

export function toUser(row: UserRow): User {
  return User.restore({
    id: row.id,
    tenantId: row.tenantId,
    email: row.email,
    name: row.name,
    passwordHash: row.passwordHash,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    deletedAt: row.deletedAt,
    deletedBy: row.deletedBy,
    version: row.version,
  });
}

export function toUserInsert(user: User): UserInsert {
  const state: UserState = user.snapshot();
  return {
    id: state.id,
    tenantId: state.tenantId,
    email: state.email,
    name: state.name,
    passwordHash: state.passwordHash,
    isActive: state.isActive,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    createdBy: state.createdBy,
    updatedBy: state.updatedBy,
    deletedAt: state.deletedAt,
    deletedBy: state.deletedBy,
    version: state.version,
  };
}
