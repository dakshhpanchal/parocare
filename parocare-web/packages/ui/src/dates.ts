/**
 * The one way dates and times are written on every screen:
 * "2 Feb 2026", "Mon 2 Feb", "9:00 AM", "2 Feb 2026, 9:00 AM".
 */

const DAY = 24 * 60;

const calendar = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

const weekday = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** A calendar date ("2026-02-02") has no timezone, so it is written as it is: "2 Feb 2026". */
export function dateText(date: string | null | undefined): string {
  if (!date) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  return calendar.format(new Date(`${date}T00:00:00Z`)).replace(/\./g, '');
}

/** "Mon 2 Feb". */
export function weekdayText(date: string): string {
  return weekday
    .format(new Date(`${date}T00:00:00Z`))
    .replace(',', '')
    .replace(/\./g, '');
}

/** Minutes after midnight as "9:00 AM". Past midnight wraps to the next day's clock. */
export function clockText(minute: number): string {
  const value = ((minute % DAY) + DAY) % DAY;
  const hour = Math.floor(value / 60);
  const rest = String(value % 60).padStart(2, '0');
  return `${hour % 12 === 0 ? 12 : hour % 12}:${rest} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** A moment (an ISO instant) in the reader's own timezone: "2 Feb 2026, 9:00 AM". */
export function momentText(iso: string | null | undefined): string {
  if (!iso) return '';
  const moment = new Date(iso);
  if (Number.isNaN(moment.getTime())) return iso;
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(moment);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const date = `${part('year')}-${part('month')}-${part('day')}`;
  return `${dateText(date)}, ${clockText(Number(part('hour')) * 60 + Number(part('minute')))}`;
}
