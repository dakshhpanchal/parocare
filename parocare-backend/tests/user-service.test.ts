import { describe, expect, it } from 'vitest';

import { Permission } from '../src/shared/auth/permissions.js';
import {
  AuthorizationError,
  ConcurrentModificationError,
  DuplicateError,
  NotFoundError,
} from '../src/shared/errors/domain-error.js';
import { UserService } from '../src/modules/users/application/user-service.js';
import {
  actor,
  DirectUnitOfWork,
  RecordingAuditLog,
  RecordingOutbox,
  FakeClock,
  FakeHasher,
  InMemoryUserRepository,
  NoopLogger,
  SequenceIds,
} from './fakes.js';

const now = new Date('2026-01-31T14:30:00.000Z');
const firstId = '11111111-1111-4111-8111-111111111111';
const secondId = '22222222-2222-4222-8222-222222222222';
const thirdId = '33333333-3333-4333-8333-333333333333';

function serviceFor(permissions = actor().permissions) {
  const users = new InMemoryUserRepository();
  const audit = new RecordingAuditLog();
  const outbox = new RecordingOutbox();
  const service = new UserService(
    users,
    new FakeHasher(),
    new FakeClock(now),
    new SequenceIds([firstId, secondId, thirdId]),
    new NoopLogger(),
    new DirectUnitOfWork(),
    audit,
    outbox,
  );
  return { service, users, audit, outbox, current: actor({ permissions }) };
}

const password = 'correct-horse';

describe('UserService', () => {
  it('creates a user in the actor tenant and stores a hash', async () => {
    const { service, users, audit, outbox, current } = serviceFor();

    const created = await service.create(current, {
      email: 'Ada@Example.com',
      name: 'Ada',
      password,
    });

    expect(created.id).toBe(firstId);
    expect(created.email).toBe('ada@example.com');
    expect(created.createdAt).toBe(now.toISOString());
    expect(JSON.stringify(created)).not.toContain(password);
    const stored = await users.findByEmail(current.tenantId, 'ada@example.com');
    expect(stored?.snapshot().tenantId).toBe(current.tenantId);
    expect(stored?.snapshot().passwordHash).toBe(`hashed:${password}`);
    expect(audit.entries).toMatchObject([{ action: 'identity.user.created', entityId: firstId }]);
    expect(outbox.events).toMatchObject([
      { type: 'identity.user.created', payload: { userId: firstId } },
    ]);
  });

  it('rejects a missing permission', async () => {
    const { service, current } = serviceFor([Permission.UsersRead]);

    await expect(
      service.create(current, { email: 'ada@example.com', name: 'Ada', password }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('rejects a duplicate email inside the tenant', async () => {
    const { service, current } = serviceFor();
    await service.create(current, { email: 'ada@example.com', name: 'Ada', password });

    await expect(
      service.create(current, { email: 'ADA@example.com', name: 'Ada Again', password }),
    ).rejects.toBeInstanceOf(DuplicateError);
  });

  it('rejects a stale version and hides soft-deleted users', async () => {
    const { service, current } = serviceFor();
    await service.create(current, { email: 'ada@example.com', name: 'Ada', password });

    await service.update(current, firstId, { name: 'Ada Lovelace', version: 1 });
    await expect(
      service.update(current, firstId, { name: 'Stale', version: 1 }),
    ).rejects.toBeInstanceOf(ConcurrentModificationError);

    await service.softDelete(current, firstId);
    await expect(service.getById(current, firstId)).rejects.toBeInstanceOf(NotFoundError);
    const recreated = await service.create(current, {
      email: 'ada@example.com',
      name: 'Ada',
      password,
    });
    expect(recreated.id).toBe(secondId);
  });

  it('lists only the actor tenant and paginates', async () => {
    const { service, users, current } = serviceFor();
    await service.create(current, { email: 'ada@example.com', name: 'Ada', password });
    await service.create(current, { email: 'grace@example.com', name: 'Grace', password });
    const otherTenant = actor({
      tenantId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      requestId: 'req-2',
    });
    await service.create(otherTenant, { email: 'ada@example.com', name: 'Other Ada', password });

    const page = await service.list(current, {
      page: 1,
      pageSize: 1,
      sort: 'email',
      direction: 'asc',
    });

    expect(page.totalItems).toBe(2);
    expect(page.items.map((item) => item.email)).toEqual(['ada@example.com']);
    expect(await users.findById(otherTenant.tenantId, firstId)).toBeNull();
  });
});
