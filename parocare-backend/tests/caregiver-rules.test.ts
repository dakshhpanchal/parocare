import { describe, expect, it } from 'vitest';

import {
  assertAvailability,
  assertReachable,
  type Availability,
} from '../src/modules/caregivers/domain/caregiver.js';

type Rows = Pick<Availability, 'weekly' | 'exceptions'>;
const weekly = (startMinute: number, endMinute: number): Rows => ({
  weekly: [
    { weekday: 1, startMinute: 540, endMinute: 1020 },
    { weekday: 2, startMinute, endMinute },
  ],
  exceptions: [],
});

describe('availability rows', () => {
  it.each([
    ['all day', 0, 1440],
    ['ending at midnight', 1320, 1440],
    ['an ordinary day', 540, 1020],
  ])('accepts %s', (_, start, end) => {
    expect(() => assertAvailability(weekly(start, end))).not.toThrow();
  });

  it.each([
    [1320, 360, 'it ends at 06:00, before it starts at 22:00. Split hours that pass midnight'],
    [1020, 540, 'it ends at 09:00, before it starts at 17:00'],
    [540, 540, 'it starts and ends at 09:00'],
    [1440, 1440, 'it starts and ends at midnight'],
    [1320, 1800, 'the times have to be within one day'],
  ])('refuses %i to %i, naming the row, the day and why', (start, end, reason) => {
    expect(() => assertAvailability(weekly(start, end))).toThrow(
      `Weekly pattern, row 2 (Tuesday): ${reason}`,
    );
  });

  it('names the date of an exception', () => {
    const exceptions = [{ date: '2026-02-13', available: true, startMinute: 600, endMinute: 540 }];
    expect(() => assertAvailability({ weekly: [], exceptions })).toThrow(
      'Dated exceptions, row 1 (2026-02-13): it ends at 09:00, before it starts at 10:00',
    );
  });
});

describe('contact details', () => {
  const person = { phone: '604-555-0100', email: null, userId: null };

  it.each([null, '', 'n/a', '911'])('needs a phone number, not %j', (phone) => {
    expect(() => assertReachable({ ...person, phone })).toThrow('phone number');
  });

  it('needs an email only with a sign-in account', () => {
    expect(() => assertReachable(person)).not.toThrow();
    expect(() => assertReachable({ ...person, userId: 'account' })).toThrow('email address');
    expect(() =>
      assertReachable({ ...person, userId: 'account', email: 'a@example.test' }),
    ).not.toThrow();
  });
});
