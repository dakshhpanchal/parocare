import { MINUTES_PER_DAY, weekday } from '../../../shared/eligibility/dates.js';
import {
  INVALID_DURATION,
  type EngagementPeriod,
  type FindingCode,
  type VisitSlot,
} from '../../../shared/eligibility/policy.js';
import { ValidationError } from '../../../shared/errors/domain-error.js';
import type { RecordMeta } from '../../../shared/persistence/record-store.js';
import type { AgencyTime } from '../../../shared/time/agency-clock.js';
import { elapsedMinutes, toInstant } from '../../../shared/time/zoned.js';

export const VISIT_STATUSES = ['scheduled', 'in_progress', 'completed', 'cancelled'] as const;
export const SCOPES = ['this', 'future', 'all'] as const;
export type Scope = (typeof SCOPES)[number];

export type VisitTerms = {
  locationId: string;
  startMinute: number;
  endMinute: number;
  service: string | null;
  instructions: string | null;
};

export type Visit = RecordMeta &
  VisitTerms & {
    clientId: string;
    date: string;
    seriesId: string | null;
    /** The date the series gave it, kept if the visit moves. */
    seriesDate: string | null;
    /** Edited on its own, so changes to the series leave it alone. */
    isException: boolean;
    status: (typeof VISIT_STATUSES)[number];
    caregiverId: string | null;
    assignedAs: EngagementPeriod['type'] | null;
    overrideCodes: FindingCode[];
    overrideReason: string | null;
    overrideBy: string | null;
    publishedAt: Date | null;
    /** Offers ran out with nobody found. */
    escalatedAt: Date | null;
    cancelReason: string | null;
    /** The office told the client about long travel, so the extra is billed. */
    extraTravelAgreed: boolean;
    /** What the family agreed when an EP1 visit was moved to another day. */
    moveNote: string | null;
    /** The staff member finding cover while nobody is assigned. */
    coverOwnerId: string | null;
  };

/** What a person changes about a visit by editing it. */
export type VisitEdit = VisitTerms & Pick<Visit, 'date' | 'caregiverId'>;

/** Why a visit was changed, with each changed field before and after. Only ever added to. */
export type VisitChangeEntry = RecordMeta & {
  visitId: string;
  reason: string;
  before: Partial<VisitEdit>;
  after: Partial<VisitEdit>;
  /** Assigned by the database, in the order entries were added. */
  seq?: number;
};

export type VisitSeries = RecordMeta &
  VisitTerms & {
    clientId: string;
    caregiverId: string | null;
    /** 0 is Sunday. */
    weekdays: number[];
    startsOn: string;
    endsOn: string | null;
    generatedThrough: string | null;
    /** The first part, when "this and future" split this one off it. */
    rootId: string | null;
  };

/** Blocks an authorized person may override with a reason. Never a clash or an exclusion. */
export const OVERRIDABLE: readonly FindingCode[] = ['credentialMissing', 'credentialExpired'];

export function slotOf(visit: Pick<Visit, 'date' | 'startMinute' | 'endMinute'>): VisitSlot {
  return { date: visit.date, startMinute: visit.startMinute, endMinute: visit.endMinute };
}

/** Whether a visit's time is up, also when it began the evening before. */
export function isOver(visit: Pick<Visit, 'date' | 'endMinute'>, now: AgencyTime): boolean {
  return toInstant(now.timezone, { date: visit.date, minute: visit.endMinute }) <= now.instant;
}

export function hasStarted(visit: Pick<Visit, 'date' | 'startMinute'>, now: AgencyTime): boolean {
  return toInstant(now.timezone, { date: visit.date, minute: visit.startMinute }) <= now.instant;
}

export function assertDuration(visit: VisitSlot, timezone: string): void {
  if (elapsedMinutes(timezone, visit) <= 0) {
    throw new ValidationError(visit.date + ': ' + INVALID_DURATION);
  }
}

export function assertTimes({
  startMinute,
  endMinute,
}: Pick<VisitTerms, 'startMinute' | 'endMinute'>): void {
  if (
    startMinute < 0 ||
    startMinute >= MINUTES_PER_DAY ||
    endMinute <= startMinute ||
    endMinute >= startMinute + MINUTES_PER_DAY
  ) {
    throw new ValidationError('A visit must end after it starts, and be shorter than 24 hours');
  }
}

const EDITED = [
  'date',
  'startMinute',
  'endMinute',
  'locationId',
  'service',
  'instructions',
  'caregiverId',
] as const;

/** Of what a person can edit, the fields that differ, as they are in `after`. */
export function editedFields(before: VisitEdit, after: VisitEdit): Partial<VisitEdit> {
  return Object.fromEntries(
    EDITED.filter((field) => before[field] !== after[field]).map((field) => [field, after[field]]),
  );
}

export function occursOn(series: VisitSeries, date: string): boolean {
  return (
    date >= series.startsOn &&
    (series.endsOn === null || date <= series.endsOn) &&
    series.weekdays.includes(weekday(date))
  );
}

/** Whether what was agreed with the caregiver differs. */
export function termsChanged(before: Visit, after: Visit): boolean {
  return (
    before.date !== after.date ||
    before.startMinute !== after.startMinute ||
    before.endMinute !== after.endMinute ||
    before.locationId !== after.locationId ||
    before.service !== after.service
  );
}
