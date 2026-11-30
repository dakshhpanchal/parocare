import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { schema, type AppDatabase } from '../src/database/schema.js';
import { DatabaseContext } from '../src/database/transaction.js';
import { DuplicateError } from '../src/shared/errors/domain-error.js';
import { DrizzleUserRepository } from '../src/modules/users/infrastructure/drizzle-user-repository.js';
import { UserDao } from '../src/modules/users/infrastructure/user.dao.js';
import { User } from '../src/modules/users/domain/user.js';

const tenantA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const tenantB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeUser(input: {
  id: string;
  email: string;
  name: string;
  tenantId?: string;
  now: Date;
}): User {
  return User.create({
    id: input.id,
    tenantId: input.tenantId ?? tenantA,
    email: input.email,
    name: input.name,
    passwordHash: 'hashed',
    actorId,
    now: input.now,
  });
}

describe('DrizzleUserRepository', () => {
  const client = new PGlite();
  let repository: DrizzleUserRepository;

  beforeAll(async () => {
    const sqlText = readFileSync(
      fileURLToPath(new URL('../src/database/migrations/0001_users.sql', import.meta.url)),
      'utf8',
    );
    await client.exec(sqlText);
    const db = drizzle(client, { schema });
    const context = new DatabaseContext(db as unknown as AppDatabase);
    repository = new DrizzleUserRepository(new UserDao(context));
  });

  afterAll(async () => {
    await client.close();
  });

  it('isolates tenants, enforces the partial unique email, and pages search results', async () => {
    const ada = makeUser({
      id: '11111111-1111-4111-8111-111111111111',
      email: 'ada@example.com',
      name: 'Ada',
      now: new Date('2026-01-01T00:00:00.000Z'),
    });
    const grace = makeUser({
      id: '22222222-2222-4222-8222-222222222222',
      email: 'grace@example.com',
      name: 'Grace',
      now: new Date('2026-02-01T00:00:00.000Z'),
    });
    const percent = makeUser({
      id: '33333333-3333-4333-8333-333333333333',
      email: 'percent@example.com',
      name: '100%',
      now: new Date('2026-03-01T00:00:00.000Z'),
    });

    await repository.save(ada);
    await repository.save(grace);
    await repository.save(percent);
    await expect(repository.save(ada)).rejects.toBeInstanceOf(DuplicateError);
    expect(await repository.findById(tenantB, ada.snapshot().id)).toBeNull();

    const loaded = await repository.findById(tenantA, ada.snapshot().id);
    expect(loaded?.snapshot().email).toBe('ada@example.com');
    loaded?.rename('Ada Lovelace', actorId, new Date('2026-04-01T00:00:00.000Z'));
    expect(await repository.update(loaded!, 1)).toBe(true);
    const stale = User.restore({ ...ada.snapshot(), version: 6, name: 'Stale' });
    expect(await repository.update(stale, 5)).toBe(false);

    const page = await repository.list(tenantA, {
      page: 1,
      pageSize: 1,
      sort: 'created_at',
      direction: 'desc',
    });
    expect(page.totalItems).toBe(3);
    expect(page.items.map((item) => item.snapshot().email)).toEqual(['percent@example.com']);
    const named = await repository.list(tenantA, {
      page: 1,
      pageSize: 10,
      sort: 'email',
      direction: 'asc',
      search: 'grace',
    });
    expect(named.totalItems).toBe(1);
    expect(named.items.map((item) => item.snapshot().email)).toEqual(['grace@example.com']);

    const literalPercent = await repository.list(tenantA, {
      page: 1,
      pageSize: 10,
      sort: 'name',
      direction: 'asc',
      search: '100%',
    });
    expect(literalPercent.items.map((item) => item.snapshot().name)).toEqual(['100%']);

    loaded?.softDelete(actorId, new Date('2026-05-01T00:00:00.000Z'));
    expect(await repository.update(loaded!, 2)).toBe(true);
    expect(await repository.findById(tenantA, ada.snapshot().id)).toBeNull();
    await repository.save(
      makeUser({
        id: '44444444-4444-4444-8444-444444444444',
        email: 'ada@example.com',
        name: 'Ada Again',
        now: new Date('2026-06-01T00:00:00.000Z'),
      }),
    );
    expect((await repository.findByEmail(tenantA, 'ada@example.com'))?.snapshot().name).toBe(
      'Ada Again',
    );
  });
});
