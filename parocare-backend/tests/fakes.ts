import type { AuditEntry, AuditLog } from '../src/shared/audit/audit-log.js';
import type { DomainEvent, Outbox } from '../src/shared/outbox/outbox.js';
import type { UnitOfWork } from '../src/shared/persistence/unit-of-work.js';
import { Permission } from '../src/shared/auth/permissions.js';
import type { PasswordHasher } from '../src/shared/auth/password-hasher.js';
import type { Clock } from '../src/shared/clock/clock.js';
import { DuplicateError } from '../src/shared/errors/domain-error.js';
import type { ActorContext } from '../src/shared/http/actor.js';
import type { IdGenerator } from '../src/shared/ids/id-generator.js';
import type { Logger } from '../src/shared/logging/logger.js';
import type {
  UserListQuery,
  UserListResult,
  UserRepository,
} from '../src/modules/users/domain/user-repository.js';
import { User, type UserState } from '../src/modules/users/domain/user.js';

export class FakeClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return this.current;
  }

  advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

export class SequenceIds implements IdGenerator {
  private index = 0;

  constructor(private readonly values: readonly string[]) {}

  uuid(): string {
    const value = this.values[this.index];
    this.index += 1;
    if (!value) {
      throw new Error('SequenceIds has no more values');
    }
    return value;
  }
}

export class FakeHasher implements PasswordHasher {
  async hash(plain: string): Promise<string> {
    return `hashed:${plain}`;
  }

  async verify(plain: string, hash: string): Promise<boolean> {
    return hash === `hashed:${plain}`;
  }
}

export class NoopLogger implements Logger {
  info(): void {}

  error(): void {}
}

/** Runs work directly. Rollback is covered by the database tests. */
export class DirectUnitOfWork implements UnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T> {
    return work();
  }
}

export class RecordingAuditLog implements AuditLog {
  readonly entries: AuditEntry[] = [];

  async record(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
  }
}

export class RecordingOutbox implements Outbox {
  readonly events: DomainEvent[] = [];

  async publish(event: DomainEvent): Promise<void> {
    this.events.push(event);
  }
}

export function actor(overrides: Partial<ActorContext> = {}): ActorContext {
  return {
    actorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    tenantId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    permissions: [
      Permission.UsersCreate,
      Permission.UsersRead,
      Permission.UsersUpdate,
      Permission.UsersDelete,
    ],
    requestId: 'req-1',
    ...overrides,
  };
}

function matchesSearch(state: UserState, search: string | undefined): boolean {
  if (!search) {
    return true;
  }
  const needle = search.toLowerCase();
  return state.name.toLowerCase().includes(needle) || state.email.toLowerCase().includes(needle);
}

function compareUsers(left: UserState, right: UserState, query: UserListQuery): number {
  const direction = query.direction === 'asc' ? 1 : -1;
  let result: number;
  if (query.sort === 'name') {
    result = left.name.localeCompare(right.name);
  } else if (query.sort === 'email') {
    result = left.email.localeCompare(right.email);
  } else {
    result = left.createdAt.getTime() - right.createdAt.getTime();
  }
  if (result === 0) {
    return left.id.localeCompare(right.id);
  }
  return result * direction;
}

export class InMemoryUserRepository implements UserRepository {
  private readonly rows: User[] = [];

  async save(user: User): Promise<void> {
    const state = user.snapshot();
    const duplicate = this.rows.some((row) => {
      const current = row.snapshot();
      return (
        current.tenantId === state.tenantId &&
        current.email === state.email &&
        current.deletedAt === null
      );
    });
    if (duplicate) {
      throw new DuplicateError('User', 'email');
    }
    this.rows.push(User.restore(state));
  }

  async update(user: User, expectedVersion: number): Promise<boolean> {
    const next = user.snapshot();
    const index = this.rows.findIndex((row) => {
      const current = row.snapshot();
      return (
        current.id === next.id &&
        current.tenantId === next.tenantId &&
        current.deletedAt === null &&
        current.version === expectedVersion
      );
    });
    const existing = this.rows[index];
    if (index === -1 || !existing) {
      return false;
    }
    this.rows[index] = User.restore(next);
    return true;
  }

  async findById(tenantId: string, id: string): Promise<User | null> {
    const match = this.rows.find((row) => {
      const state = row.snapshot();
      return state.tenantId === tenantId && state.id === id && state.deletedAt === null;
    });
    return match ? User.restore(match.snapshot()) : null;
  }

  async findByEmail(tenantId: string, email: string): Promise<User | null> {
    const match = this.rows.find((row) => {
      const state = row.snapshot();
      return state.tenantId === tenantId && state.email === email && state.deletedAt === null;
    });
    return match ? User.restore(match.snapshot()) : null;
  }

  async list(tenantId: string, query: UserListQuery): Promise<UserListResult> {
    const items = this.rows
      .map((row) => row.snapshot())
      .filter((state) => state.tenantId === tenantId && state.deletedAt === null)
      .filter((state) => matchesSearch(state, query.search))
      .sort((left, right) => compareUsers(left, right, query));
    const offset = (query.page - 1) * query.pageSize;
    return {
      items: items.slice(offset, offset + query.pageSize).map((state) => User.restore(state)),
      totalItems: items.length,
    };
  }
}
