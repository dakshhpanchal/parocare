/**
 * Conversions between instants and an agency's wall clock. Zone rules come from a bundled
 * database: Node's own copy can be out of date, and was wrong for BC after November 2026.
 */
import moment from 'moment-timezone';

import { MINUTES_PER_DAY } from '../eligibility/dates.js';

const MINUTE_MS = 60_000;

export type WallTime = { date: string; minute: number };

// Moment's lookup also accepts misspellings such as America_Vancouver.
const zoneNames = new Set(moment.tz.names());
export function isTimezone(name: string): boolean {
  return zoneNames.has(name);
}

/** Minutes to add to UTC to get the wall clock. */
function offsetMinutes(timezone: string, instant: number): number {
  const zone = moment.tz.zone(timezone);
  if (!zone) {
    throw new Error(`Unknown timezone ${timezone}`);
  }
  return -zone.utcOffset(instant);
}

export function toWall(timezone: string, instant: Date): WallTime {
  const ms = instant.getTime() + offsetMinutes(timezone, instant.getTime()) * MINUTE_MS;
  const iso = new Date(ms).toISOString();
  return {
    date: iso.slice(0, 10),
    minute: Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16)),
  };
}

/**
 * The instant of a wall-clock time. Minutes may run past midnight. A time skipped by a clock
 * change moves forward; a repeated one takes its first occurrence.
 */
export function toInstant(timezone: string, { date, minute }: WallTime): Date {
  const naive = Date.parse(`${date}T00:00:00Z`) + minute * MINUTE_MS;
  const day = MINUTES_PER_DAY * MINUTE_MS;
  const before = naive - offsetMinutes(timezone, naive - day) * MINUTE_MS;
  const after = naive - offsetMinutes(timezone, naive + day) * MINUTE_MS;
  const valid = [before, after].filter(
    (instant) => instant + offsetMinutes(timezone, instant) * MINUTE_MS === naive,
  );
  return new Date(valid.length > 0 ? Math.min(...valid) : before);
}

type Slot = { date: string; startMinute: number; endMinute: number };

/** Absolute minutes on one timeline, including skipped hours, repeats and overnight ends. */
export function resolvedRange(timezone: string, { date, startMinute, endMinute }: Slot) {
  return {
    startMinute: toInstant(timezone, { date, minute: startMinute }).getTime() / MINUTE_MS,
    endMinute: toInstant(timezone, { date, minute: endMinute }).getTime() / MINUTE_MS,
  };
}

export function elapsedMinutes(timezone: string, slot: Slot): number {
  const { startMinute, endMinute } = resolvedRange(timezone, slot);
  return endMinute - startMinute;
}

/** "2026-12-15 13:05", for showing without further conversion. */
export function wallText(timezone: string, instant: Date): string {
  const { date, minute } = toWall(timezone, instant);
  return `${date} ${timeText(minute)}`;
}

/** "4 Dec 2026", for a calendar date in a message. */
export function dayText(date: string): string {
  return moment.utc(date, 'YYYY-MM-DD', true).format('D MMM YYYY');
}

/** "9:30 AM", the way people read a time. */
export function clockText(minute: number): string {
  const value = ((minute % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hour = Math.floor(value / 60);
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}:${String(value % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** "Mon 21 Dec, 9:00 AM–10:30 AM", for a visit in a message. */
export function visitText(visit: { date: string; startMinute: number; endMinute: number }): string {
  const day = moment.utc(visit.date, 'YYYY-MM-DD', true).format('ddd D MMM');
  const nextDay = visit.endMinute > MINUTES_PER_DAY ? ' (ends next day)' : '';
  return `${day}, ${clockText(visit.startMinute)}–${clockText(visit.endMinute)}${nextDay}`;
}

export function timeText(minute: number): string {
  const value = ((minute % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${pad(Math.floor(value / 60))}:${pad(value % 60)}`;
}
