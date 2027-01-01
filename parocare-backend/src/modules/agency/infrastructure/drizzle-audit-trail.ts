import { and, count, desc, eq, gte, inArray, lt, type SQL } from 'drizzle-orm';

import { auditLogTable as audit } from '../../../database/platform.tables.js';
import type { DatabaseContext } from '../../../database/transaction.js';
import { operatorsTable, usersTable } from '../../identity/infrastructure/tables.js';
import type { AuditFilter, AuditTrailRepository } from '../domain/audit-trail.js';

export class DrizzleAuditTrail implements AuditTrailRepository {
  constructor(private readonly database: DatabaseContext) {}

  async page(tenantId: string, filter: AuditFilter) {
    const parts: SQL[] = [eq(audit.tenantId, tenantId)];
    if (filter.actorId) parts.push(eq(audit.actorId, filter.actorId));
    if (filter.entityType) parts.push(eq(audit.entityType, filter.entityType));
    if (filter.from) parts.push(gte(audit.occurredAt, filter.from));
    if (filter.before) parts.push(lt(audit.occurredAt, filter.before));
    const where = and(...parts);
    const db = this.database.current();
    const [rows, totals] = await Promise.all([
      db
        .select()
        .from(audit)
        .where(where)
        .orderBy(desc(audit.occurredAt), desc(audit.id))
        .limit(filter.pageSize)
        .offset((filter.page - 1) * filter.pageSize),
      db.select({ total: count() }).from(audit).where(where),
    ]);
    const ids = [...new Set(rows.map((row) => row.actorId))];
    const [people, operators] = ids.length
      ? await Promise.all([
          db
            .select({ id: usersTable.id, name: usersTable.name })
            .from(usersTable)
            .where(and(eq(usersTable.tenantId, tenantId), inArray(usersTable.id, ids))),
          db
            .select({ id: operatorsTable.id, name: operatorsTable.name })
            .from(operatorsTable)
            .where(inArray(operatorsTable.id, ids)),
        ])
      : [[], []];
    const names = new Map<string, string>([
      ...people.map((row) => [row.id, row.name] as const),
      ...operators.map((row) => [row.id, `${row.name} (Parocare support)`] as const),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        occurredAt: row.occurredAt,
        actorId: row.actorId,
        actorName: names.get(row.actorId) ?? null,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        details: row.details,
      })),
      totalItems: Number(totals[0]?.total ?? 0),
    };
  }

  async entityTypes(tenantId: string) {
    const rows = await this.database
      .current()
      .selectDistinct({ entityType: audit.entityType })
      .from(audit)
      .where(eq(audit.tenantId, tenantId));
    return rows.map((row) => row.entityType);
  }
}
