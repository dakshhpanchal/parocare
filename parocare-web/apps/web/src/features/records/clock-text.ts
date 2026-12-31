import { formatDate } from './values';

/** Times arrive as the agency's wall clock and are shown as they are, never converted. */

const DAY = 24 * 60;

export function timeText(minute: number): string {
  const value = minute % DAY;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${pad(Math.floor(value / 60))}:${pad(value % 60)}`;
}

export function timeRange(visit: { startMinute: number; endMinute: number }): string {
  const overnight = visit.endMinute > DAY ? ' (next day)' : '';
  return `${timeText(visit.startMinute)}–${timeText(visit.endMinute)}${overnight}`;
}

type Times = { startMinute: number; endMinute: number };

/** "14:30" as minutes after midnight. */
export function minuteOf(time: string): number {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return hour * 60 + minute;
}

/** Minutes of a visit. It ends the next day only when someone said so, never by assumption. */
export function toMinutes(start: string, end: string, nextDay: boolean): Times {
  return { startMinute: minuteOf(start), endMinute: minuteOf(end) + (nextDay ? DAY : 0) };
}

export function endsNextDay(visit: { endMinute: number }): boolean {
  return visit.endMinute >= DAY;
}

/** Why a visit cannot have these times, or null when it can. */
export function timesProblem({ startMinute, endMinute }: Times): string | null {
  const length = endMinute - startMinute;
  if (length % DAY === 0) {
    return 'The start and end time are the same';
  }
  if (length < 0) {
    return 'The end is before the start. Tick “Ends next day” if the visit runs overnight';
  }
  return length > DAY
    ? 'A visit must be shorter than 24 hours. Untick “Ends next day” if it ends the same day'
    : null;
}

/** "2:00 PM to 4:30 PM, 2 hours 30 minutes", so a mistyped time stands out. */
export function timesInWords({ startMinute, endMinute }: Times): string {
  const clock = (value: number) => {
    const minute = value % DAY;
    const hour = Math.floor(minute / 60);
    return `${hour % 12 || 12}:${String(minute % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
  };
  const count = (value: number, unit: string) =>
    value === 0 ? '' : `${value} ${unit}${value === 1 ? '' : 's'}`;
  const length = endMinute - startMinute;
  const lasts = [count(Math.floor(length / 60), 'hour'), count(length % 60, 'minute')]
    .filter(Boolean)
    .join(' ');
  const nextDay = endsNextDay({ endMinute }) ? ' the next day' : '';
  return `${clock(startMinute)} to ${clock(endMinute)}${nextDay}, ${lasts}`;
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function dayLabel(date: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
}

export function hoursText(minutes: number): string {
  return `${Math.round((minutes / 60) * 100) / 100}h`;
}

/** "45 min", or "13 h 12 min" once it is an hour or more. */
export function durationText(total: number): string {
  const value = Math.abs(total);
  if (value < 60) return `${value} min`;
  const rest = value % 60;
  return rest === 0 ? `${Math.floor(value / 60)} h` : `${Math.floor(value / 60)} h ${rest} min`;
}

/** "2026-02-02 14:30" in the agency's time, as "2 Feb 2026, 2:30 PM". */
export function wallText(text: string | null | undefined): string {
  if (!text) return '';
  const [date = '', clock = '00:00'] = text.split(' ');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return text;
  return `${formatDate(date)}, ${timeText(minuteOf(clock.slice(0, 5)))}`;
}

type PressPlace = {
  status: 'inside' | 'outside' | 'missing' | 'unpinned';
  distanceMeters: number | null;
} | null;

/** "At the address", "1.2 km away", or empty where location is not checked. */
export function placeText(place: PressPlace | undefined): string {
  if (!place) return '';
  if (place.status === 'missing') return 'No location shared';
  if (place.status === 'unpinned') return 'Address not pinned, so not compared';
  const away = place.distanceMeters ?? 0;
  const distance = away >= 1000 ? `${(away / 1000).toFixed(1)} km` : `${away} m`;
  return place.status === 'inside'
    ? `At the address (${distance})`
    : `${distance} from the address`;
}
