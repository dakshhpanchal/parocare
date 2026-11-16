import type { UserListQuery } from '../domain/user-repository.js';

export type CreateUserCommand = {
  email: string;
  name: string;
  password: string;
};

export type UpdateUserCommand = {
  name: string;
  version: number;
};

export type ListUsersCommand = UserListQuery;
