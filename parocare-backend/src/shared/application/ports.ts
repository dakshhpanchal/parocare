/** Questions one module asks about another's records. */
import type { EligibilityInput, EngagementPeriod } from '../eligibility/policy.js';
import type { Travel } from '../eligibility/travel.js';
import type { ActorContext } from '../http/actor.js';

/** Recheck current authority within the transaction, before taking operational row locks. */
export type AuthorizeSensitive = (actor: ActorContext, permission: string) => Promise<void>;

/** Names of the agency's staff by id. Someone who is not on its staff has none. */
export type StaffNames = (
  tenantId: string,
  ids: ReadonlyArray<string | null>,
) => Promise<ReadonlyMap<string, string>>;

/**
 * The agency's wording for these skills, held until the unit of work ends. One that is not in
 * its list is refused, unless it is among those the record already had.
 */
export type KnownSkills = (
  tenantId: string,
  wanted: readonly string[],
  saved: readonly string[],
) => Promise<string[]>;

export type AffectedVisit = {
  visitId: string;
  date: string;
  startMinute: number;
  clientName: string;
};

/** Answered by scheduling. */
export interface FutureVisits {
  forClient(tenantId: string, clientId: string, fromDate: string): Promise<AffectedVisit[]>;
  forCaregiver(
    tenantId: string,
    caregiverId: string,
    fromDate: string,
    toDate: string,
  ): Promise<AffectedVisit[]>;
}

export type { EngagementPeriod } from '../eligibility/policy.js';

/** What scheduling needs to know about a caregiver. */
export type CaregiverFacts = Omit<
  EligibilityInput['caregiver'],
  'engagements' | 'scheduledWeeklyMinutes' | 'otherVisits'
> & {
  name: string;
  phone: string | null;
  userId: string | null;
  engagements: readonly EngagementPeriod[];
};

export interface CaregiverLookup {
  /** The ids among those given that name caregivers of this agency. */
  existingCaregivers(tenantId: string, ids: readonly string[]): Promise<string[]>;
  existingCredentialTypes(tenantId: string, ids: readonly string[]): Promise<string[]>;
  /** Every caregiver, or those given. */
  facts(tenantId: string, ids?: readonly string[]): Promise<CaregiverFacts[]>;
  credentialTypes(
    tenantId: string,
  ): Promise<Array<{ typeId: string; name: string; mandatory: boolean }>>;
  /** Holds the caregiver until the unit of work ends. False if there is none. */
  lock(tenantId: string, id: string, purpose?: 'assignment'): Promise<boolean>;
  findByUser(
    tenantId: string,
    userId: string,
  ): Promise<{ id: string; name: string; active: boolean } | null>;
}

/** Event: an account was deactivated or lost some of its access. */
export const ACCESS_REDUCED = 'identity.account.accessReduced';

/** A call-off that still stands: it was not recorded by mistake. */
export type StandingCallOff = { visitId: string; caregiverId: string; date: string };

/** Answered by coverage: call-offs of visits dated in a range, and any of the visits named. */
export type CallOffLookup = (
  tenantId: string,
  wanted: { from: string; to: string; visitIds: readonly string[] },
) => Promise<StandingCallOff[]>;

/** The people among these who can be told something: they have a working sign-in account. */
export type Reachable = (
  tenantId: string,
  userIds: readonly string[],
) => Promise<ReadonlySet<string>>;

/** Areas and travel times of one agency, read once per use. */
export type TravelLookup = (tenantId: string) => Promise<Travel>;

/** The travel a pay period was submitted with. Later changes to areas or settings leave it alone. */
export type SubmittedTravel = {
  startsOn: string;
  endsOn: string;
  /** Null while what was paid is in doubt: nothing may be billed for travel until it is verified. */
  travel: {
    /** Minutes driven into each visit; null when nobody could estimate them. */
    legs: ReadonlyMap<string, number | null>;
    /** Normal travel at the time. */
    normalMinutes: number;
  } | null;
};
/** Submitted and approved periods that overlap these dates. */
export type SubmittedTravelLookup = (
  tenantId: string,
  from: string,
  to: string,
) => Promise<SubmittedTravel[]>;

export type ClientFacts = {
  id: string;
  name: string;
  active: boolean;
  statusLabel: string;
  requiredCredentialTypeIds: readonly string[];
  requiredSkills: readonly string[];
  excludedCaregiverIds: readonly string[];
  priority: 'EP0' | 'EP1';
  hasPets: boolean;
  smokingHome: boolean;
  genderPreference: 'female' | 'male' | null;
  genderStrict: boolean;
  /** Shown to the assigned caregiver on a current visit. */
  health: { allergies: string | null; medicalNotes: string | null; carePlan: string | null };
};

export type LocationFacts = {
  id: string;
  clientId: string;
  label: string;
  address: string;
  city: string;
  accessNotes: string | null;
  areaId: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

export interface ClientLookup {
  facts(tenantId: string, ids: readonly string[]): Promise<ClientFacts[]>;
  locations(tenantId: string, ids: readonly string[]): Promise<LocationFacts[]>;
  /** The area of every location of the agency. */
  locationAreas(tenantId: string): Promise<Map<string, string | null>>;
  /** Holds the client until the unit of work ends. */
  lock(tenantId: string, id: string): Promise<boolean>;
}

/** The calendar date it is now where the agency works. */
export type AgencyToday = (tenantId: string) => Promise<string>;
