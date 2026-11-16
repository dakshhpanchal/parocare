import { ValidationError } from '../../../shared/errors/domain-error.js';

export type UserState = {
  id: string;
  tenantId: string;
  email: string;
  name: string;
  passwordHash: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
  updatedBy: string;
  deletedAt: Date | null;
  deletedBy: string | null;
  version: number;
};

export type CreateUserProps = {
  id: string;
  tenantId: string;
  email: string;
  name: string;
  passwordHash: string;
  actorId: string;
  now: Date;
};

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeName(name: string): string {
  return name.trim();
}

export class User {
  private constructor(private readonly state: UserState) {}

  static create(input: CreateUserProps): User {
    const email = normalizeEmail(input.email);
    const name = normalizeName(input.name);
    if (!email.includes('@')) {
      throw new ValidationError('Email is invalid');
    }
    if (name.length === 0) {
      throw new ValidationError('Name is required');
    }
    if (input.passwordHash.length === 0) {
      throw new ValidationError('Password hash is required');
    }
    return new User({
      id: input.id,
      tenantId: input.tenantId,
      email,
      name,
      passwordHash: input.passwordHash,
      isActive: true,
      createdAt: input.now,
      updatedAt: input.now,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      deletedAt: null,
      deletedBy: null,
      version: 1,
    });
  }

  static restore(state: UserState): User {
    return new User({ ...state });
  }

  rename(name: string, actorId: string, now: Date): void {
    const normalized = normalizeName(name);
    if (normalized.length === 0) {
      throw new ValidationError('Name is required');
    }
    this.state.name = normalized;
    this.touch(actorId, now);
  }

  softDelete(actorId: string, now: Date): void {
    if (this.state.deletedAt) {
      return;
    }
    this.state.deletedAt = now;
    this.state.deletedBy = actorId;
    this.state.isActive = false;
    this.touch(actorId, now);
  }

  snapshot(): UserState {
    return { ...this.state };
  }

  private touch(actorId: string, now: Date): void {
    this.state.updatedAt = now;
    this.state.updatedBy = actorId;
    this.state.version += 1;
  }
}
