import { z } from 'zod';

import type { Field } from '../../records/form-dialog';
import { blankToNull, optional, optionalEmail, required, toList } from '../../records/values';
import type { Caregiver } from './model';

export const profileSchema = z.object({
  name: required('a name'),
  email: optionalEmail,
  phone: required('a phone number', 40).refine(
    (value) => value.replace(/\D/g, '').length >= 7,
    'Enter a phone number with at least 7 digits',
  ),
  status: z.enum(['onboarding', 'active', 'on_leave', 'inactive']),
  skills: z.array(z.string()),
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

/** Someone with a sign-in account needs an email address as well. */
const signInProfileSchema = profileSchema.refine((values) => values.email !== '', {
  path: ['email'],
  message: 'Enter an email: this caregiver has a sign-in account',
});

/**
 * For editing a saved profile. Contact details it already lacks have to be added, except to make
 * the caregiver inactive.
 */
export function savedProfileSchema(caregiver: Caregiver): z.ZodType<ProfileValues, ProfileValues> {
  const full = caregiver.userId ? signInProfileSchema : profileSchema;
  const saved = profileValues(caregiver);
  if (caregiver.status === 'inactive' || full.safeParse(saved).success) {
    return full;
  }
  return profileSchema.extend({ phone: optional(40) }).superRefine((values, context) => {
    const leaves =
      values.status === 'inactive' && values.phone === saved.phone && values.email === saved.email;
    if (leaves) {
      return;
    }
    for (const { path, message } of full.safeParse(values).error?.issues ?? []) {
      context.addIssue({ code: 'custom', path, message });
    }
  });
}

type Choice = { value: string; label: string };

/** What a saved profile has to be given before it can be saved again. */
export function missingContact(caregiver: Caregiver): string | null {
  const missing = [
    caregiver.phone ? null : 'a phone number',
    caregiver.userId && !caregiver.email ? 'an email address' : null,
  ].filter(Boolean);
  return missing.length > 0
    ? `This profile has no ${missing.map((item) => item!.replace(/^an? /, '')).join(' or ')}. Add ${missing.join(' and ')} to save it.${
        caregiver.status === 'inactive' ? '' : ' Only making the caregiver inactive works without.'
      }`
    : null;
}

/** Profile fields, with the agency's areas and skills as options. */
export const profileFields = (
  areas: readonly Choice[],
  skills: readonly Choice[],
): readonly Field[] => [
  { name: 'name', label: 'Full name' },
  { name: 'email', label: 'Email', type: 'email', hint: 'Needed only for signing in' },
  { name: 'phone', label: 'Phone (required)', type: 'tel' },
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
  { name: 'skills', label: 'Skills', type: 'checks', options: skills },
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

export function profileValues(
  caregiver?: Caregiver,
  skills: readonly Choice[] = [],
): ProfileValues {
  const minutes = caregiver?.preferredWeeklyMinutes ?? null;
  return {
    name: caregiver?.name ?? '',
    email: caregiver?.email ?? '',
    phone: caregiver?.phone ?? '',
    status: caregiver?.status ?? 'active',
    // Ticked in the list's own spelling.
    skills: (caregiver?.skills ?? []).map(
      (name) =>
        skills.find((skill) => skill.value.toLowerCase() === name.toLowerCase())?.value ?? name,
    ),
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
    skills: values.skills,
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
