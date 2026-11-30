import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { auditColumns } from '../../../database/columns.js';

export const usersTable = pgTable(
  'users',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    email: varchar('email', { length: 320 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    passwordHash: varchar('password_hash', { length: 255 }).notNull(),
    isActive: boolean('is_active').notNull().default(false),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex('users_tenant_email_active_uidx')
      .on(table.tenantId, table.email)
      .where(sql`${table.deletedAt} is null`),
    index('users_tenant_id_active_idx')
      .on(table.tenantId, table.id)
      .where(sql`${table.deletedAt} is null`),
    index('users_tenant_created_active_idx')
      .on(table.tenantId, table.createdAt, table.id)
      .where(sql`${table.deletedAt} is null`),
    check('users_version_positive', sql`${table.version} >= 1`),
  ],
);

export type UserRow = typeof usersTable.$inferSelect;
export type UserInsert = typeof usersTable.$inferInsert;
