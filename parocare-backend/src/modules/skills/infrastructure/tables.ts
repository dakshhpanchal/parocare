import { pgTable, text, uuid } from 'drizzle-orm/pg-core';

import { auditColumns } from '../../../database/columns.js';

export const skillsTable = pgTable('skills', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  ...auditColumns(),
});
