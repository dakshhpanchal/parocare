import { asc, count, desc, eq, ilike, or, type SQL } from 'drizzle-orm';

import { activeInTenant } from '../../../database/columns.js';
import type { DatabaseContext } from '../../../database/transaction.js';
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

function searchFilter(search: string | undefined): SQL | undefined {
  if (!search) {
    return undefined;
  }
  const pattern = `%${escapeLike(search)}%`;
  return or(ilike(usersTable.name, pattern), ilike(usersTable.email, pattern));
}

export class UserDao {
  constructor(private readonly database: DatabaseContext) {}

  async insert(row: UserInsert): Promise<void> {
    await this.database.current().insert(usersTable).values(row);
  }

  async update(input: UserUpdate): Promise<boolean> {
    const rows = await this.database
      .current()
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
        activeInTenant(
          usersTable,
          input.tenantId,
          eq(usersTable.id, input.id),
          eq(usersTable.version, input.expectedVersion),
        ),
      )
      .returning({ id: usersTable.id });
    return rows.length === 1;
  }

  async findById(tenantId: string, id: string): Promise<UserRow | null> {
    const rows = await this.database
      .current()
      .select()
      .from(usersTable)
      .where(activeInTenant(usersTable, tenantId, eq(usersTable.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  async findByEmail(tenantId: string, email: string): Promise<UserRow | null> {
    const rows = await this.database
      .current()
      .select()
      .from(usersTable)
      .where(activeInTenant(usersTable, tenantId, eq(usersTable.email, email)))
      .limit(1);
    return rows[0] ?? null;
  }

  async list(
    tenantId: string,
    query: UserListQuery,
  ): Promise<{ rows: UserRow[]; totalItems: number }> {
    const where = activeInTenant(usersTable, tenantId, searchFilter(query.search));
    const column = sortColumns[query.sort];
    const primary = query.direction === 'asc' ? asc(column) : desc(column);
    const rows = await this.database
      .current()
      .select()
      .from(usersTable)
      .where(where)
      .orderBy(primary, asc(usersTable.id))
      .limit(query.pageSize)
      .offset(pageOffset(query.page, query.pageSize));
    const totals = await this.database
      .current()
      .select({ total: count() })
      .from(usersTable)
      .where(where);
    return {
      rows,
      totalItems: Number(totals[0]?.total ?? 0),
    };
  }
}
