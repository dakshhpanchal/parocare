import type { StatusTone } from '@parocare/ui';

import type { Data } from '../../records/api';

export type Client = Data<'/api/v1/clients/{id}'>;
export type ClientSummary = Data<'/api/v1/clients'>[number];
export type Contact = Data<'/api/v1/clients/{id}/contacts'>[number];
export type Location = Data<'/api/v1/clients/{id}/locations'>[number];
export type Requirements = Data<'/api/v1/clients/{id}/requirements'>;
export type StatusChange = Data<'/api/v1/clients/{id}/status-history'>[number];
export type HealthChange = Data<'/api/v1/clients/{id}/health-history'>[number];
export type AffectedVisit = Data<'/api/v1/clients/{id}/status-impact'>[number];

export const STATUSES: Record<Client['status'], { label: string; tone: StatusTone }> = {
  inquiry: { label: 'Inquiry', tone: 'info' },
  active: { label: 'Active', tone: 'success' },
  on_hold: { label: 'On hold', tone: 'warning' },
  hospitalized: { label: 'Hospitalized', tone: 'error' },
  discharged: { label: 'Discharged', tone: 'neutral' },
};

export const statusOptions = Object.entries(STATUSES).map(([value, { label }]) => ({
  value,
  label,
}));

/** The API holds the rule; this only leaves out what it would refuse. */
const NEXT_STATUSES: Record<Client['status'], ReadonlyArray<Client['status']>> = {
  inquiry: ['active', 'discharged'],
  active: ['on_hold', 'hospitalized', 'discharged'],
  on_hold: ['active', 'hospitalized', 'discharged'],
  hospitalized: ['active', 'on_hold', 'discharged'],
  discharged: ['active'],
};

export const nextStatusOptions = (from: Client['status']) =>
  NEXT_STATUSES[from].map((value) => ({ value, label: STATUSES[value].label }));

export const HEALTH_FIELDS: Record<HealthChange['field'], string> = {
  allergies: 'Allergies',
  medicalNotes: 'Medical notes',
  carePlan: 'Care plan',
};

/** For a save refused because the client may already have a record. */
export const confirmDuplicate = (submit: string) => ({
  code: 'POSSIBLE_DUPLICATE',
  submit,
  body: { confirmDuplicate: true },
});

export function momentText(moment: string): string {
  return new Date(moment).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' });
}
