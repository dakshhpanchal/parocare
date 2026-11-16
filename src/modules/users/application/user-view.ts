import type { User } from '../domain/user.js';

export type UserView = {
  id: string;
  email: string;
  name: string;
  isActive: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export function toUserView(user: User): UserView {
  const state = user.snapshot();
  return {
    id: state.id,
    email: state.email,
    name: state.name,
    isActive: state.isActive,
    version: state.version,
    createdAt: state.createdAt.toISOString(),
    updatedAt: state.updatedAt.toISOString(),
  };
}
