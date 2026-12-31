import { describe, expect, it } from 'vitest';

import { addDays, dayLabel, timeRange, timesInWords, timesProblem, toMinutes } from './clock-text';

describe('clock text', () => {
  it('ends a visit the next day only when told to', () => {
    expect(toMinutes('09:00', '11:00', false)).toEqual({ startMinute: 540, endMinute: 660 });
    expect(toMinutes('23:00', '06:00', true)).toEqual({ startMinute: 1380, endMinute: 1800 });
    expect(toMinutes('22:00', '00:00', true)).toEqual({ startMinute: 1320, endMinute: 1440 });
    expect(toMinutes('11:00', '10:00', false)).toEqual({ startMinute: 660, endMinute: 600 });
  });

  it.each([
    ['09:00', '11:00', false, null],
    ['23:00', '06:00', true, null],
    ['22:00', '00:00', true, null],
    ['11:00', '10:59', true, null],
    ['11:00', '10:00', false, /Tick “Ends next day”/],
    ['22:00', '00:00', false, /Tick “Ends next day”/],
    ['08:00', '08:00', false, /are the same/],
    ['08:00', '08:00', true, /are the same/],
    ['09:00', '11:00', true, /shorter than 24 hours/],
  ])('%s to %s, next day %s: %s', (start, end, nextDay, problem) => {
    const found = timesProblem(toMinutes(start, end, nextDay));
    if (problem) {
      expect(found).toMatch(problem);
    } else {
      expect(found).toBeNull();
    }
  });

  it('says a time in words, so 2 AM is not taken for 2 PM', () => {
    const words = (start: string, end: string, nextDay = false) =>
      timesInWords(toMinutes(start, end, nextDay));
    expect(words('14:00', '16:30')).toBe('2:00 PM to 4:30 PM, 2 hours 30 minutes');
    expect(words('02:00', '03:01')).toBe('2:00 AM to 3:01 AM, 1 hour 1 minute');
    expect(words('00:00', '12:00')).toBe('12:00 AM to 12:00 PM, 12 hours');
    expect(words('23:00', '06:00', true)).toBe('11:00 PM to 6:00 AM the next day, 7 hours');
    expect(words('09:00', '09:45')).toBe('9:00 AM to 9:45 AM, 45 minutes');
  });

  it('shows overnight visits plainly', () => {
    expect(timeRange({ startMinute: 1380, endMinute: 1800 })).toBe('11:00 PM–6:00 AM (next day)');
    expect(timeRange({ startMinute: 1320, endMinute: 1440 })).toBe('10:00 PM–12:00 AM');
  });

  it('counts dates without a timezone', () => {
    expect(addDays('2026-03-07', 2)).toBe('2026-03-09');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(dayLabel('2026-02-02')).toMatch(/Mon/);
  });
});
