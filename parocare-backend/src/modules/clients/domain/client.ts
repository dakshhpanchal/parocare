import { ValidationError } from '../../../shared/errors/domain-error.js';
import type { RecordMeta } from '../../../shared/persistence/record-store.js';
import { emailKey, nameKey, phoneKey } from '../../../shared/text/keys.js';

export const CLIENT_STATUSES = [
  'inquiry',
  'active',
  'on_hold',
  'hospitalized',
  'discharged',
] as const;
export type ClientStatus = (typeof CLIENT_STATUSES)[number];

export type Client = RecordMeta & {
  name: string;
  preferredName: string | null;
  dateOfBirth: string | null;
  serviceNotes: string | null;
  /** Health details the caregiver needs on the visit. */
  allergies: string | null;
  medicalNotes: string | null;
  carePlan: string | null;
  status: ClientStatus;
  /** When a hospitalized client is expected home. It changes no visit by itself. */
  expectedReturnOn: string | null;
};

export type Contact = RecordMeta & {
  clientId: string;
  name: string;
  relationship: string | null;
  phone: string | null;
  email: string | null;
  isPrimary: boolean;
  /** Whether this person may decide things for the client. */
  canAuthorize: boolean;
  authorityNote: string | null;
};

export type Location = RecordMeta & {
  clientId: string;
  label: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  province: string;
  postalCode: string;
  accessNotes: string | null;
  isPrimary: boolean;
  /** The area the address is in, for travel and nearby caregivers. */
  areaId: string | null;
  /** The pin on the map, for the employee location check. Set by the office. */
  latitude?: number | null;
  longitude?: number | null;
};

/** EP0 is never missed and is covered first; EP1 may move to another day if the family agrees. */
export const PRIORITIES = ['EP0', 'EP1'] as const;
export const GENDERS = ['female', 'male'] as const;

export type Requirements = RecordMeta & {
  clientId: string;
  serviceType: string | null;
  /** How often service is needed, for example "Weekdays, mornings". */
  serviceFrequency: string | null;
  /** What the client prefers, such as caregiver gender or language. Guidance, not a rule. */
  preferences: string | null;
  careNotes: string | null;
  requiredCredentialTypeIds: string[];
  requiredSkills: string[];
  excludedCaregiverIds: string[];
  priority: (typeof PRIORITIES)[number];
  hasPets: boolean;
  smokingHome: boolean;
  /** The caregiver gender the client prefers, if any. */
  genderPreference: (typeof GENDERS)[number] | null;
  /** The preference is a rule: nobody else may be assigned. */
  genderStrict: boolean;
};

/** Matching needs a client has until someone records them. */
export const NO_MATCHING_NEEDS = {
  priority: 'EP1',
  hasPets: false,
  smokingHome: false,
  genderPreference: null,
  genderStrict: false,
} as const satisfies Pick<
  Requirements,
  'priority' | 'hasPets' | 'smokingHome' | 'genderPreference' | 'genderStrict'
>;

export type StatusChange = RecordMeta & {
  clientId: string;
  fromStatus: ClientStatus | null;
  toStatus: ClientStatus;
  reason: string;
  expectedReturnOn: string | null;
};

export const HEALTH_FIELDS = ['allergies', 'medicalNotes', 'carePlan'] as const;

/** One change to a client's health details. Added to, never edited. */
export type HealthChange = RecordMeta & {
  clientId: string;
  field: (typeof HEALTH_FIELDS)[number];
  before: string | null;
  after: string | null;
  /** Numbered by the database. */
  seq?: number;
};

/** A client never goes back to being an inquiry. */
const NEXT_STATUSES: Record<ClientStatus, readonly ClientStatus[]> = {
  inquiry: ['active', 'discharged'],
  active: ['on_hold', 'hospitalized', 'discharged'],
  on_hold: ['active', 'hospitalized', 'discharged'],
  hospitalized: ['active', 'on_hold', 'discharged'],
  discharged: ['active'],
};

export function assertStatusChange(from: ClientStatus, to: ClientStatus, reason: string): void {
  if (from === to) {
    throw new ValidationError('The client already has this status');
  }
  if (!NEXT_STATUSES[from].includes(to)) {
    throw new ValidationError(
      `A client can’t go from ${from.replace('_', ' ')} to ${to.replace('_', ' ')}`,
    );
  }
  if (!reason.trim()) {
    throw new ValidationError('A reason is required');
  }
}

export type MissingDetail = 'address' | 'contact';

/** What a client needs before care can start and does not have. */
export function missingDetails(
  contacts: ReadonlyArray<Pick<Contact, 'phone' | 'email'>>,
  addresses: number,
): MissingDetail[] {
  const reachable = contacts.some(({ phone, email }) => phoneKey(phone) ?? emailKey(email));
  return [
    ...(addresses > 0 ? [] : ['address' as const]),
    ...(reachable ? [] : ['contact' as const]),
  ];
}

const MISSING_TEXT: Record<MissingDetail, string> = {
  address: 'an address',
  contact: 'a contact with a phone number or email',
};

export function assertReadyForCare(missing: readonly MissingDetail[]): void {
  if (missing.length > 0) {
    const needed = missing.map((detail) => MISSING_TEXT[detail]).join(' and ');
    throw new ValidationError(`Before the client can be active, add ${needed}.`);
  }
}

type ContactIdentity = Pick<Contact, 'name' | 'phone' | 'email'>;

/** The same name, with the same phone number or email, or with neither on both. */
export function sameContact(left: ContactIdentity, right: ContactIdentity): boolean {
  if (nameKey(left.name) !== nameKey(right.name)) {
    return false;
  }
  const [leftKeys, rightKeys] = [left, right].map(({ phone, email }) => ({
    phone: phoneKey(phone),
    email: emailKey(email),
  })) as [Keys, Keys];
  return (
    (leftKeys.phone !== null && leftKeys.phone === rightKeys.phone) ||
    (leftKeys.email !== null && leftKeys.email === rightKeys.email) ||
    [leftKeys, rightKeys].every(({ phone, email }) => phone === null && email === null)
  );
}

type Keys = { phone: string | null; email: string | null };
