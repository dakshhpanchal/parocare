import { postalCodeProblem } from '../../../shared/addresses/postal-code.js';
import { nameKey, phoneKey } from '../../../shared/text/keys.js';
import { clientMatch, type ClientIdentity } from '../../clients/domain/duplicates.js';

/**
 * Reads rows from an agency's spreadsheet into records. Pure: no storage and no framework, so
 * a preview and the import that follows it judge every row the same way.
 */

export const MAX_IMPORT_ROWS = 1000;

export type RowStatus = 'ready' | 'duplicate' | 'error';

export type RowResult<T> = {
  /** The spreadsheet line, counting the header as line 1. */
  line: number;
  status: RowStatus;
  /** Plain-language reasons the row cannot be imported, or why it looks like a duplicate. */
  problems: string[];
  /** What the row describes, such as the person's name. */
  label: string;
  value: T | null;
};

export type ParsedFile<T> = {
  /** Problems with the file as a whole, such as a missing column. Nothing imports while any exist. */
  problems: string[];
  rows: RowResult<T>[];
};

type Column = { name: string; required?: boolean };

type Reader = {
  text(column: string, max: number): string | null;
  required(column: string, max: number): string | null;
  date(column: string): string | null;
  choice<T extends string>(column: string, options: readonly T[], fallback: T): T;
  list(column: string): string[];
  yesNo(column: string): boolean;
  hours(column: string): number | null;
  email(column: string): string | null;
};

/** "Date of birth", "date-of-birth" and "DATE_OF_BIRTH" all name the same column. */
export function columnKey(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

function readerFor(cells: Map<string, string>, problems: string[]): Reader {
  const raw = (column: string) => {
    const value = cells.get(column)?.trim() ?? '';
    return value === '' ? null : value;
  };
  const label = (column: string) => column.replaceAll('_', ' ');
  const text = (column: string, max: number) => {
    const value = raw(column);
    if (value !== null && value.length > max) {
      problems.push(`${label(column)} is longer than ${max} characters`);
      return null;
    }
    return value;
  };
  return {
    text,
    required(column, max) {
      const value = text(column, max);
      if (value === null && !problems.some((item) => item.startsWith(label(column)))) {
        problems.push(`${label(column)} is missing`);
      }
      return value;
    },
    date(column) {
      const value = raw(column);
      if (value !== null && !validDate(value)) {
        problems.push(`${label(column)} must be a date written as YYYY-MM-DD`);
        return null;
      }
      return value;
    },
    choice(column, options, fallback) {
      const value = raw(column);
      if (value === null) return fallback;
      const key = columnKey(value) as (typeof options)[number];
      if (!options.includes(key)) {
        problems.push(`${label(column)} must be one of: ${options.join(', ')}`);
        return fallback;
      }
      return key;
    },
    list(column) {
      const value = raw(column);
      if (value === null) return [];
      const items = [
        ...new Set(
          value
            .split(/[;|]/)
            .map((item) => item.trim())
            .filter(Boolean),
        ),
      ];
      if (items.some((item) => item.length > 100)) {
        problems.push(`${label(column)} has an entry longer than 100 characters`);
        return [];
      }
      if (items.length > 50) {
        problems.push(`${label(column)} has more than 50 entries`);
        return [];
      }
      return items;
    },
    yesNo(column) {
      const value = raw(column)?.toLowerCase();
      if (value === undefined || value === null) return false;
      if (['yes', 'y', 'true', '1'].includes(value)) return true;
      if (['no', 'n', 'false', '0'].includes(value)) return false;
      problems.push(`${label(column)} must be yes or no`);
      return false;
    },
    hours(column) {
      const value = raw(column);
      if (value === null) return null;
      const hours = Number(value);
      if (!Number.isFinite(hours) || hours < 0 || hours > 168) {
        problems.push(`${label(column)} must be a number of hours from 0 to 168`);
        return null;
      }
      return Math.round(hours * 60);
    },
    email(column) {
      const value = text(column, 320);
      if (value !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        problems.push(`${label(column)} is not a valid email address`);
        return null;
      }
      return value?.toLowerCase() ?? null;
    },
  };
}

function readFile<T>(
  table: string[][],
  columns: readonly Column[],
  read: (reader: Reader, problems: string[]) => { label: string; value: T },
): ParsedFile<T> {
  const [header, ...body] = table;
  if (!header) {
    return { problems: ['The file is empty'], rows: [] };
  }
  const keys = header.map(columnKey);
  const known = new Set(columns.map((column) => column.name));
  const problems: string[] = [];
  const unknown = keys.filter((key) => key !== '' && !known.has(key));
  if (unknown.length > 0) {
    problems.push(`Unknown columns: ${unknown.join(', ')}`);
  }
  const missing = columns.filter((column) => column.required && !keys.includes(column.name));
  if (missing.length > 0) {
    problems.push(`Missing columns: ${missing.map((column) => column.name).join(', ')}`);
  }
  if (body.length === 0) {
    problems.push('The file has no rows below the header');
  }
  if (body.length > MAX_IMPORT_ROWS) {
    problems.push(`The file has ${body.length} rows; import at most ${MAX_IMPORT_ROWS} at a time`);
  }
  if (problems.length > 0) {
    return { problems, rows: [] };
  }
  const rows = body.map((cells, index): RowResult<T> => {
    const values = new Map(keys.map((key, column) => [key, cells[column] ?? '']));
    const rowProblems: string[] = [];
    const { label, value } = read(readerFor(values, rowProblems), rowProblems);
    return {
      line: index + 2,
      status: rowProblems.length > 0 ? 'error' : 'ready',
      problems: rowProblems,
      label,
      value: rowProblems.length > 0 ? null : value,
    };
  });
  return { problems: [], rows };
}

/**
 * Marks rows that match an existing record or an earlier row of the same file. A row matches
 * when one of its probe keys is among the stored keys of a record or of an earlier row.
 */
export function markDuplicates<T>(
  rows: RowResult<T>[],
  match: { probe: (value: T) => string[]; stored: (value: T) => string[] },
  existing: ReadonlySet<string>,
): RowResult<T>[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    if (row.status !== 'ready' || row.value === null) return row;
    const probes = match.probe(row.value);
    const inAgency = probes.some((key) => existing.has(key));
    const earlier = probes.map((key) => seen.get(key)).find((line) => line !== undefined);
    for (const key of match.stored(row.value)) if (!seen.has(key)) seen.set(key, row.line);
    if (inAgency) {
      return { ...row, status: 'duplicate', problems: ['Matches a record already in Parocare'] };
    }
    if (earlier !== undefined) {
      return { ...row, status: 'duplicate', problems: [`Repeats line ${earlier} of this file`] };
    }
    return row;
  });
}

// Clients ------------------------------------------------------------------------------------

export type ImportedClient = {
  name: string;
  preferredName: string | null;
  dateOfBirth: string | null;
  status: 'inquiry' | 'active';
  serviceNotes: string | null;
  contact: {
    name: string;
    relationship: string | null;
    phone: string | null;
    email: string | null;
    canAuthorize: boolean;
  } | null;
  location: {
    addressLine1: string;
    addressLine2: string | null;
    city: string;
    province: string;
    postalCode: string;
    accessNotes: string | null;
  } | null;
  requirements: {
    serviceType: string | null;
    serviceFrequency: string | null;
    preferences: string | null;
    careNotes: string | null;
  } | null;
};

export const CLIENT_COLUMNS: readonly Column[] = [
  { name: 'name', required: true },
  { name: 'preferred_name' },
  { name: 'date_of_birth' },
  { name: 'status' },
  { name: 'service_notes' },
  { name: 'contact_name' },
  { name: 'contact_relationship' },
  { name: 'contact_phone' },
  { name: 'contact_email' },
  { name: 'contact_can_authorize' },
  { name: 'address_line1' },
  { name: 'address_line2' },
  { name: 'city' },
  { name: 'province' },
  { name: 'postal_code' },
  { name: 'access_notes' },
  { name: 'service_type' },
  { name: 'service_frequency' },
  { name: 'preferences' },
  { name: 'care_notes' },
];

export function readClients(table: string[][]): ParsedFile<ImportedClient> {
  return readFile(table, CLIENT_COLUMNS, (read, problems) => {
    const name = read.required('name', 200) ?? '';
    const contactName = read.text('contact_name', 200);
    const contact = {
      relationship: read.text('contact_relationship', 100),
      phone: read.text('contact_phone', 40),
      email: read.email('contact_email'),
      canAuthorize: read.yesNo('contact_can_authorize'),
    };
    if (!contactName && (contact.relationship || contact.phone || contact.email)) {
      problems.push('contact name is missing for the contact details given');
    }
    const address = {
      addressLine1: read.text('address_line1', 200),
      addressLine2: read.text('address_line2', 200),
      city: read.text('city', 100),
      province: read.text('province', 50) ?? 'BC',
      postalCode: read.text('postal_code', 20),
      accessNotes: read.text('access_notes', 5000),
    };
    const anyAddress = address.addressLine1 || address.city || address.postalCode;
    if (anyAddress && !(address.addressLine1 && address.city && address.postalCode)) {
      problems.push('an address needs address line1, city and postal code');
    }
    const wrongCode = address.postalCode && postalCodeProblem(address.postalCode, address.province);
    if (wrongCode) {
      problems.push(wrongCode);
    }
    const requirements = {
      serviceType: read.text('service_type', 200),
      serviceFrequency: read.text('service_frequency', 200),
      preferences: read.text('preferences', 2000),
      careNotes: read.text('care_notes', 5000),
    };
    const dateOfBirth = read.date('date_of_birth');
    const status = read.choice('status', ['inquiry', 'active'] as const, 'inquiry');
    if (status === 'active' && !anyAddress) {
      problems.push('an active client needs an address');
    }
    if (status === 'active' && !(contactName && (phoneKey(contact.phone) || contact.email))) {
      problems.push('an active client needs a contact with a phone number or email');
    }
    return {
      label: name,
      value: {
        name,
        preferredName: read.text('preferred_name', 200),
        dateOfBirth,
        status,
        serviceNotes: read.text('service_notes', 5000),
        contact: contactName ? { name: contactName, ...contact } : null,
        location:
          address.addressLine1 && address.city && address.postalCode
            ? {
                ...address,
                addressLine1: address.addressLine1,
                city: address.city,
                postalCode: address.postalCode,
              }
            : null,
        requirements: Object.values(requirements).some((item) => item !== null)
          ? requirements
          : null,
      },
    };
  });
}

const identity = (row: ImportedClient): ClientIdentity => ({
  name: row.name,
  dateOfBirth: row.dateOfBirth,
  phones: row.contact ? [row.contact.phone] : [],
});

/** The rule for clients added by hand, on the rows of a file. */
export const clientRowMatch = {
  stored: (row: ImportedClient) => clientMatch.stored(identity(row)),
  probe: (row: ImportedClient) => clientMatch.probe(identity(row)),
};

// Caregivers ---------------------------------------------------------------------------------

export const IMPORT_CAREGIVER_STATUSES = ['onboarding', 'active', 'on_leave', 'inactive'] as const;

export type ImportedCaregiver = {
  name: string;
  email: string | null;
  phone: string | null;
  status: (typeof IMPORT_CAREGIVER_STATUSES)[number];
  skills: string[];
  serviceAreas: string[];
  preferredWeeklyMinutes: number | null;
  workPreferences: string | null;
  engagement: { type: 'employee' | 'contractor'; startsOn: string } | null;
};

export const CAREGIVER_COLUMNS: readonly Column[] = [
  { name: 'name', required: true },
  { name: 'email' },
  { name: 'phone', required: true },
  { name: 'status' },
  { name: 'skills' },
  { name: 'service_areas' },
  { name: 'preferred_weekly_hours' },
  { name: 'work_preferences' },
  { name: 'engagement_type' },
  { name: 'engagement_start' },
];

export function readCaregivers(table: string[][]): ParsedFile<ImportedCaregiver> {
  return readFile(table, CAREGIVER_COLUMNS, (read, problems) => {
    const name = read.required('name', 200) ?? '';
    const phone = read.required('phone', 40);
    if (phone !== null && !phoneKey(phone)) {
      problems.push('phone is not a phone number');
    }
    const type = read.text('engagement_type', 20);
    const startsOn = read.date('engagement_start');
    let engagement: ImportedCaregiver['engagement'] = null;
    if (type !== null) {
      const key = columnKey(type);
      if (key !== 'employee' && key !== 'contractor') {
        problems.push('engagement type must be employee or contractor');
      } else if (startsOn === null) {
        problems.push('engagement start is missing for the engagement type given');
      } else {
        engagement = { type: key, startsOn };
      }
    } else if (startsOn !== null) {
      problems.push('engagement type is missing for the engagement start given');
    }
    return {
      label: name,
      value: {
        name,
        email: read.email('email'),
        phone,
        status: read.choice('status', IMPORT_CAREGIVER_STATUSES, 'onboarding'),
        skills: read.list('skills'),
        serviceAreas: read.list('service_areas'),
        preferredWeeklyMinutes: read.hours('preferred_weekly_hours'),
        workPreferences: read.text('work_preferences', 2000),
        engagement,
      },
    };
  });
}

type Person = { name: string; email: string | null; phone: string | null };

function personKeys(person: Person): string[] {
  const keys: string[] = [];
  if (person.email) keys.push(`email:${person.email.trim().toLowerCase()}`);
  const digits = person.phone?.replace(/\D/g, '') ?? '';
  if (digits) keys.push(`person:${nameKey(person.name)}|${digits}`);
  if (keys.length === 0) keys.push(`name:${nameKey(person.name)}`);
  return keys;
}

/** Refuses rows with a skill that is not in the agency's list. */
export function refuseUnknownSkills(
  rows: RowResult<ImportedCaregiver>[],
  unknown: ReadonlySet<string>,
): RowResult<ImportedCaregiver>[] {
  return rows.map((row) => {
    const missing = (row.value?.skills ?? []).filter((skill) => unknown.has(skill));
    return missing.length === 0
      ? row
      : {
          ...row,
          status: 'error',
          value: null,
          problems: [...row.problems, `not in your skill list: ${missing.join(', ')}`],
        };
  });
}

/** Two caregivers match on the same email, or the same name and phone number. */
export const caregiverMatch = { stored: personKeys, probe: personKeys };
