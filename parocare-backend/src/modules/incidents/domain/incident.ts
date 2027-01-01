import type { RecordMeta } from '../../../shared/persistence/record-store.js';

export const SEVERITIES = ['low', 'medium', 'high'] as const;
/** What happened, for sorting and reporting. A complaint is about service; the rest are events. */
export const INCIDENT_KINDS = ['incident', 'complaint', 'medication', 'error', 'other'] as const;
export type IncidentKind = (typeof INCIDENT_KINDS)[number];
export const ENTRY_KINDS = [
  'created',
  'note',
  'action',
  'severity',
  'owner',
  'resolved',
  'reopened',
] as const;

/** A complaint or incident to follow up. Not an emergency system. */
export type Incident = RecordMeta & {
  number: number;
  kind: IncidentKind;
  summary: string;
  description: string | null;
  /** When it happened, if known. */
  occurredAt: Date | null;
  /** When the office first heard of it, which can be later. */
  officeKnewAt: Date | null;
  severity: (typeof SEVERITIES)[number];
  status: 'open' | 'resolved';
  ownerId: string | null;
  clientId: string | null;
  caregiverId: string | null;
  visitId: string | null;
  resolution: string | null;
  resolvedAt: Date | null;
  resolvedBy: string | null;
};

/** The timeline. Entries are only ever added. */
export type Entry = RecordMeta & {
  incidentId: string;
  kind: (typeof ENTRY_KINDS)[number];
  body: string;
  seq?: number;
};
