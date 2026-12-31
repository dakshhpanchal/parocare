import { describe, expect, it } from 'vitest';

import { billedMinutes } from '../src/modules/billing/domain/billing.js';
import { overtimeByCaregiver } from '../src/modules/timesheets/application/timesheet-service.js';
import type { WorkedVisit } from '../src/modules/verification/application/review-service.js';

describe('rounding a billed visit (review 9.15)', () => {
  const rule = (roundingMethod: 'up' | 'nearest' | 'down') => ({
    minimumMinutes: null,
    roundingMinutes: 15,
    roundingMethod,
  });

  it.each([
    ['up', 52, 60],
    ['nearest', 52, 45],
    ['nearest', 53, 60],
    ['down', 59, 45],
    ['down', 5, 15],
  ] as const)('rounds %s: %i minutes bill as %i', (method, minutes, billed) => {
    expect(billedMinutes(rule(method), minutes)).toBe(billed);
  });

  it('bills nothing for a visit not worked', () => {
    expect(billedMinutes(rule('down'), 0)).toBe(0);
  });
});

describe('overtime estimate (review 9.12)', () => {
  const day = (
    date: string,
    actualMinutes: number,
    assignedAs: 'employee' | 'contractor' = 'employee',
  ) => ({ caregiverId: 'c1', assignedAs, date, actualMinutes, state: 'clean' }) as WorkedVisit;

  it('counts time over 8 hours a day', () => {
    expect(overtimeByCaregiver([day('2026-02-02', 600)]).get('c1')).toBe(120);
  });

  it('counts straight time over 40 hours a week, without counting a day twice', () => {
    const week = ['02', '03', '04', '05', '06', '07'].map((d) => day(`2026-02-${d}`, 480));
    expect(overtimeByCaregiver(week).get('c1')).toBe(480);
  });

  it('never counts a contractor', () => {
    expect(overtimeByCaregiver([day('2026-02-02', 700, 'contractor')]).get('c1')).toBeUndefined();
  });
});
