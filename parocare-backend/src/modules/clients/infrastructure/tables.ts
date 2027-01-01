import {
  bigint,
  boolean,
  date,
  doublePrecision,
  pgTable,
  text,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

import { auditColumns } from '../../../database/columns.js';
import type { ClientStatus, HealthChange, Requirements } from '../domain/client.js';

const base = () => ({
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
});
const child = () => ({ ...base(), clientId: uuid('client_id').notNull() });
const status = (name: string) => varchar(name, { length: 20 }).$type<ClientStatus>();

export const clientsTable = pgTable('clients', {
  ...base(),
  name: varchar('name', { length: 200 }).notNull(),
  preferredName: varchar('preferred_name', { length: 200 }),
  dateOfBirth: date('date_of_birth', { mode: 'string' }),
  serviceNotes: text('service_notes'),
  allergies: text('allergies'),
  medicalNotes: text('medical_notes'),
  carePlan: text('care_plan'),
  status: status('status').notNull(),
  expectedReturnOn: date('expected_return_on', { mode: 'string' }),
  ...auditColumns(),
});

export const clientContactsTable = pgTable('client_contacts', {
  ...child(),
  name: varchar('name', { length: 200 }).notNull(),
  relationship: varchar('relationship', { length: 100 }),
  phone: varchar('phone', { length: 40 }),
  email: varchar('email', { length: 320 }),
  isPrimary: boolean('is_primary').notNull(),
  canAuthorize: boolean('can_authorize').notNull(),
  authorityNote: varchar('authority_note', { length: 500 }),
  ...auditColumns(),
});

export const clientLocationsTable = pgTable('client_locations', {
  ...child(),
  label: varchar('label', { length: 100 }).notNull(),
  addressLine1: varchar('address_line1', { length: 200 }).notNull(),
  addressLine2: varchar('address_line2', { length: 200 }),
  city: varchar('city', { length: 100 }).notNull(),
  province: varchar('province', { length: 50 }).notNull(),
  postalCode: varchar('postal_code', { length: 20 }).notNull(),
  accessNotes: text('access_notes'),
  isPrimary: boolean('is_primary').notNull(),
  areaId: uuid('area_id'),
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  ...auditColumns(),
});

export const clientRequirementsTable = pgTable('client_requirements', {
  ...child(),
  serviceType: varchar('service_type', { length: 200 }),
  serviceFrequency: varchar('service_frequency', { length: 200 }),
  preferences: text('preferences'),
  careNotes: text('care_notes'),
  requiredCredentialTypeIds: uuid('required_credential_type_ids').array().notNull(),
  requiredSkills: text('required_skills').array().notNull(),
  excludedCaregiverIds: uuid('excluded_caregiver_ids').array().notNull(),
  priority: varchar('priority', { length: 3 }).$type<Requirements['priority']>().notNull(),
  hasPets: boolean('has_pets').notNull(),
  smokingHome: boolean('smoking_home').notNull(),
  genderPreference: varchar('gender_preference', { length: 10 }).$type<
    Requirements['genderPreference']
  >(),
  genderStrict: boolean('gender_strict').notNull(),
  ...auditColumns(),
});

export const clientStatusHistoryTable = pgTable('client_status_history', {
  ...child(),
  fromStatus: status('from_status'),
  toStatus: status('to_status').notNull(),
  reason: varchar('reason', { length: 500 }).notNull(),
  expectedReturnOn: date('expected_return_on', { mode: 'string' }),
  ...auditColumns(),
});

export const clientHealthHistoryTable = pgTable('client_health_history', {
  ...child(),
  field: varchar('field', { length: 20 }).$type<HealthChange['field']>().notNull(),
  before: text('before'),
  after: text('after'),
  /** Numbered by the database, for the order they were written in. */
  seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
  ...auditColumns(),
});
