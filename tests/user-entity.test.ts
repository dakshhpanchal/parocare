import { describe, expect, it } from 'vitest';

import { ValidationError } from '../src/shared/errors/domain-error.js';
import { User } from '../src/modules/users/domain/user.js';

const now = new Date('2026-01-31T14:30:00.000Z');

function createUser(email = 'Ada@Example.com'): User {
  return User.create({
    id: '11111111-1111-4111-8111-111111111111',
    tenantId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    email,
    name: ' Ada Lovelace ',
    passwordHash: 'hashed',
    actorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    now,
  });
}

describe('User', () => {
  it('normalizes email and name and starts at version 1', () => {
    const state = createUser().snapshot();

    expect(state.email).toBe('ada@example.com');
    expect(state.name).toBe('Ada Lovelace');
    expect(state.version).toBe(1);
    expect(state.isActive).toBe(true);
    expect(state.deletedAt).toBeNull();
  });

  it('rejects an email without a domain separator', () => {
    expect(() => createUser('not-an-email')).toThrow(ValidationError);
  });

  it('bumps version when renamed and when soft deleted', () => {
    const user = createUser();
    const later = new Date('2026-02-01T00:00:00.000Z');

    user.rename('Ada', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', later);
    expect(user.snapshot().version).toBe(2);
    expect(user.snapshot().name).toBe('Ada');

    user.softDelete('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', later);
    const state = user.snapshot();
    expect(state.version).toBe(3);
    expect(state.isActive).toBe(false);
    expect(state.deletedAt).toEqual(later);
    expect(state.deletedBy).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  });
});
