import { describe, expect, it } from 'vitest';

import { hasWarnings, rowsFor, searchVisits, toneOf, type Visit } from './model';

const visit = (over: Partial<Visit>) =>
  ({
    id: '1',
    clientId: 'c',
    clientName: 'Margaret',
    caregiverId: 'a',
    caregiverName: 'Asha',
    status: 'scheduled',
    problems: [],
    warnings: [],
    ...over,
  }) as Visit;

const problem = [{ code: 'timeOff', message: 'x' }];

describe('week rows', () => {
  it('shows a travel warning without calling it a problem', () => {
    const tight = visit({ warnings: [{ code: 'travelTight', message: 'Only 5 min' }] });
    expect(toneOf(tight)).toBe('assigned');
    expect(hasWarnings(tight)).toBe(true);
    expect(rowsFor('problems', [tight, visit({ id: '2' })])).toHaveLength(1);
    expect(hasWarnings(visit({ status: 'completed', warnings: tight.warnings }))).toBe(false);
  });

  it('names the state of a visit, worst first', () => {
    expect(toneOf(visit({}))).toBe('assigned');
    expect(toneOf(visit({ caregiverId: null }))).toBe('open');
    expect(toneOf(visit({ caregiverId: null, problems: problem }))).toBe('problem');
    expect(toneOf(visit({ status: 'cancelled', problems: problem }))).toBe('cancelled');
    expect(toneOf(visit({ status: 'completed' }))).toBe('done');
  });

  it('puts open shifts first in the caregiver view', () => {
    const rows = rowsFor('caregiver', [
      visit({}),
      visit({ id: '2', caregiverId: null, caregiverName: null }),
    ]);
    expect(rows.map((row) => row.label)).toEqual(['Open shifts', 'Asha']);
  });

  it('keeps a problem visit with no caregiver in the open list', () => {
    const broken = visit({ caregiverId: null, problems: problem });
    expect(rowsFor('open', [broken, visit({ id: '2' })])).toHaveLength(1);
    expect(rowsFor('open', [visit({ status: 'cancelled', caregiverId: null })])).toEqual([]);
  });
});

describe('schedule search', () => {
  it('matches client, caregiver or service, ignoring case', () => {
    const visits = [
      visit({ id: '1' }),
      visit({ id: '2', clientName: 'Helen', caregiverName: null, service: 'Bathing' }),
    ];
    expect(searchVisits(visits, 'asha').map((item) => item.id)).toEqual(['1']);
    expect(searchVisits(visits, ' BATH ').map((item) => item.id)).toEqual(['2']);
    expect(searchVisits(visits, '')).toHaveLength(2);
  });
});
