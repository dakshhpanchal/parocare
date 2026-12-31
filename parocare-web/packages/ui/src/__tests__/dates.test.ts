import { describe, expect, it } from 'vitest';
import { clockText, dateText, momentText, weekdayText } from '../dates';

describe('dates are written one way everywhere', () => {
  it('writes calendar dates as "2 Feb 2026"', () => {
    expect(dateText('2026-02-02')).toBe('2 Feb 2026');
    expect(dateText(null)).toBe('');
  });
  it('writes a day in a week as "Mon 2 Feb"', () => {
    expect(weekdayText('2026-02-02')).toBe('Mon 2 Feb');
  });
  it('writes clock times as "9:00 AM"', () => {
    expect([clockText(540), clockText(0), clockText(765), clockText(1500)]).toEqual([
      '9:00 AM',
      '12:00 AM',
      '12:45 PM',
      '1:00 AM',
    ]);
  });
  it('writes a moment as date and time', () => {
    expect(momentText('2026-02-02T17:30:00Z')).toMatch(/^\d{1,2} Feb 2026, \d{1,2}:\d{2} (AM|PM)$/);
  });
});
