import { z } from 'zod';

import type { Field } from '../../records/form-dialog';
import { blankToNull, optional, optionalEmail, required, toList } from '../../records/values';
import type { Caregiver } from './model';

export const profileSchema = z.object({
  name: required('a name'),
  email: optionalEmail,
  phone: optional(40),
  status: z.enum(['onboarding', 'active', 'on_leave', 'inactive']),
  skills: optional(2000),
  serviceAreas: optional(2000),
  workPreferences: optional(2000),
  gender: z.enum(['', 'female', 'male', 'other']),
  petAllergy: z.boolean(),
  smokeFreeOnly: z.boolean(),
  areaIds: z.array(z.string()),
  // Text, so that blank stays blank instead of becoming zero.
  preferredHours: z
    .string()
    .trim()
    .refine((value) => {
      const hours = Number(value);
      return !value || (hours >= 0 && hours <= 168 && Number.isInteger(hours * 60));
    }, 'Use 0 to 168 hours, or leave blank'),
});
export type ProfileValues = z.infer<typeof profileSchema>;

/** Profile fields; `areas` are the agency's areas as options. */
export const profileFields = (
  areas: ReadonlyArray<{ value: string; label: string }>,
): readonly Field[] => [
  { name: 'name', label: 'Full name' },
  { name: 'email', label: 'Email', type: 'email' },
  { name: 'phone', label: 'Phone', type: 'tel' },
  {
    name: 'status',
    label: 'Status',
    type: 'select',
    hint: 'Only active caregivers can be scheduled',
    options: [
      { value: 'onboarding', label: 'Onboarding' },
      { value: 'active', label: 'Active' },
      { value: 'on_leave', label: 'On leave' },
      { value: 'inactive', label: 'Inactive' },
    ],
  },
  { name: 'skills', label: 'Skills', hint: 'Separate with commas' },
  {
    name: 'preferredHours',
    label: 'Preferred weekly hours',
    hint: 'For suggestions only, not a legal limit',
  },
  {
    name: 'areaIds',
    label: 'Main areas',
    type: 'checks',
    options: areas,
  },
  {
    name: 'serviceAreas',
    label: 'Other places they will travel to',
    hint: 'Cities or neighbourhoods. Separate with commas',
  },
  {
    name: 'gender',
    label: 'Gender',
    type: 'select',
    hint: 'Used when a client asks for a female or male caregiver',
    options: [
      { value: '', label: 'Not recorded' },
      { value: 'female', label: 'Female' },
      { value: 'male', label: 'Male' },
      { value: 'other', label: 'Another gender' },
    ],
  },
  { name: 'petAllergy', label: 'Allergic to pets', type: 'checkbox' },
  { name: 'smokeFreeOnly', label: 'Only works in smoke-free homes', type: 'checkbox' },
  {
    name: 'workPreferences',
    label: 'Work preferences',
    type: 'textarea',
    hint: 'For example preferred shifts or visit types. Guidance only',
  },
];

export function profileValues(caregiver?: Caregiver): ProfileValues {
  const minutes = caregiver?.preferredWeeklyMinutes ?? null;
  return {
    name: caregiver?.name ?? '',
    email: caregiver?.email ?? '',
    phone: caregiver?.phone ?? '',
    status: caregiver?.status ?? 'active',
    skills: caregiver?.skills.join(', ') ?? '',
    serviceAreas: caregiver?.serviceAreas.join(', ') ?? '',
    workPreferences: caregiver?.workPreferences ?? '',
    gender: caregiver?.gender ?? '',
    petAllergy: caregiver?.petAllergy ?? false,
    smokeFreeOnly: caregiver?.smokeFreeOnly ?? false,
    areaIds: caregiver?.areaIds ?? [],
    preferredHours: minutes === null ? '' : String(minutes / 60),
  };
}

export function profileBody(values: ProfileValues) {
  return {
    name: values.name,
    email: blankToNull(values.email),
    phone: blankToNull(values.phone),
    status: values.status,
    skills: toList(values.skills),
    serviceAreas: toList(values.serviceAreas),
    workPreferences: blankToNull(values.workPreferences),
    gender: values.gender || null,
    petAllergy: values.petAllergy,
    smokeFreeOnly: values.smokeFreeOnly,
    areaIds: values.areaIds,
    preferredWeeklyMinutes: values.preferredHours
      ? Math.round(Number(values.preferredHours) * 60)
      : null,
  };
}
