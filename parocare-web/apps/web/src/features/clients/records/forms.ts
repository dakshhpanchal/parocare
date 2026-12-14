import { z } from 'zod';

import type { Field } from '../../records/form-dialog';
import { blankToNull, optional, optionalDate, optionalEmail, required } from '../../records/values';
import type { Client, Contact, Location } from './model';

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

export const locationSchema = z.object({
  label: required('a label', 100),
  addressLine1: required('the street address'),
  addressLine2: optional(),
  city: required('a city', 100),
  province: required('a province', 50),
  postalCode: required('a postal code', 20),
  accessNotes: optional(2000),
  isPrimary: z.boolean(),
  areaId: z.string(),
});
export type LocationValues = z.infer<typeof locationSchema>;

/** Location fields; `areas` are the agency's areas as select options. */
export const locationFields = (
  areas: ReadonlyArray<{ value: string; label: string }>,
): readonly Field[] => [
  { name: 'label', label: 'Label', hint: 'For example Home' },
  { name: 'addressLine1', label: 'Street address' },
  { name: 'addressLine2', label: 'Unit or suite' },
  { name: 'city', label: 'City' },
  { name: 'province', label: 'Province' },
  { name: 'postalCode', label: 'Postal code' },
  {
    name: 'areaId',
    label: 'Area',
    type: 'select',
    options: areas,
    hint: 'Used to suggest caregivers nearby and estimate travel',
  },
  { name: 'accessNotes', label: 'Access instructions', type: 'textarea' },
  { name: 'isPrimary', label: 'Primary location', type: 'checkbox' },
];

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
  };
}

export function locationBody(values: LocationValues) {
  return {
    ...values,
    addressLine2: blankToNull(values.addressLine2),
    accessNotes: blankToNull(values.accessNotes),
    areaId: blankToNull(values.areaId),
  };
}
