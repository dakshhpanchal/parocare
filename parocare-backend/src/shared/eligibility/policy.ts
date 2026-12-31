/**
 * Whether a caregiver can take a visit. Assignment, suggestions and offer confirmation all
 * use this one policy. It reads only what it is given.
 */
import { coversDate, type CredentialDates } from './credentials.js';
import { dayText, resolvedRange } from '../time/zoned.js';
import { addDays, MINUTES_PER_DAY, weekday } from './dates.js';

export const INVALID_DURATION =
  'The end must be after the start in agency time. Check the times on the clock change date.';

export type TimeRange = { startMinute: number; endMinute: number };

export type EngagementPeriod = {
  type: 'employee' | 'contractor';
  startsOn: string;
  endsOn: string | null;
};

export type VisitSlot = TimeRange & {
  date: string;
};

/** A visit with the area it takes place in, for travel. */
export type PlacedSlot = VisitSlot & { areaId: string | null };

export type EligibilityInput = {
  timezone: string;
  /** An end past midnight is written as more than 1440 minutes. */
  visit: PlacedSlot;
  client: {
    requiredCredentials: ReadonlyArray<{ typeId: string; name: string }>;
    requiredSkills: readonly string[];
    excludedCaregiverIds: readonly string[];
    hasPets: boolean;
    smokingHome: boolean;
    genderPreference: 'female' | 'male' | null;
    genderStrict: boolean;
  };
  travel: { normalMinutes: number; between(from: string | null, to: string | null): number | null };
  /** This caregiver's own standing call-off for this visit, with the date the visit had then. */
  callOff: { date: string } | null;
  /** Credentials every caregiver of the agency must hold. */
  agencyCredentials: ReadonlyArray<{ typeId: string; name: string }>;
  caregiver: {
    id: string;
    active: boolean;
    skills: readonly string[];
    gender: 'female' | 'male' | 'other' | null;
    petAllergy: boolean;
    smokeFreeOnly: boolean;
    areaIds: readonly string[];
    engagements: ReadonlyArray<{ startsOn: string; endsOn: string | null }>;
    credentials: ReadonlyArray<CredentialDates & { typeId: string }>;
    weekly: ReadonlyArray<TimeRange & { weekday: number }>;
    exceptions: ReadonlyArray<TimeRange & { date: string; available: boolean }>;
    approvedTimeOff: ReadonlyArray<{ startsOn: string; endsOn: string }>;
    preferredWeeklyMinutes: number | null;
    /** Already assigned in the visit's week, not counting this visit. */
    scheduledWeeklyMinutes: number;
    otherVisits: readonly PlacedSlot[];
  };
};

export type FindingCode =
  | 'invalidDuration'
  | 'inactive'
  | 'notEngaged'
  | 'excluded'
  | 'calledOff'
  | 'doubleBooked'
  | 'timeOff'
  | 'unavailable'
  | 'availabilityUnknown'
  | 'credentialMissing'
  | 'credentialExpired'
  | 'skillMissing'
  | 'abovePreferredHours'
  | 'travelUnknown'
  | 'travelTight'
  | 'longTravel'
  | 'outsideArea'
  | 'genderMismatch'
  | 'petAllergy'
  | 'smokingHome';

export type Finding = {
  severity: 'block' | 'warning';
  code: FindingCode;
  message: string;
};

export type Eligibility = {
  outcome: 'eligible' | 'warning' | 'blocked';
  findings: Finding[];
};

type Note = (code: FindingCode, message: string) => void;

function matching({ client, caregiver, visit }: EligibilityInput, block: Note, warn: Note) {
  const wanted = client.genderPreference;
  if (wanted && caregiver.gender !== wanted) {
    const unknown = caregiver.gender === null ? '; this caregiver’s gender isn’t recorded' : '';
    if (client.genderStrict) {
      block('genderMismatch', `The client accepts only a ${wanted} caregiver${unknown}`);
    } else {
      warn('genderMismatch', `The client prefers a ${wanted} caregiver${unknown}`);
    }
  }
  if (client.hasPets && caregiver.petAllergy) {
    warn('petAllergy', 'The client has pets, and this caregiver is allergic');
  }
  if (client.smokingHome && caregiver.smokeFreeOnly) {
    warn(
      'smokingHome',
      'Someone smokes in the client’s home, and this caregiver wants a smoke-free home',
    );
  }
  if (visit.areaId && caregiver.areaIds.length > 0 && !caregiver.areaIds.includes(visit.areaId)) {
    warn('outsideArea', 'This visit is outside the caregiver’s usual areas');
  }
}

/** Travel from the visit before and to the visit after, on the same day. */
function travelFindings(
  { visit: slot, caregiver, travel, timezone }: EligibilityInput,
  warn: Note,
) {
  const visit = { ...slot, ...resolvedRange(timezone, slot) };
  const sameDay = caregiver.otherVisits
    .filter((other) => other.date === visit.date)
    .map((other) => ({ ...other, ...resolvedRange(timezone, other) }));
  const before = sameDay
    .filter((other) => other.endMinute <= visit.startMinute)
    .sort((a, b) => b.endMinute - a.endMinute)[0];
  const after = sameDay
    .filter((other) => other.startMinute >= visit.endMinute)
    .sort((a, b) => a.startMinute - b.startMinute)[0];
  let unknown = false;
  if (before) {
    const minutes = travel.between(before.areaId, visit.areaId);
    const gap = visit.startMinute - before.endMinute;
    if (minutes === null) {
      unknown = true;
    } else {
      if (gap < minutes) {
        warn(
          'travelTight',
          `Only ${gap} min after the previous visit, and the drive takes about ${minutes} min`,
        );
      }
      if (minutes > travel.normalMinutes) {
        warn(
          'longTravel',
          `About ${minutes} min drive from the previous visit. Tell the client first: they pay the extra ${minutes - travel.normalMinutes} min`,
        );
      }
    }
  }
  if (after) {
    const minutes = travel.between(visit.areaId, after.areaId);
    const gap = after.startMinute - visit.endMinute;
    if (minutes === null) {
      unknown = true;
    } else if (gap < minutes) {
      warn(
        'travelTight',
        `Only ${gap} min before the next visit, and the drive takes about ${minutes} min`,
      );
    }
  }
  if (unknown) {
    warn(
      'travelUnknown',
      'Travel time to or from another visit that day is unknown: set areas and travel times',
    );
  }
}

/** A visit cut at midnight, so each part can be checked against its own date. */
function days(visit: VisitSlot): VisitSlot[] {
  const parts: VisitSlot[] = [];
  for (let offset = 0; offset * MINUTES_PER_DAY < visit.endMinute; offset += 1) {
    const base = offset * MINUTES_PER_DAY;
    const startMinute = Math.max(visit.startMinute - base, 0);
    const endMinute = Math.min(visit.endMinute - base, MINUTES_PER_DAY);
    if (endMinute > startMinute) {
      parts.push({ date: addDays(visit.date, offset), startMinute, endMinute });
    }
  }
  return parts;
}

function overlaps(left: TimeRange, right: TimeRange): boolean {
  return left.startMinute < right.endMinute && right.startMinute < left.endMinute;
}

/** True when the ranges together cover the whole of `wanted` without a gap. */
function covers(ranges: readonly TimeRange[], wanted: TimeRange): boolean {
  let reached = wanted.startMinute;
  for (const range of [...ranges].sort((a, b) => a.startMinute - b.startMinute)) {
    if (range.startMinute <= reached) {
      reached = Math.max(reached, range.endMinute);
    }
  }
  return reached >= wanted.endMinute;
}

type Availability = 'available' | 'unavailable' | 'unknown';

/** A dated exception outranks the weekly pattern. */
function availabilityOn(
  caregiver: EligibilityInput['caregiver'],
  part: VisitSlot,
  timezone: string,
): Availability {
  const resolve = (range: TimeRange) => resolvedRange(timezone, { ...range, date: part.date });
  const wanted = resolve(part);
  const dated = caregiver.exceptions.filter((item) => item.date === part.date);
  if (dated.some((item) => !item.available && overlaps(resolve(item), wanted))) {
    return 'unavailable';
  }
  const extra = dated.filter((item) => item.available);
  if (covers(extra.map(resolve), wanted)) {
    return 'available';
  }
  if (caregiver.weekly.length === 0) {
    return 'unknown';
  }
  const pattern = caregiver.weekly.filter((item) => item.weekday === weekday(part.date));
  return covers([...pattern, ...extra].map(resolve), wanted) ? 'available' : 'unavailable';
}

export function checkEligibility(input: EligibilityInput): Eligibility {
  const { visit, client, caregiver } = input;
  const findings: Finding[] = [];
  const block = (code: FindingCode, message: string) =>
    findings.push({ severity: 'block', code, message });
  const warn = (code: FindingCode, message: string) =>
    findings.push({ severity: 'warning', code, message });
  const parts = days(visit);
  const dates = parts.map((part) => part.date);

  if (!caregiver.active) {
    block('inactive', 'This caregiver is not active');
  }
  const engaged = dates.every((date) =>
    caregiver.engagements.some(
      (item) => item.startsOn <= date && (item.endsOn === null || item.endsOn >= date),
    ),
  );
  if (!engaged) {
    block('notEngaged', 'No employee or contractor engagement covers this date');
  }
  if (client.excludedCaregiverIds.includes(caregiver.id)) {
    block('excluded', 'The client has excluded this caregiver');
  }
  if (input.callOff?.date === visit.date) {
    block('calledOff', 'This caregiver called off this visit');
  } else if (input.callOff) {
    // On another day they may well be able to come, but someone has to ask.
    warn('calledOff', `Called off this visit when it was on ${dayText(input.callOff.date)}`);
  }
  const range = resolvedRange(input.timezone, visit);
  if (range.endMinute <= range.startMinute) {
    block('invalidDuration', INVALID_DURATION);
  }
  const clash = caregiver.otherVisits.some((other) =>
    overlaps(range, resolvedRange(input.timezone, other)),
  );
  if (clash) {
    block('doubleBooked', 'Already assigned to a visit at this time');
  }
  if (
    caregiver.approvedTimeOff.some((off) =>
      dates.some((date) => off.startsOn <= date && off.endsOn >= date),
    )
  ) {
    block('timeOff', 'Approved time off covers this date');
  }
  const availability = parts.map((part) => availabilityOn(caregiver, part, input.timezone));
  if (availability.includes('unavailable')) {
    block('unavailable', 'Not available at this time');
  } else if (availability.includes('unknown')) {
    warn('availabilityUnknown', 'No availability is recorded');
  }

  const required = new Map(
    [...input.agencyCredentials, ...client.requiredCredentials].map((item) => [
      item.typeId,
      item.name,
    ]),
  );
  for (const [typeId, name] of required) {
    const held = caregiver.credentials.filter((item) => item.typeId === typeId);
    if (held.length === 0) {
      block('credentialMissing', `${name} is required and not recorded`);
    } else if (!dates.every((date) => held.some((item) => coversDate(item, date)))) {
      block('credentialExpired', `${name} is not valid on the visit date`);
    }
  }

  const skills = new Set(caregiver.skills.map((skill) => skill.toLowerCase()));
  for (const skill of client.requiredSkills) {
    if (!skills.has(skill.toLowerCase())) {
      block(
        'skillMissing',
        `The client needs “${skill}”, and this caregiver doesn’t have that skill`,
      );
    }
  }
  const total = caregiver.scheduledWeeklyMinutes + range.endMinute - range.startMinute;
  if (caregiver.preferredWeeklyMinutes !== null && total > caregiver.preferredWeeklyMinutes) {
    warn(
      'abovePreferredHours',
      `Week would be ${total / 60} hours; preferred is ${caregiver.preferredWeeklyMinutes / 60}`,
    );
  }
  matching(input, block, warn);
  travelFindings(input, warn);

  const outcome = findings.some((item) => item.severity === 'block')
    ? 'blocked'
    : findings.length > 0
      ? 'warning'
      : 'eligible';
  return { outcome, findings };
}
