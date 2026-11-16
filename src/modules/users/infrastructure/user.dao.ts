import { and, asc, count, desc, eq, ilike, isNull, or, type SQL } from 'drizzle-orm';

import type { AppDatabase } from '../../../database/schema.js';
import { pageOffset } from '../../../shared/pagination/page.js';
import type { UserListQuery } from '../domain/user-repository.js';
import { usersTable, type UserInsert, type UserRow } from './user.table.js';

const sortColumns = {
  created_at: usersTable.createdAt,
  name: usersTable.name,
  email: usersTable.email,
} as const;

export type UserUpdate = {
  id: string;
  tenantId: string;
  expectedVersion: number;
  name: string;
  isActive: boolean;
  updatedAt: Date;
  updatedBy: string;
  deletedAt: Date | null;
  deletedBy: string | null;
  version: number;
};

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function activeWhere(tenantId: string, search?: string): SQL {
  const filters: SQL[] = [eq(usersTable.tenantId, tenantId), isNull(usersTable.deletedAt)];
  if (search && search.length > 0) {
    const pattern = `%${escapeLike(search)}%`;
    const matches = or(ilike(usersTable.name, pattern), ilike(usersTable.email, pattern));
    if (matches) {
      filters.push(matches);
    }
  }
  const where = and(...filters);
  if (!where) {
    throw new Error('User query is missing its tenant filter');
  }
  return where;
}

export class UserDao {
  constructor(private readonly db: AppDatabase) {}

  async insert(row: UserInsert): Promise<void> {
    await this.db.insert(usersTable).values(row);
  }

  async update(input: UserUpdate): Promise<boolean> {
    const rows = await this.db
      .update(usersTable)
      .set({
        name: input.name,
        isActive: input.isActive,
        updatedAt: input.updatedAt,
        updatedBy: input.updatedBy,
        deletedAt: input.deletedAt,
        deletedBy: input.deletedBy,
        version: input.version,
      })
      .where(
        and(
          eq(usersTable.id, input.id),
          eq(usersTable.tenantId, input.tenantId),
          eq(usersTable.version, input.expectedVersion),
          isNull(usersTable.deletedAt),
        ),
      )
      .returning({ id: usersTable.id });
    return rows.length === 1;
  }

  async findById(tenantId: string, id: string): Promise<UserRow | null> {
    const rows = await this.db
      .select()
      .from(usersTable)
      .where(
        and(eq(usersTable.tenantId, tenantId), eq(usersTable.id, id), isNull(usersTable.deletedAt)),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async findByEmail(tenantId: string, email: string): Promise<UserRow | null> {
    const rows = await this.db
      .select()
      .from(usersTable)
      .where(
        and(
          eq(usersTable.tenantId, tenantId),
          eq(usersTable.email, email),
          isNull(usersTable.deletedAt),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async list(
    tenantId: string,
    query: UserListQuery,
  ): Promise<{ rows: UserRow[]; totalItems: number }> {
    const where = activeWhere(tenantId, query.search);
    const column = sortColumns[query.sort];
    const primary = query.direction === 'asc' ? asc(column) : desc(column);
    const rows = await this.db
      .select()
      .from(usersTable)
      .where(where)
      .orderBy(primary, asc(usersTable.id))
      .limit(query.pageSize)
      .offset(pageOffset(query.page, query.pageSize));
    const totals = await this.db.select({ total: count() }).from(usersTable).where(where);
    return {
      rows,
      totalItems: Number(totals[0]?.total ?? 0),
    };
  }
}
