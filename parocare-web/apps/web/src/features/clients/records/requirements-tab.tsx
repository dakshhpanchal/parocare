'use client';

import { Can, Permission, useCan } from '@parocare/permissions';
import { Button, Details } from '@parocare/ui';
import { z } from 'zod';

import { useRecord, useRecordPage, type Data } from '../../records/api';
import { FormDialog } from '../../records/form-dialog';
import { Loaded } from '../../records/query-state';
import { blankToNull, optional } from '../../records/values';
import { skillOptions, useSkills } from '../../skills/model';
import type { Requirements } from './model';

type CredentialType = Data<'/api/v1/credential-types'>[number];
type Caregiver = Data<'/api/v1/caregivers'>[number];

const schema = z
  .object({
    serviceType: optional(),
    serviceFrequency: optional(),
    preferences: optional(2000),
    careNotes: optional(5000),
    requiredCredentialTypeIds: z.array(z.string()),
    requiredSkills: z.array(z.string()),
    excludedCaregiverIds: z.array(z.string()),
    priority: z.enum(['EP0', 'EP1']),
    hasPets: z.boolean(),
    smokingHome: z.boolean(),
    genderPreference: z.enum(['', 'female', 'male']),
    genderStrict: z.boolean(),
  })
  .refine((values) => !values.genderStrict || values.genderPreference !== '', {
    message: 'Choose the caregiver gender first',
    path: ['genderPreference'],
  });

const PRIORITY_OPTIONS = [
  { value: 'EP1', label: 'EP1: can move to another day if the family agrees' },
  { value: 'EP0', label: 'EP0: never miss a visit, cover first' },
] as const;
const GENDER_OPTIONS = [
  { value: '', label: 'No preference' },
  { value: 'female', label: 'Female caregiver' },
  { value: 'male', label: 'Male caregiver' },
] as const;
const GENDER_TEXT = { female: 'Female caregiver', male: 'Male caregiver' } as const;

function genderText(current: Requirements): string | null {
  if (!current.genderPreference) {
    return null;
  }
  const text = GENDER_TEXT[current.genderPreference];
  return current.genderStrict ? `${text} only` : `${text} preferred`;
}

export function RequirementsTab({ clientId }: { clientId: string }) {
  const path = `/clients/${clientId}/requirements`;
  const requirements = useRecord<Requirements>(path);
  const types = useRecord<CredentialType[]>('/credential-types');
  const skills = useSkills();
  const canSeeCaregivers = useCan(Permission.caregivers.profiles.read);
  // The first hundred by name covers the pilot size.
  const caregivers = useRecordPage<Caregiver>('/caregivers', { pageSize: 100, direction: 'asc' });

  const typeOptions = (types.data ?? []).map((type) => ({ value: type.id, label: type.name }));
  const caregiverOptions = (caregivers.data?.items ?? []).map((item) => ({
    value: item.id,
    label: item.name,
  }));
  const names = (
    ids: readonly string[],
    options: ReadonlyArray<{ value: string; label: string }>,
  ) =>
    ids.map((id) => options.find((option) => option.value === id)?.label ?? 'Unknown').join(', ');

  return (
    <Loaded query={requirements}>
      {(current) => (
        <>
          <Details
            items={[
              ['Priority', current.priority === 'EP0' ? 'EP0: never miss' : 'EP1: can be moved'],
              ['Service', current.serviceType],
              ['How often', current.serviceFrequency],
              ['Preferences', current.preferences],
              ['Care requirements', current.careNotes],
              ['Required credentials', names(current.requiredCredentialTypeIds, typeOptions)],
              ['Required skills', current.requiredSkills.join(', ')],
              ['Caregiver gender', genderText(current)],
              [
                'Home',
                [current.hasPets ? 'Has pets' : null, current.smokingHome ? 'Someone smokes' : null]
                  .filter(Boolean)
                  .join(', ') || null,
              ],
              [
                'Do not assign',
                canSeeCaregivers
                  ? names(current.excludedCaregiverIds, caregiverOptions)
                  : `${current.excludedCaregiverIds.length} caregivers`,
              ],
            ]}
          />
          {/* Saving needs the caregiver list, or exclusions could be silently dropped. */}
          {canSeeCaregivers && types.data && skills.data && caregivers.data ? (
            <Can need={Permission.clients.requirements.update}>
              <div>
                <FormDialog
                  title="Edit care requirements"
                  trigger={<Button variant="outline">Edit requirements</Button>}
                  schema={schema}
                  initial={{
                    serviceType: current.serviceType ?? '',
                    serviceFrequency: current.serviceFrequency ?? '',
                    preferences: current.preferences ?? '',
                    careNotes: current.careNotes ?? '',
                    requiredCredentialTypeIds: current.requiredCredentialTypeIds,
                    requiredSkills: current.requiredSkills,
                    excludedCaregiverIds: current.excludedCaregiverIds,
                    priority: current.priority,
                    hasPets: current.hasPets,
                    smokingHome: current.smokingHome,
                    genderPreference: current.genderPreference ?? '',
                    genderStrict: current.genderStrict,
                  }}
                  fields={[
                    {
                      name: 'priority',
                      label: 'Priority',
                      type: 'select',
                      options: PRIORITY_OPTIONS,
                    },
                    { name: 'serviceType', label: 'Service' },
                    {
                      name: 'serviceFrequency',
                      label: 'How often',
                      hint: 'For example: weekdays, mornings; or 3 visits a week',
                    },
                    {
                      name: 'preferences',
                      label: 'Preferences',
                      type: 'textarea',
                      hint: 'For example language or caregiver preferences. Guidance, not a rule',
                    },
                    { name: 'careNotes', label: 'Care requirements', type: 'textarea' },
                    {
                      name: 'requiredCredentialTypeIds',
                      label: 'Required credentials',
                      type: 'checks',
                      options: typeOptions,
                    },
                    {
                      name: 'requiredSkills',
                      label: 'Required skills',
                      type: 'checks',
                      options: skillOptions(skills.data, current.requiredSkills),
                    },
                    {
                      name: 'genderPreference',
                      label: 'Caregiver gender',
                      type: 'select',
                      options: GENDER_OPTIONS,
                    },
                    {
                      name: 'genderStrict',
                      label: 'Only this gender',
                      type: 'checkbox',
                      hint: 'Tick if the client won’t accept anyone else. Otherwise it’s a preference',
                    },
                    { name: 'hasPets', label: 'There are pets in the home', type: 'checkbox' },
                    { name: 'smokingHome', label: 'Someone smokes in the home', type: 'checkbox' },
                    {
                      name: 'excludedCaregiverIds',
                      label: 'Do not assign',
                      type: 'checks',
                      options: caregiverOptions,
                    },
                  ]}
                  write={(values) => ({
                    method: 'PUT',
                    path,
                    body: {
                      serviceType: blankToNull(values.serviceType),
                      serviceFrequency: blankToNull(values.serviceFrequency),
                      preferences: blankToNull(values.preferences),
                      careNotes: blankToNull(values.careNotes),
                      requiredCredentialTypeIds: values.requiredCredentialTypeIds,
                      requiredSkills: values.requiredSkills,
                      excludedCaregiverIds: values.excludedCaregiverIds,
                      priority: values.priority,
                      hasPets: values.hasPets,
                      smokingHome: values.smokingHome,
                      genderPreference: values.genderPreference || null,
                      genderStrict: values.genderStrict,
                      version: current.version,
                    },
                  })}
                  done="Requirements saved"
                />
              </div>
            </Can>
          ) : null}
        </>
      )}
    </Loaded>
  );
}
