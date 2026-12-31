import { MINUTES_PER_DAY } from '../../../shared/eligibility/dates.js';
import { ValidationError } from '../../../shared/errors/domain-error.js';
import type { RecordMeta } from '../../../shared/persistence/record-store.js';
import { phoneKey } from '../../../shared/text/keys.js';

/** Only active caregivers can be scheduled. */
export const CAREGIVER_STATUSES = ['onboarding', 'active', 'on_leave', 'inactive'] as const;
export const CAREGIVER_GENDERS = ['female', 'male', 'other'] as const;
export const ENGAGEMENT_TYPES = ['employee', 'contractor'] as const;
export const TIME_OFF_STATUSES = ['pending', 'approved', 'declined'] as const;

export type Caregiver = RecordMeta & {
  name: string;
  email: string | null;
  phone: string | null;
  status: (typeof CAREGIVER_STATUSES)[number];
  skills: string[];
  /** The account this person signs in with, if any. */
  userId: string | null;
  /** Guidance for suggestions, never a legal limit. */
  preferredWeeklyMinutes: number | null;
  /** Cities or neighbourhoods the caregiver will travel to. */
  serviceAreas: string[];
  workPreferences: string | null;
  /** Recorded only to honour clients' preferences. */
  gender: (typeof CAREGIVER_GENDERS)[number] | null;
  petAllergy: boolean;
  /** Wants homes where nobody smokes. */
  smokeFreeOnly: boolean;
  /** The agency's areas this caregiver mainly covers. */
  areaIds: string[];
};

/** Matching details a caregiver has until someone records them. */
export const NO_MATCHING_DETAILS = {
  gender: null,
  petAllergy: false,
  smokeFreeOnly: false,
  areaIds: [],
} satisfies Pick<Caregiver, 'gender' | 'petAllergy' | 'smokeFreeOnly' | 'areaIds'>;

/** Employee and contractor work are separate records, not a flag on the profile. */
export type Engagement = RecordMeta & {
  caregiverId: string;
  type: (typeof ENGAGEMENT_TYPES)[number];
  startsOn: string;
  endsOn: string | null;
  /** Hourly, in cents. Blank until agreed. */
  payRateCents: number | null;
};

export type CredentialType = RecordMeta & {
  name: string;
  /** Required of every caregiver, whatever the client asks for. */
  mandatory: boolean;
};

export type Credential = RecordMeta & {
  caregiverId: string;
  credentialTypeId: string;
  reference: string | null;
  issuedOn: string | null;
  expiresOn: string | null;
  /** Who checked it, and when. Eligibility does not use it. */
  verifiedBy: string | null;
  verifiedAt: Date | null;
};

/** A credential's details at one moment, as kept in its history. */
export type CredentialDetails = Pick<
  Credential,
  'credentialTypeId' | 'reference' | 'issuedOn' | 'expiresOn' | 'verifiedBy'
> & { verifiedAt: string | null };

export const CREDENTIAL_EVENTS = ['added', 'changed', 'verified', 'unverified'] as const;

/** One change to a credential. Added to, never edited. */
export type CredentialChange = RecordMeta & {
  caregiverId: string;
  credentialId: string;
  event: (typeof CREDENTIAL_EVENTS)[number];
  /** Null when it was added. */
  before: CredentialDetails | null;
  after: CredentialDetails;
  /** Numbered by the database. */
  seq?: number;
};

export type WeeklySlot = { weekday: number; startMinute: number; endMinute: number };
export type AvailabilityException = {
  date: string;
  startMinute: number;
  endMinute: number;
  available: boolean;
};

export type Availability = RecordMeta & {
  caregiverId: string;
  weekly: WeeklySlot[];
  exceptions: AvailabilityException[];
};

export type TimeOff = RecordMeta & {
  caregiverId: string;
  startsOn: string;
  endsOn: string;
  reason: string | null;
  status: (typeof TIME_OFF_STATUSES)[number];
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionReason: string | null;
};

type Period = { startsOn: string; endsOn: string | null };

export function periodsOverlap(left: Period, right: Period): boolean {
  return (
    (right.endsOn === null || left.startsOn <= right.endsOn) &&
    (left.endsOn === null || right.startsOn <= left.endsOn)
  );
}

export function assertPeriod(period: Period): void {
  if (period.endsOn !== null && period.endsOn < period.startsOn) {
    throw new ValidationError('The end date is before the start date');
  }
}

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

function clock(minute: number): string {
  if (minute === MINUTES_PER_DAY) {
    return 'midnight';
  }
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
}

function rangeProblem(range: { startMinute: number; endMinute: number }): string | null {
  const { startMinute, endMinute } = range;
  if (startMinute < 0 || endMinute > MINUTES_PER_DAY) {
    return 'the times have to be within one day';
  }
  if (endMinute === startMinute) {
    return `it starts and ends at ${clock(startMinute)}`;
  }
  return endMinute < startMinute
    ? `it ends at ${clock(endMinute)}, before it starts at ${clock(startMinute)}. Split hours that pass midnight over the two days`
    : null;
}

/** Each range is within one day. The message names the first row that is not, and why. */
export function assertAvailability(input: Pick<Availability, 'weekly' | 'exceptions'>): void {
  const rows = [
    ...input.weekly.map((range, index) => ({
      name: `Weekly pattern, row ${index + 1} (${WEEKDAYS[range.weekday] ?? 'unknown day'})`,
      range,
    })),
    ...input.exceptions.map((range, index) => ({
      name: `Dated exceptions, row ${index + 1} (${range.date})`,
      range,
    })),
  ];
  for (const { name, range } of rows) {
    const problem = rangeProblem(range);
    if (problem) {
      throw new ValidationError(`${name}: ${problem}.`);
    }
  }
}

/** A phone number always; an email as well once the person signs in. */
export function assertReachable(person: Pick<Caregiver, 'phone' | 'email' | 'userId'>): void {
  if (!phoneKey(person.phone)) {
    throw new ValidationError('Enter a phone number for this caregiver, with at least 7 digits');
  }
  if (person.userId && !person.email) {
    throw new ValidationError('Enter an email address: this caregiver has a sign-in account');
  }
}

/**
 * True when someone is made inactive with the contact details as they were. Details that an older
 * record lacks must not keep a person who left from being made inactive.
 */
export function leavesAsRecorded(
  current: Pick<Caregiver, 'status' | 'phone' | 'email'>,
  next: Pick<Caregiver, 'status' | 'phone' | 'email'>,
): boolean {
  return (
    next.status === 'inactive' &&
    current.status !== 'inactive' &&
    next.phone === current.phone &&
    next.email === current.email
  );
}

/** What a credential's history keeps of it. */
export function credentialDetails(credential: Credential): CredentialDetails {
  const { credentialTypeId, reference, issuedOn, expiresOn, verifiedBy, verifiedAt } = credential;
  return {
    credentialTypeId,
    reference,
    issuedOn,
    expiresOn,
    verifiedBy,
    verifiedAt: verifiedAt?.toISOString() ?? null,
  };
}
