import { formatDate } from '../../records/values';
import type { Availability } from './model';

const DAY = 24 * 60;

export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

/** Midnight at the end of a day shows as 00:00, which time inputs can hold. */
export function toTime(minute: number): string {
  const value = minute % DAY;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${pad(Math.floor(value / 60))}:${pad(value % 60)}`;
}

function toMinute(time: string): number {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return hour * 60 + minute;
}

/** While `allDay` is on, the times are ignored. */
type Times = { allDay: boolean; start: string; end: string };
export type WeeklyRow = Times & { weekday: number };
export type ExceptionRow = Times & { date: string; available: boolean };

export const ALL_DAY: Times = { allDay: true, start: '00:00', end: '00:00' };
export const WORKING_DAY: Times = { allDay: false, start: '09:00', end: '17:00' };

/** An end of 00:00 is midnight at the end of the day. */
export const endsAtMidnight = (row: Times) => !row.allDay && toMinute(row.end || '1:00') === 0;

function range(row: Times) {
  if (row.allDay) {
    return { startMinute: 0, endMinute: DAY };
  }
  const end = toMinute(row.end);
  return { startMinute: toMinute(row.start), endMinute: end === 0 ? DAY : end };
}

export function toRows(availability: Availability) {
  const times = (item: { startMinute: number; endMinute: number }): Times => ({
    allDay: item.startMinute === 0 && item.endMinute === DAY,
    start: toTime(item.startMinute),
    end: toTime(item.endMinute),
  });
  return {
    weekly: availability.weekly.map((item) => ({ weekday: item.weekday, ...times(item) })),
    exceptions: availability.exceptions.map((item) => ({
      date: item.date,
      available: item.available,
      ...times(item),
    })),
  };
}

/** What is wrong with a row's times, or null. */
function timesProblem(row: Times): string | null {
  if (row.allDay) {
    return null;
  }
  if (!row.start || !row.end) {
    return row.start || row.end
      ? `enter the ${row.start ? 'end' : 'start'} time`
      : 'enter the start and end times, or tick “All day”';
  }
  const { startMinute, endMinute } = range(row);
  if (endMinute === startMinute) {
    return `it starts and ends at ${row.start}`;
  }
  return endMinute < startMinute
    ? `it ends at ${row.end}, before it starts at ${row.start}. For hours that pass midnight, end this day at 00:00 and add the rest to the next day`
    : null;
}

export const weeklyName = (row: WeeklyRow, index: number) =>
  `Weekly row ${index + 1}, ${WEEKDAYS[row.weekday]}`;
export const exceptionName = (row: ExceptionRow, index: number) =>
  `Exception ${index + 1}, ${formatDate(row.date) || 'no date'}`;

/** One message for each row that cannot be saved, naming the row, its day or date, and why. */
export function problemsIn(
  weekly: readonly WeeklyRow[],
  exceptions: readonly ExceptionRow[],
): string[] {
  const named = [
    ...weekly.map((row, index) => [weeklyName(row, index), timesProblem(row)] as const),
    ...exceptions.map(
      (row, index) =>
        [exceptionName(row, index), row.date ? timesProblem(row) : 'choose a date'] as const,
    ),
  ];
  return named.flatMap(([name, problem]) => (problem ? [`${name}: ${problem}.`] : []));
}

/** Null while `problemsIn` finds any. */
export function fromRows(weekly: readonly WeeklyRow[], exceptions: readonly ExceptionRow[]) {
  if (problemsIn(weekly, exceptions).length > 0) {
    return null;
  }
  return {
    weekly: weekly.map((row) => ({ weekday: row.weekday, ...range(row) })),
    exceptions: exceptions.map((row) => ({
      date: row.date,
      available: row.available,
      ...range(row),
    })),
  };
}
