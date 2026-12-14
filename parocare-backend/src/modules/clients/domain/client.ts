import { ValidationError } from '../../../shared/errors/domain-error.js';
import type { RecordMeta } from '../../../shared/persistence/record-store.js';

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
};

export function assertStatusChange(from: ClientStatus, to: ClientStatus, reason: string): void {
  if (from === to) {
    throw new ValidationError('The client already has this status');
  }
  if (!reason.trim()) {
    throw new ValidationError('A reason is required');
  }
}
