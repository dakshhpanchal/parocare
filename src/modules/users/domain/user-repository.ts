import type { User } from './user.js';

export const USER_SORT_FIELDS = ['created_at', 'name', 'email'] as const;

export type UserSortField = (typeof USER_SORT_FIELDS)[number];
export type SortDirection = 'asc' | 'desc';

export type UserListQuery = {
  page: number;
  pageSize: number;
  sort: UserSortField;
  direction: SortDirection;
  search?: string;
};

export type UserListResult = {
  items: User[];
  totalItems: number;
};

export interface UserRepository {
  save(user: User): Promise<void>;
  update(user: User, expectedVersion: number): Promise<boolean>;
  findById(tenantId: string, id: string): Promise<User | null>;
  findByEmail(tenantId: string, email: string): Promise<User | null>;
  list(tenantId: string, query: UserListQuery): Promise<UserListResult>;
}
