import { and, count, desc, eq, sql } from 'drizzle-orm';

import { demoRequestsTable as table } from '../../../database/platform.tables.js';
import type { DatabaseContext } from '../../../database/transaction.js';
import type {
  DemoRequest,
  DemoRequestRepository,
  DemoRequestStatus,
} from '../domain/demo-request.js';

function toDomain(row: typeof table.$inferSelect): DemoRequest {
  return { ...row, caregiverCount: row.caregiverCount as DemoRequest['caregiverCount'] };
}

export class DrizzleDemoRequestRepository implements DemoRequestRepository {
  constructor(private readonly database: DatabaseContext) {}

  async insert(request: DemoRequest): Promise<void> {
    await this.database.current().insert(table).values(request);
  }

  async list(query: { status?: DemoRequestStatus; page: number; limit: number }) {
    const where = query.status ? eq(table.status, query.status) : undefined;
    const [rows, totals] = await Promise.all([
      this.database
        .current()
        .select()
        .from(table)
        .where(where)
        .orderBy(desc(table.createdAt), desc(table.id))
        .limit(query.limit)
        .offset((query.page - 1) * query.limit),
      this.database.current().select({ total: count() }).from(table).where(where),
    ]);
    return { items: rows.map(toDomain), totalItems: Number(totals[0]?.total ?? 0) };
  }

  async setStatus(
    id: string,
    expectedVersion: number,
    change: { status: DemoRequestStatus; handledAt: Date; handledBy: string },
  ): Promise<DemoRequest | null> {
    const [row] = await this.database
      .current()
      .update(table)
      .set({ ...change, version: sql`${table.version} + 1` })
      .where(and(eq(table.id, id), eq(table.version, expectedVersion)))
      .returning();
    return row ? toDomain(row) : null;
  }

  async find(id: string): Promise<DemoRequest | null> {
    const [row] = await this.database.current().select().from(table).where(eq(table.id, id));
    return row ? toDomain(row) : null;
  }
}
