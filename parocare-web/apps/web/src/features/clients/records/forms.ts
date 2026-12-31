import { z } from 'zod';

import { areaOptions, type Area, type AreaList } from '../../agency/areas/model';
import type { Field } from '../../records/form-dialog';
import { blankToNull, optional, optionalDate, optionalEmail, required } from '../../records/values';
import type { Client, Contact, Location } from './model';
import { normalizePostalCode, postalCodeProblem, postalPrefix } from './postal-code';

export const profileShape = {
  name: required('a name'),
  preferredName: optional(),
  dateOfBirth: optionalDate,
  serviceNotes: optional(5000),
  allergies: optional(2000),
  medicalNotes: optional(5000),
  carePlan: optional(10000),
};
export const profileSchema = z.object(profileShape);
export type ProfileValues = z.infer<typeof profileSchema>;

export const profileFields: readonly Field[] = [
  { name: 'name', label: 'Full name' },
  { name: 'preferredName', label: 'Preferred name' },
  { name: 'dateOfBirth', label: 'Date of birth', type: 'date' },
  { name: 'serviceNotes', label: 'Service notes', type: 'textarea' },
  {
    name: 'allergies',
    label: 'Allergies',
    type: 'textarea',
    hint: 'For example penicillin, peanuts. The caregiver sees this on each visit.',
  },
  {
    name: 'medicalNotes',
    label: 'Medical notes',
    type: 'textarea',
    hint: 'Conditions, medication',
  },
  {
    name: 'carePlan',
    label: 'Care plan',
    type: 'textarea',
    hint: 'What to do on each visit, step by step',
  },
];

export function profileValues(client?: Client): ProfileValues {
  return {
    name: client?.name ?? '',
    preferredName: client?.preferredName ?? '',
    dateOfBirth: client?.dateOfBirth ?? '',
    serviceNotes: client?.serviceNotes ?? '',
    allergies: client?.allergies ?? '',
    medicalNotes: client?.medicalNotes ?? '',
    carePlan: client?.carePlan ?? '',
  };
}

export function profileBody(values: ProfileValues) {
  return {
    name: values.name,
    preferredName: blankToNull(values.preferredName),
    dateOfBirth: blankToNull(values.dateOfBirth),
    serviceNotes: blankToNull(values.serviceNotes),
    allergies: blankToNull(values.allergies),
    medicalNotes: blankToNull(values.medicalNotes),
    carePlan: blankToNull(values.carePlan),
  };
}

const newClientShape = z.object({
  ...profileShape,
  status: z.enum(['inquiry', 'active']),
  contactName: optional(),
  contactRelationship: optional(100),
  contactPhone: optional(40),
  contactEmail: optionalEmail,
  addressLine1: optional(),
  addressLine2: optional(),
  city: optional(100),
  province: optional(50),
  postalCode: optional(20),
});
export type NewClientValues = z.infer<typeof newClientShape>;

/** An active client needs someone to call and somewhere to go; an inquiry can wait for both. */
export const newClientSchema = newClientShape.superRefine((values, context) => {
  if (values.status !== 'active') {
    return;
  }
  const complain = (path: keyof NewClientValues, message: string) =>
    context.addIssue({ code: 'custom', path: [path], message });
  if (!values.contactName) complain('contactName', 'Enter a contact’s name');
  if (!hasPhoneNumber(values.contactPhone) && !values.contactEmail) {
    complain('contactPhone', 'Enter a phone number or an email');
  }
  if (!values.addressLine1) complain('addressLine1', 'Enter the street address');
  if (!values.city) complain('city', 'Enter a city');
  if (!values.province) complain('province', 'Enter a province');
  const problem = values.postalCode
    ? postalCodeProblem(values.postalCode, values.province)
    : 'Enter a postal code';
  if (problem) complain('postalCode', problem);
});

const hasPhoneNumber = (text: string) => text.replace(/\D/g, '').length >= 7;

export const newClientFields = (values: NewClientValues): readonly Field[] => [
  ...profileFields,
  {
    name: 'status',
    label: 'Starting status',
    type: 'select',
    hint: 'An active client needs a contact and an address',
    options: [
      { value: 'inquiry', label: 'Inquiry' },
      { value: 'active', label: 'Active' },
    ],
  },
  ...(values.status === 'active' ? careFields : []),
];

const careFields: readonly Field[] = [
  { name: 'contactName', label: 'Contact name', hint: 'The primary contact' },
  { name: 'contactRelationship', label: 'Contact relationship' },
  { name: 'contactPhone', label: 'Contact phone', type: 'tel', hint: 'A phone number or an email' },
  { name: 'contactEmail', label: 'Contact email', type: 'email' },
  { name: 'addressLine1', label: 'Street address' },
  { name: 'addressLine2', label: 'Unit or suite' },
  { name: 'city', label: 'City' },
  { name: 'province', label: 'Province' },
  {
    name: 'postalCode',
    label: 'Postal code',
    hint: 'For example V6K 1A1. The area is filled from it',
  },
];

export function newClientValues(): NewClientValues {
  return {
    ...profileValues(),
    status: 'inquiry',
    contactName: '',
    contactRelationship: '',
    contactPhone: '',
    contactEmail: '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    province: 'BC',
    postalCode: '',
  };
}

export function newClientBody(values: NewClientValues) {
  const profile = { ...profileBody(values), status: values.status };
  if (values.status !== 'active') {
    return profile;
  }
  return {
    ...profile,
    contact: {
      name: values.contactName,
      relationship: blankToNull(values.contactRelationship),
      phone: blankToNull(values.contactPhone),
      email: blankToNull(values.contactEmail),
      canAuthorize: false,
      authorityNote: null,
    },
    location: {
      label: 'Home',
      addressLine1: values.addressLine1,
      addressLine2: blankToNull(values.addressLine2),
      city: values.city,
      province: values.province,
      postalCode: values.postalCode,
      accessNotes: null,
      areaId: null,
    },
  };
}

export const contactSchema = z.object({
  name: required('a name'),
  relationship: optional(100),
  phone: optional(40),
  email: optionalEmail,
  isPrimary: z.boolean(),
  canAuthorize: z.boolean(),
  authorityNote: optional(500),
});
export type ContactValues = z.infer<typeof contactSchema>;

export const contactFields: readonly Field[] = [
  { name: 'name', label: 'Name' },
  { name: 'relationship', label: 'Relationship' },
  { name: 'phone', label: 'Phone', type: 'tel' },
  { name: 'email', label: 'Email', type: 'email' },
  { name: 'isPrimary', label: 'Primary contact', type: 'checkbox' },
  { name: 'canAuthorize', label: 'Can make decisions for the client', type: 'checkbox' },
  { name: 'authorityNote', label: 'Authority details' },
];

/** There is always a primary contact, so one is replaced by ticking another, not by unticking. */
export const primaryContactFields = contactFields.filter((field) => field.name !== 'isPrimary');

export function contactValues(contact?: Contact): ContactValues {
  return {
    name: contact?.name ?? '',
    relationship: contact?.relationship ?? '',
    phone: contact?.phone ?? '',
    email: contact?.email ?? '',
    isPrimary: contact?.isPrimary ?? false,
    canAuthorize: contact?.canAuthorize ?? false,
    authorityNote: contact?.authorityNote ?? '',
  };
}

export function contactBody(values: ContactValues) {
  return {
    ...values,
    relationship: blankToNull(values.relationship),
    phone: blankToNull(values.phone),
    email: blankToNull(values.email),
    authorityNote: blankToNull(values.authorityNote),
  };
}

const locationShape = z
  .object({
    label: required('a label', 100),
    addressLine1: required('the street address'),
    addressLine2: optional(),
    city: required('a city', 100),
    province: required('a province', 50),
    postalCode: required('a postal code', 20),
    accessNotes: optional(2000),
    isPrimary: z.boolean(),
    areaId: z.string(),
    keepArea: z.boolean(),
    /** The pin for the employee location check, as decimal degrees. */
    latitude: z
      .string()
      .trim()
      .refine(
        (value) => value === '' || /^-?\d{1,3}(\.\d+)?$/.test(value),
        'Use a number like 49.2569',
      ),
    longitude: z
      .string()
      .trim()
      .refine(
        (value) => value === '' || /^-?\d{1,3}(\.\d+)?$/.test(value),
        'Use a number like 49.2569',
      ),
  })
  .refine((values) => (values.latitude === '') === (values.longitude === ''), {
    path: ['longitude'],
    message: 'Give both numbers, or neither',
  });
export type LocationValues = z.infer<typeof locationShape>;

function areaOf(areas: AreaList | undefined, postalCode: string): Area | undefined {
  const prefix = postalPrefix(postalCode);
  return prefix ? areas?.areas.find((area) => area.postalPrefixes.includes(prefix)) : undefined;
}

function movedFrom(saved: Location, postalCode: string): boolean {
  const usual = (code: string) => normalizePostalCode(code) ?? code.trim();
  return usual(saved.postalCode) !== usual(postalCode);
}

/**
 * Whether a new postal code has left the saved area behind, so that someone has to choose. The
 * API asks the same question, and never replaces the saved area by itself.
 */
function areaLeftBehind(
  values: LocationValues,
  areas: AreaList | undefined,
  saved: Location | undefined,
): { saved: Area; now: Area | undefined } | null {
  const area = areas?.areas.find((item) => item.id === saved?.areaId);
  if (!saved || !area || values.areaId !== area.id) return null;
  if (!normalizePostalCode(values.postalCode) || !movedFrom(saved, values.postalCode)) return null;
  const now = areaOf(areas, values.postalCode);
  const fits = now ? now.id === area.id : areaOf(areas, saved.postalCode)?.id !== area.id;
  return fits ? null : { saved: area, now };
}

export function locationSchema(areas: AreaList | undefined, saved?: Location) {
  return locationShape.superRefine((values, context) => {
    // An address saved before codes were checked can be edited without changing its code.
    const unchanged = values.postalCode === saved?.postalCode && values.province === saved.province;
    const problem = unchanged ? null : postalCodeProblem(values.postalCode, values.province);
    if (problem) {
      context.addIssue({ code: 'custom', path: ['postalCode'], message: problem });
      return;
    }
    if (!values.keepArea && areaLeftBehind(values, areas, saved)) {
      context.addIssue({
        code: 'custom',
        path: ['areaId'],
        message: 'Choose the area for the new postal code, or tick the box to keep this one.',
      });
    }
  });
}

/** Says where the area comes from: the postal code, or a person's choice. */
function areaHint(values: LocationValues, areas: AreaList | undefined, saved?: Location): string {
  const prefix = postalPrefix(values.postalCode);
  const suggested = areaOf(areas, values.postalCode);
  if (values.areaId && prefix) {
    if (suggested?.id === values.areaId) {
      return `Matches the postal code: ${prefix} is in ${suggested.name}.`;
    }
    return suggested
      ? `Chosen by hand: ${prefix} is in ${suggested.name}.`
      : `Chosen by hand: no area lists ${prefix}.`;
  }
  if (!values.areaId && prefix && (!saved || movedFrom(saved, values.postalCode))) {
    return suggested
      ? `Will be ${suggested.name}, from the postal code ${prefix}, unless you choose another.`
      : `No area lists ${prefix}. Choose one, or travel stays unknown.`;
  }
  return 'Used to suggest caregivers nearby and estimate travel. Left empty, a new postal code fills it.';
}

export const locationFields =
  (areas: AreaList | undefined, saved?: Location) =>
  (values: LocationValues): readonly Field[] => {
    const left = areaLeftBehind(values, areas, saved);
    return [
      { name: 'label', label: 'Label', hint: 'For example Home' },
      { name: 'addressLine1', label: 'Street address' },
      { name: 'addressLine2', label: 'Unit or suite' },
      { name: 'city', label: 'City' },
      { name: 'province', label: 'Province' },
      { name: 'postalCode', label: 'Postal code', hint: 'For example V6K 1A1' },
      {
        name: 'areaId',
        label: 'Area',
        type: 'select',
        options: areaOptions(areas),
        hint: areaHint(values, areas, saved),
      },
      ...(left
        ? [
            {
              name: 'keepArea',
              label: `Keep ${left.saved.name}`,
              type: 'checkbox',
              hint: left.now
                ? `The new postal code is in ${left.now.name}. Choose it above, or keep ${left.saved.name}.`
                : `The new postal code isn’t in ${left.saved.name}. Choose another area above, or keep it.`,
            } as const,
          ]
        : []),
      { name: 'accessNotes', label: 'Access instructions', type: 'textarea' },
      {
        name: 'latitude',
        label: 'Pin: latitude',
        hint: 'Only needed if your agency checks where employees clock in. In Google Maps, right-click the front door and copy the first number.',
      },
      {
        name: 'longitude',
        label: 'Pin: longitude',
        hint: 'The second number, for example -123.1465',
      },
      { name: 'isPrimary', label: 'Primary location', type: 'checkbox' },
    ];
  };

export function locationValues(location?: Location): LocationValues {
  return {
    label: location?.label ?? '',
    addressLine1: location?.addressLine1 ?? '',
    addressLine2: location?.addressLine2 ?? '',
    city: location?.city ?? '',
    province: location?.province ?? 'BC',
    postalCode: location?.postalCode ?? '',
    accessNotes: location?.accessNotes ?? '',
    isPrimary: location?.isPrimary ?? false,
    areaId: location?.areaId ?? '',
    keepArea: false,
    latitude: location?.latitude == null ? '' : String(location.latitude),
    longitude: location?.longitude == null ? '' : String(location.longitude),
  };
}

export function locationBody({ keepArea: _, ...values }: LocationValues) {
  return {
    ...values,
    addressLine2: blankToNull(values.addressLine2),
    accessNotes: blankToNull(values.accessNotes),
    areaId: blankToNull(values.areaId),
    latitude: values.latitude === '' ? null : Number(values.latitude),
    longitude: values.longitude === '' ? null : Number(values.longitude),
  };
}
