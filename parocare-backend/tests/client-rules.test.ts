import { describe, expect, it } from 'vitest';

import {
  assertStatusChange,
  CLIENT_STATUSES,
  missingDetails,
  sameContact,
  type ClientStatus,
} from '../src/modules/clients/domain/client.js';
import { likelyDuplicates } from '../src/modules/clients/domain/duplicates.js';
import { phoneKey } from '../src/shared/text/keys.js';

const allowed: Record<ClientStatus, ClientStatus[]> = {
  inquiry: ['active', 'discharged'],
  active: ['on_hold', 'hospitalized', 'discharged'],
  on_hold: ['active', 'hospitalized', 'discharged'],
  hospitalized: ['active', 'on_hold', 'discharged'],
  discharged: ['active'],
};
const pairs = CLIENT_STATUSES.flatMap((from) => CLIENT_STATUSES.map((to) => [from, to] as const));

describe('client status changes', () => {
  it.each(pairs)('from %s to %s', (from, to) => {
    const change = () => assertStatusChange(from, to, 'Family called');
    if (allowed[from].includes(to)) {
      expect(change).not.toThrow();
    } else {
      expect(change).toThrow(from === to ? /already/ : /can’t go from/);
    }
  });

  it('needs a reason', () => {
    expect(() => assertStatusChange('active', 'on_hold', '  ')).toThrow(/reason/);
  });
});

describe('likely duplicate clients', () => {
  const margaret = { name: 'Margaret Chen', dateOfBirth: '1942-03-12', phones: ['604-555-0100'] };
  const matches = (over: Partial<typeof margaret> | { dateOfBirth: null }) =>
    likelyDuplicates({ ...margaret, phones: [], ...over }, [margaret]).length === 1;

  it.each([
    ['the same name and birth date', {}, true],
    ['other capitals and spacing', { name: '  margaret   CHEN ' }, true],
    ['a blank birth date', { dateOfBirth: null }, true],
    ['another birth date', { dateOfBirth: '1950-01-01' }, false],
    [
      'another birth date but a shared phone',
      { dateOfBirth: '1950-01-01', phones: ['+1 (604) 555-0100'] },
      true,
    ],
    ['another name on the same phone', { name: 'Henry Chen', phones: ['604-555-0100'] }, false],
  ])('%s', (_, over, expected) => {
    expect(matches(over)).toBe(expected);
  });

  it('matches a record whose own birth date is blank', () => {
    const saved = { ...margaret, dateOfBirth: null, phones: [] };
    expect(likelyDuplicates(margaret, [saved])).toEqual([saved]);
  });
});

describe('contacts', () => {
  const david = { name: 'David Chen', phone: '604-555-0100', email: 'david@example.com' };

  it.each([
    ['the phone written another way', { phone: '+1 604 555 0100', email: null }, true],
    ['the email in capitals', { phone: null, email: 'David@Example.com' }, true],
    ['only a name', { phone: null, email: null }, false],
    ['other details', { phone: '604-555-0199', email: null }, false],
    ['another person', { ...david, name: 'Amy Chen' }, false],
  ])('compares %s', (_, over, expected) => {
    expect(sameContact(david, { ...david, ...over })).toBe(expected);
  });

  it('treats two bare names as one', () => {
    const bare = { name: 'Amy', phone: null, email: null };
    expect(sameContact(bare, { ...bare, name: ' amy ' })).toBe(true);
  });

  it('reads phone numbers', () => {
    expect(['604.555.0100', '1 604 555 0100', '555-0100', 'n/a', '', null].map(phoneKey)).toEqual([
      '6045550100',
      '6045550100',
      '5550100',
      null,
      null,
      null,
    ]);
  });

  it('names what an active client is missing', () => {
    expect(missingDetails([], 0)).toEqual(['address', 'contact']);
    expect(missingDetails([{ phone: 'n/a', email: null }], 1)).toEqual(['contact']);
    expect(missingDetails([{ phone: null, email: 'a@example.com' }], 1)).toEqual([]);
  });
});
