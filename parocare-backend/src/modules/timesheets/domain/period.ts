import { addDays, daysBetween } from '../../../shared/eligibility/dates.js';
import type { RecordMeta } from '../../../shared/persistence/record-store.js';

export const PERIOD_KINDS = ['weekly', 'biweekly', 'semimonthly'] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];

export type Span = { startsOn: string; endsOn: string };

function lastOfMonth(date: string): string {
  const [year, month] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** The pay period a date falls in. Weekly and two-weekly periods count from the anchor. */
export function periodOf(date: string, kind: PeriodKind, anchor: string): Span {
  if (kind === 'semimonthly') {
    const first = `${date.slice(0, 8)}01`;
    return date.slice(8) <= '15'
      ? { startsOn: first, endsOn: `${date.slice(0, 8)}15` }
      : { startsOn: `${date.slice(0, 8)}16`, endsOn: lastOfMonth(date) };
  }
  const length = kind === 'weekly' ? 7 : 14;
  const offset = daysBetween(anchor, date);
  const startsOn = addDays(anchor, Math.floor(offset / length) * length);
  return { startsOn, endsOn: addDays(startsOn, length - 1) };
}

/** The periods ending on or before the one containing `date`, newest first. */
export function recentPeriods(date: string, kind: PeriodKind, anchor: string, count: number) {
  const periods: Span[] = [];
  let at = date;
  for (let index = 0; index < count; index += 1) {
    const period = periodOf(at, kind, anchor);
    periods.push(period);
    at = addDays(period.startsOn, -1);
  }
  return periods;
}

export type Period = RecordMeta &
  Span & {
    status: 'submitted' | 'approved';
    submittedAt: Date | null;
    submittedBy: string | null;
    approvedAt: Date | null;
    approvedBy: string | null;
    /**
     * Travel minutes by visit, as submitted; null minutes were unknown, and are not paid. Later
     * changes to areas or drive times leave them alone. Null only when an older version of the
     * API submitted the period.
     */
    travelByVisit: Record<string, number | null> | null;
    /** Normal travel when it was submitted: invoices bill what is above it. */
    normalTravelMinutes: number | null;
    /**
     * Whether an approved period's stored travel is known to be right: it matched what was paid, a
     * person has to review it, or a person entered it. Null on an approved period means an older
     * version approved it and it was never compared, which is treated as needing review.
     */
    travelCheck: 'matched' | 'review' | 'verified' | null;
  };

/** Approved, but nobody knows which travel its pay stood for. Extra travel is not billed for it. */
export const travelInDoubt = (period: Period) =>
  period.status === 'approved' &&
  period.travelCheck !== 'matched' &&
  period.travelCheck !== 'verified';

export type Line = RecordMeta & {
  periodId: string;
  caregiverId: string;
  engagement: 'employee' | 'contractor';
  visits: number;
  scheduledMinutes: number;
  actualMinutes: number;
  payableMinutes: number;
  /** Estimated travel between visits on the same day. Paid with the hours. */
  travelMinutes: number;
  payRateCents: number | null;
  payCents: number | null;
};
