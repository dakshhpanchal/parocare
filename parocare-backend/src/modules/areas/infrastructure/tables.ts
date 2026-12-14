import { integer, pgTable, text, uuid, varchar } from 'drizzle-orm/pg-core';

import { auditColumns } from '../../../database/columns.js';

export const serviceAreasTable = pgTable('service_areas', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: varchar('name', { length: 100 }).notNull(),
  postalPrefixes: text('postal_prefixes').array().notNull().default([]),
  ...auditColumns(),
});

export const areaTravelTable = pgTable('area_travel', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  firstAreaId: uuid('first_area_id').notNull(),
  secondAreaId: uuid('second_area_id').notNull(),
  minutes: integer('minutes').notNull(),
  ...auditColumns(),
});
