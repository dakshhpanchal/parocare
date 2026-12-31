import type { RecordMeta } from '../../../shared/persistence/record-store.js';

/** Evidence of when someone arrived or left. Never edited; corrections are added beside it. */
export type ClockEvent = RecordMeta & {
  visitId: string;
  caregiverId: string;
  type: 'in' | 'out';
  occurredAt: Date;
  scheduledDate: string;
  scheduledStartMinute: number;
  scheduledEndMinute: number;
  /** Only for employees while the agency checks location. */
  latitude?: number | null;
  longitude?: number | null;
  accuracyMeters?: number | null;
  distanceMeters?: number | null;
  locationStatus?: 'inside' | 'outside' | 'missing' | 'unpinned' | null;
};

export type VisitNote = RecordMeta & {
  visitId: string;
  caregiverId: string | null;
  body: string;
};
