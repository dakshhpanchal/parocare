import type { StatusTone } from '@parocare/ui';

import type { Data } from '../../records/api';

export type Caregiver = Data<'/api/v1/caregivers/{id}'>;
export type CaregiverSummary = Data<'/api/v1/caregivers'>[number];
export type Engagement = Data<'/api/v1/caregivers/{id}/engagements'>[number];
export type CredentialType = Data<'/api/v1/credential-types'>[number];
export type Credential = Data<'/api/v1/caregivers/{id}/credentials'>[number];
export type Availability = Data<'/api/v1/caregivers/{id}/availability'>;
export type TimeOff = Data<'/api/v1/time-off'>[number];
export type CredentialChange = Data<'/api/v1/caregivers/{id}/credentials/history'>[number];
export type TimeOffImpact = Data<'/api/v1/time-off/{id}/impact'>;

type Badge = { label: string; tone: StatusTone };

export const STATUSES: Record<Caregiver['status'], Badge> = {
  onboarding: { label: 'Onboarding', tone: 'info' },
  active: { label: 'Active', tone: 'success' },
  on_leave: { label: 'On leave', tone: 'warning' },
  inactive: { label: 'Inactive', tone: 'neutral' },
};

export const CREDENTIAL_STATUSES: Record<Credential['status'], Badge> = {
  valid: { label: 'Valid', tone: 'success' },
  expiring: { label: 'Expiring', tone: 'warning' },
  expired: { label: 'Expired', tone: 'error' },
  notYetValid: { label: 'Not yet valid', tone: 'info' },
};

export const TIME_OFF_STATUSES: Record<TimeOff['status'], Badge> = {
  pending: { label: 'Pending', tone: 'warning' },
  approved: { label: 'Approved', tone: 'success' },
  declined: { label: 'Declined', tone: 'neutral' },
};

export const ENGAGEMENTS: Record<Engagement['type'], string> = {
  employee: 'Employee',
  contractor: 'Contractor',
};

export const CREDENTIAL_FILTERS = [
  { value: '', label: 'All' },
  { value: 'missing', label: 'Required missing' },
  { value: 'expired', label: 'Expired' },
  { value: 'notYetValid', label: 'Not yet valid' },
  { value: 'expiring', label: 'Expiring' },
] as const;

/** A moment in the reader's own time. */
export const momentText = (moment: string) => new Date(moment).toLocaleString('en-CA');

/** "Asha Patel · 2026-01-31, 6:30 a.m.", or only the moment when nobody on the staff did it. */
export function whoAndWhen(name: string | null, moment: string | null): string {
  return [name, moment && momentText(moment)].filter(Boolean).join(' · ');
}

export function hours(minutes: number | null): string {
  return minutes === null ? '—' : `${minutes / 60}`;
}

export function credentialSummary(summary: CaregiverSummary['credentials']): Badge | null {
  if (!summary) {
    return null;
  }
  if (summary.missingMandatory) {
    return { label: `${summary.missingMandatory} required missing`, tone: 'error' };
  }
  if (summary.expired) {
    return { label: `${summary.expired} expired`, tone: 'error' };
  }
  if (summary.notYetValid) {
    return { label: `${summary.notYetValid} not yet valid`, tone: 'warning' };
  }
  if (summary.expiring) {
    return { label: `${summary.expiring} expiring`, tone: 'warning' };
  }
  return { label: 'Nothing due', tone: 'success' };
}
