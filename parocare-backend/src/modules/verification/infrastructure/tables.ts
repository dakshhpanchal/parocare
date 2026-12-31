import {
  bigint,
  date,
  doublePrecision,
  integer,
  pgTable,
  text,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

import { auditColumns, instant } from '../../../database/columns.js';
import type { ReviewAction } from '../domain/review.js';

const base = () => ({
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  visitId: uuid('visit_id').notNull(),
});

export const clockEventsTable = pgTable('clock_events', {
  ...base(),
  caregiverId: uuid('caregiver_id').notNull(),
  type: varchar('type', { length: 5 }).$type<'in' | 'out'>().notNull(),
  occurredAt: instant('occurred_at').notNull(),
  scheduledDate: date('scheduled_date', { mode: 'string' }).notNull(),
  scheduledStartMinute: integer('scheduled_start_minute').notNull(),
  scheduledEndMinute: integer('scheduled_end_minute').notNull(),
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  accuracyMeters: integer('accuracy_meters'),
  distanceMeters: integer('distance_meters'),
  locationStatus: varchar('location_status', { length: 10 }).$type<
    'inside' | 'outside' | 'missing' | 'unpinned'
  >(),
  ...auditColumns(),
});

export const visitNotesTable = pgTable('visit_notes', {
  ...base(),
  caregiverId: uuid('caregiver_id'),
  body: text('body').notNull(),
  ...auditColumns(),
});

export const visitReviewsTable = pgTable('visit_reviews', {
  ...base(),
  caregiverId: uuid('caregiver_id'),
  action: varchar('action', { length: 20 }).$type<ReviewAction>().notNull(),
  reason: varchar('reason', { length: 500 }).notNull(),
  actualStart: instant('actual_start'),
  actualEnd: instant('actual_end'),
  seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
  ...auditColumns(),
});
