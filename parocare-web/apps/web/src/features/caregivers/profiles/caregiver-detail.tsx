'use client';

import { Can, Permission, useCan } from '@parocare/permissions';
import {
  Alert,
  Button,
  Details,
  NoAccessState,
  PageHeader,
  StatusBadge,
  Tabs,
  type Tab,
} from '@parocare/ui';
import Link from 'next/link';

import { useRecord } from '../../records/api';
import { FormDialog } from '../../records/form-dialog';
import { Loaded } from '../../records/query-state';
import { AccountPanel } from './account-panel';
import { AvailabilityTab } from './availability-tab';
import { CredentialsTab } from './credentials-tab';
import { EngagementsTab } from './engagements-tab';
import { areaName, areaOptions, useAreas } from '../../agency/areas/model';
import { skillOptions, useSkills } from '../../skills/model';
import {
  missingContact,
  profileBody,
  profileFields,
  profileValues,
  savedProfileSchema,
} from './forms';
import { hours, STATUSES, type Caregiver } from './model';
import { TimeOffTab } from './time-off';

function ProfileTab({ caregiver }: { caregiver: Caregiver }) {
  const areas = useAreas(useCan(Permission.agency.settings.read));
  const canLink = useCan(Permission.caregivers.profiles.linkAccount);
  return (
    <>
      <Details
        items={[
          ['Full name', caregiver.name],
          ['Email', caregiver.email],
          ['Phone', caregiver.phone],
          ['Skills', caregiver.skills.join(', ')],
          ['Preferred weekly hours', hours(caregiver.preferredWeeklyMinutes)],
          [
            'Main areas',
            caregiver.areaIds.map((id) => areaName(areas.data, id) ?? 'Removed area').join(', '),
          ],
          ['Other places', caregiver.serviceAreas.join(', ')],
          [
            'Gender',
            caregiver.gender === 'other'
              ? 'Another gender'
              : caregiver.gender
                ? caregiver.gender[0]!.toUpperCase() + caregiver.gender.slice(1)
                : null,
          ],
          [
            'Matching',
            [
              caregiver.petAllergy ? 'Allergic to pets' : null,
              caregiver.smokeFreeOnly ? 'Smoke-free homes only' : null,
            ]
              .filter(Boolean)
              .join(', ') || null,
          ],
          ['Work preferences', caregiver.workPreferences],
        ]}
      />
      {canLink ? <AccountPanel caregiver={caregiver} /> : null}
    </>
  );
}

function Detail({ id }: { id: string }) {
  const caregiver = useRecord<Caregiver>(`/caregivers/${id}`);
  const areas = useAreas(useCan(Permission.agency.settings.read));
  const skills = useSkills();
  const canEngagements = useCan(Permission.caregivers.engagements.read);
  const canCredentials = useCan(Permission.caregivers.credentials.read);
  const canAvailability = useCan(Permission.caregivers.availability.read);
  const canTimeOff = useCan(Permission.caregivers.timeOff.read);

  return (
    <Loaded query={caregiver}>
      {(record) => {
        const skillChoices = skillOptions(skills.data, record.skills);
        const missing = missingContact(record);
        const tabs: Array<Tab | false> = [
          { value: 'profile', label: 'Profile', content: <ProfileTab caregiver={record} /> },
          canEngagements && {
            value: 'engagement',
            label: 'Engagement',
            content: <EngagementsTab caregiverId={id} />,
          },
          canCredentials && {
            value: 'credentials',
            label: 'Credentials',
            content: <CredentialsTab caregiverId={id} />,
          },
          canAvailability && {
            value: 'availability',
            label: 'Availability',
            content: <AvailabilityTab caregiverId={id} />,
          },
          canTimeOff && {
            value: 'timeOff',
            label: 'Time off',
            content: <TimeOffTab caregiverId={id} />,
          },
        ];
        return (
          <>
            <PageHeader
              title={record.name}
              action={
                <Can need={Permission.caregivers.profiles.update}>
                  <FormDialog
                    title="Edit profile"
                    trigger={<Button>Edit profile</Button>}
                    schema={savedProfileSchema(record)}
                    fields={profileFields(areaOptions(areas.data, '').slice(1), skillChoices)}
                    initial={profileValues(record, skillChoices)}
                    notice={missing ? <Alert>{missing}</Alert> : null}
                    write={(values) => ({
                      method: 'PATCH',
                      path: `/caregivers/${id}`,
                      body: { ...profileBody(values), version: record.version },
                    })}
                    done="Profile saved"
                  />
                </Can>
              }
            />
            <div>
              <StatusBadge tone={STATUSES[record.status].tone}>
                {STATUSES[record.status].label}
              </StatusBadge>
            </div>
            <Tabs label="Caregiver record" tabs={tabs.filter((tab) => tab !== false)} />
          </>
        );
      }}
    </Loaded>
  );
}

export function CaregiverDetail({ id }: { id: string }) {
  const canRead = useCan(Permission.caregivers.profiles.read);
  return (
    <>
      <Link href="/caregivers" className="text-primary underline">
        Back to caregivers
      </Link>
      {canRead ? <Detail id={id} /> : <NoAccessState />}
    </>
  );
}
