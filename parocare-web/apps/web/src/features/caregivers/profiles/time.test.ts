import { describe, expect, it } from 'vitest';

import { credentialSummary } from './model';
import { ALL_DAY, endsAtMidnight, fromRows, problemsIn, toRows, toTime } from './time';

const times = (start: string, end: string) => ({ allDay: false, start, end });
const monday = (start: string, end: string) => ({ weekday: 1, ...times(start, end) });
const off = { date: '2026-02-13', available: false };

describe('availability times', () => {
  it('writes the end of a day as midnight and reads it back', () => {
    expect(toTime(1440)).toBe('00:00');
    const stored = {
      version: 1,
      weekly: [{ weekday: 1, startMinute: 1320, endMinute: 1440 }],
      exceptions: [],
    };

    const rows = toRows(stored);

    expect(rows.weekly).toEqual([monday('22:00', '00:00')]);
    expect(endsAtMidnight(rows.weekly[0]!)).toBe(true);
    expect(fromRows(rows.weekly, rows.exceptions)?.weekly).toEqual(stored.weekly);
  });

  it('shows a whole day as all day, without changing what is stored', () => {
    const stored = {
      version: 1,
      weekly: [{ weekday: 0, startMinute: 0, endMinute: 1440 }],
      exceptions: [{ ...off, startMinute: 0, endMinute: 1440 }],
    };
    const rows = toRows(stored);
    expect(rows.weekly).toEqual([{ weekday: 0, ...ALL_DAY }]);
    expect(rows.exceptions).toEqual([{ ...off, ...ALL_DAY }]);
    const { version: _, ...unchanged } = stored;
    expect(fromRows(rows.weekly, rows.exceptions)).toEqual(unchanged);
  });

  it('does not call a day that starts later or ends earlier all day', () => {
    const weekly = [
      { weekday: 1, startMinute: 0, endMinute: 1439 },
      { weekday: 1, startMinute: 1, endMinute: 1440 },
    ];
    expect(toRows({ version: 1, weekly, exceptions: [] }).weekly.map((row) => row.allDay)).toEqual([
      false,
      false,
    ]);
  });

  it.each([
    ['22:00', '06:00', 'it ends at 06:00, before it starts at 22:00. For hours that pass midnight'],
    ['17:00', '09:00', 'it ends at 09:00, before it starts at 17:00'],
    ['09:00', '09:00', 'it starts and ends at 09:00'],
    ['', '09:00', 'enter the start time'],
    ['09:00', '', 'enter the end time'],
    ['', '', 'enter the start and end times, or tick “All day”'],
  ])('refuses %s to %s, naming the row, the day and why', (start, end, reason) => {
    const weekly = [monday('09:00', '17:00'), { weekday: 2, ...times(start, end) }];
    expect(fromRows(weekly, [])).toBeNull();
    const problems = problemsIn(weekly, []);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`Weekly row 2, Tuesday: ${reason}`);
  });

  it('names every wrong row, and the date of an exception', () => {
    const problems = problemsIn(
      [monday('', '')],
      [
        { ...off, ...times('12:00', '10:00') },
        { ...off, date: '', ...ALL_DAY },
      ],
    );
    expect(problems.map((problem) => problem.split(':')[0])).toEqual([
      'Weekly row 1, Monday',
      'Exception 1, Feb 13, 2026',
      'Exception 2, no date',
    ]);
    expect(problems[2]).toContain('choose a date');
  });
});

describe('the credential badge', () => {
  const none = { missingMandatory: 0, expired: 0, notYetValid: 0, expiring: 0 };
  it.each([
    [none, 'Nothing due', 'success'],
    [{ ...none, notYetValid: 1 }, '1 not yet valid', 'warning'],
    [{ ...none, notYetValid: 1, expiring: 2 }, '1 not yet valid', 'warning'],
    [{ ...none, notYetValid: 1, expired: 2 }, '2 expired', 'error'],
    [{ ...none, notYetValid: 1, missingMandatory: 1 }, '1 required missing', 'error'],
  ] as const)('%j', (summary, label, tone) => {
    expect(credentialSummary(summary)).toEqual({ label, tone });
  });
  it('is absent for those who may not read credentials', () => {
    expect(credentialSummary(null)).toBeNull();
  });
});
