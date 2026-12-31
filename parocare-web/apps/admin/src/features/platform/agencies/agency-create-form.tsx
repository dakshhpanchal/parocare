'use client';

import { ApiError } from '@parocare/api';
import { useCan } from '@parocare/permissions/platform';
import { PlatformPermission } from '@parocare/permissions/platform';
import { Alert, Button, NoAccessState, PageHeader, SelectField, TextField } from '@parocare/ui';
import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

import { agenciesApi } from './api';

const PROVINCES = [
  { value: 'AB', label: 'Alberta' },
  { value: 'BC', label: 'British Columbia' },
  { value: 'MB', label: 'Manitoba' },
  { value: 'NB', label: 'New Brunswick' },
  { value: 'NL', label: 'Newfoundland and Labrador' },
  { value: 'NS', label: 'Nova Scotia' },
  { value: 'NT', label: 'Northwest Territories' },
  { value: 'NU', label: 'Nunavut' },
  { value: 'ON', label: 'Ontario' },
  { value: 'PE', label: 'Prince Edward Island' },
  { value: 'QC', label: 'Quebec' },
  { value: 'SK', label: 'Saskatchewan' },
  { value: 'YT', label: 'Yukon' },
];

const TIMEZONES = [
  { value: 'America/Vancouver', label: 'Pacific (Vancouver)' },
  { value: 'America/Edmonton', label: 'Mountain (Edmonton)' },
  { value: 'America/Regina', label: 'Saskatchewan (Regina, no daylight saving)' },
  { value: 'America/Winnipeg', label: 'Central (Winnipeg)' },
  { value: 'America/Toronto', label: 'Eastern (Toronto)' },
  { value: 'America/Halifax', label: 'Atlantic (Halifax)' },
  { value: 'America/Moncton', label: 'Atlantic (Moncton)' },
  { value: 'America/St_Johns', label: 'Newfoundland (St. John’s)' },
  { value: 'America/Whitehorse', label: 'Yukon (Whitehorse)' },
  { value: 'America/Yellowknife', label: 'Mountain (Yellowknife)' },
  { value: 'America/Iqaluit', label: 'Eastern (Iqaluit)' },
];

/** The usual clock for each province; it can still be changed. */
const ZONE_FOR: Record<string, string> = {
  AB: 'America/Edmonton', BC: 'America/Vancouver', MB: 'America/Winnipeg', NB: 'America/Moncton',
  NL: 'America/St_Johns', NS: 'America/Halifax', NT: 'America/Yellowknife', NU: 'America/Iqaluit',
  ON: 'America/Toronto', PE: 'America/Halifax', QC: 'America/Toronto', SK: 'America/Regina',
  YT: 'America/Whitehorse',
};

export function AgencyCreateForm() {
  const canCreate = useCan(PlatformPermission.agencies.create);
  const router = useRouter();
  const [agencyName, setAgencyName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [province, setProvince] = useState('BC');
  const [timezone, setTimezone] = useState('America/Vancouver');
  const create = useMutation({ mutationFn: () => agenciesApi.create({ agencyName: agencyName.trim(), ownerName: ownerName.trim(), ownerEmail: ownerEmail.trim(), province, timezone }) });

  if (!canCreate) return <NoAccessState title="You don’t have permission to create agencies" />;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    create.mutate(undefined, {
      onSuccess: (result) => router.push(`/agencies/${result.agencyId}?created=1`),
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Create agency" description="Create the agency and queue its owner invitation." />
      {create.error ? <Alert>{create.error instanceof ApiError ? create.error.message : 'Could not create the agency.'}</Alert> : null}
      {create.data ? (
        <Alert tone="success">Agency created. Owner invitation status: {create.data.ownerInvitationStatus}.</Alert>
      ) : null}
      <form onSubmit={submit} className="flex max-w-2xl flex-col gap-4 rounded-lg border bg-card p-6">
        <TextField label="Agency name" required maxLength={200} value={agencyName} onChange={(event) => setAgencyName(event.target.value)} />
        <TextField label="Owner name" required maxLength={200} value={ownerName} onChange={(event) => setOwnerName(event.target.value)} />
        <TextField label="Owner email" type="email" required maxLength={320} value={ownerEmail} onChange={(event) => setOwnerEmail(event.target.value)} />
        <SelectField
          label="Province or territory"
          value={province}
          options={PROVINCES}
          onChange={(event) => {
            setProvince(event.target.value);
            setTimezone(ZONE_FOR[event.target.value] ?? timezone);
          }}
        />
        <SelectField
          label="Timezone"
          hint="Visit times, timesheets and reminders use this clock."
          value={timezone}
          options={TIMEZONES}
          onChange={(event) => setTimezone(event.target.value)}
        />
        <p className="text-sm text-muted-foreground">The owner gets an email invitation to set their password.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild><Link href="/agencies">Cancel</Link></Button>
          <Button type="submit" loading={create.isPending} disabled={!agencyName.trim() || !ownerName.trim() || !ownerEmail.trim()}>
            Create agency and invite owner
          </Button>
        </div>
      </form>
    </div>
  );
}
