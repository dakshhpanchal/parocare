import { and, count, eq, inArray, isNotNull, isNull, not, or, sql, type SQL } from 'drizzle-orm';

import { ERROR_CODE_PATTERN } from '../shared/logging/error-code.js';
import { schema, type AppDatabase } from './schema.js';

const { emailDeliveries, oneTimeTokens, outboxEvents, auditLog, users } = schema;

/** What replaces stored error text from before errors were reduced to codes. */
export const HISTORICAL_ERROR = 'HISTORICAL_ERROR_REMOVED';

const ACCOUNT_REFERENCES = {
  user_roles: schema.userRoles,
  user_permissions: schema.userPermissions,
  login_codes: schema.loginCodes,
  one_time_tokens: schema.oneTimeTokens,
  caregivers: schema.caregivers,
} as const;

export type UpgradeFindings = {
  /** Rows whose agency and account do not belong together. Migration 0018 refuses them. */
  mismatchedAccounts: Record<string, number>;
  /** Unsent invitations and resets that a later deactivation or reset should have cancelled. */
  staleDeliveries: number;
  /** Links already emailed that a later deactivation or reset should have ended. */
  staleLinks: number;
  /** Every invitation or reset link that still works, stale or not. */
  openLinks: number;
  /** Stored errors that may still quote personal details. */
  oldErrors: number;
};

/** True when the account was deactivated, or had its password reset, after `since`. */
function endedAfter(tenantId: SQL, userId: SQL, since: SQL, isReset: SQL): SQL {
  return sql`exists (
    select 1 from ${auditLog}
    where ${auditLog.tenantId} = ${tenantId} and ${auditLog.entityType} = 'account'
      and ${auditLog.entityId} = ${userId} and ${auditLog.occurredAt} >= ${since}
      and (${auditLog.action} = 'identity.account.deactivated'
        or (${auditLog.action} = 'identity.password.reset' and ${isReset})))`;
}

const staleDelivery = and(
  inArray(emailDeliveries.kind, ['identity.invitation', 'identity.passwordReset']),
  or(eq(emailDeliveries.status, 'pending'), eq(emailDeliveries.needsFollowUp, true)),
  endedAfter(
    sql`${emailDeliveries.tenantId}`,
    sql`${emailDeliveries.userId}`,
    sql`${emailDeliveries.createdAt}`,
    sql`${emailDeliveries.kind} = 'identity.passwordReset'`,
  ),
);

const openLink = (now: Date) =>
  and(isNull(oneTimeTokens.usedAt), sql`${oneTimeTokens.expiresAt} > ${now.toISOString()}`);

const staleLink = (now: Date) =>
  and(
    openLink(now),
    endedAfter(
      sql`${oneTimeTokens.tenantId}`,
      sql`${oneTimeTokens.userId}`,
      sql`${oneTimeTokens.createdAt}`,
      sql`${oneTimeTokens.purpose} = 'password_reset'`,
    ),
  );

const oldError = (column: typeof emailDeliveries.lastError | typeof outboxEvents.lastError) =>
  and(isNotNull(column), not(sql`${column} ~ ${ERROR_CODE_PATTERN.source}`));

/** Mail queued by a version that did not cancel it, which must not be sent unreviewed. */
export async function countStaleDeliveries(database: AppDatabase): Promise<number> {
  const [row] = await database.select({ n: count() }).from(emailDeliveries).where(staleDelivery);
  return Number(row?.n ?? 0);
}

/** Reads only, and returns counts only: no name, address or link leaves the database. */
export async function inspectUpgrade(database: AppDatabase, now: Date): Promise<UpgradeFindings> {
  const mismatchedAccounts: Record<string, number> = {};
  for (const [name, table] of Object.entries(ACCOUNT_REFERENCES)) {
    // The check runs before migrating, so an older database may not have this yet.
    const [column] = await database
      .select({ n: count() })
      .from(sql`information_schema.columns`)
      .where(
        sql`table_schema = current_schema() and table_name = ${name} and column_name = 'user_id'`,
      );
    if (!Number(column?.n)) continue;
    const [row] = await database
      .select({ n: count() })
      .from(table)
      .leftJoin(users, and(eq(users.tenantId, table.tenantId), eq(users.id, table.userId)))
      .where(and(isNotNull(table.userId), isNull(users.id)));
    mismatchedAccounts[name] = Number(row?.n ?? 0);
  }
  const links = async (where: SQL | undefined) => {
    const [row] = await database.select({ n: count() }).from(oneTimeTokens).where(where);
    return Number(row?.n ?? 0);
  };
  const errors = async (table: typeof emailDeliveries | typeof outboxEvents) => {
    const [row] = await database
      .select({ n: count() })
      .from(table)
      .where(oldError(table.lastError));
    return Number(row?.n ?? 0);
  };
  return {
    mismatchedAccounts,
    staleDeliveries: await countStaleDeliveries(database),
    staleLinks: await links(staleLink(now)),
    openLinks: await links(openLink(now)),
    oldErrors: (await errors(emailDeliveries)) + (await errors(outboxEvents)),
  };
}

/**
 * Cancels stale mail and ends stale links, all or nothing. `allLinks` also ends every other
 * unused link, for when the audit history cannot be trusted; those people need a new one.
 */
export function expireStaleMail(
  database: AppDatabase,
  now: Date,
  allLinks: boolean,
): Promise<{ deliveries: number; links: number }> {
  return database.transaction(async (tx) => {
    // The order a deactivation uses: deliveries, then links.
    const deliveries = await tx
      .update(emailDeliveries)
      .set({ status: 'cancelled', needsFollowUp: false, updatedAt: now })
      .where(staleDelivery)
      .returning({ id: emailDeliveries.id });
    const links = await tx
      .update(oneTimeTokens)
      .set({ usedAt: now })
      .where(allLinks ? openLink(now) : staleLink(now))
      .returning({ id: oneTimeTokens.id });
    return { deliveries: deliveries.length, links: links.length };
  });
}

/** Replaces stored error text written before errors were reduced to codes. */
export function removeOldErrors(database: AppDatabase): Promise<number> {
  return database.transaction(async (tx) => {
    const values = { lastError: HISTORICAL_ERROR };
    const deliveries = await tx
      .update(emailDeliveries)
      .set(values)
      .where(oldError(emailDeliveries.lastError))
      .returning({ id: emailDeliveries.id });
    const events = await tx
      .update(outboxEvents)
      .set(values)
      .where(oldError(outboxEvents.lastError))
      .returning({ id: outboxEvents.id });
    return deliveries.length + events.length;
  });
}

/** Old error text and links still in use are reported, but do not hold back an upgrade. */
export function needsReview(findings: UpgradeFindings): boolean {
  return (
    findings.staleDeliveries > 0 ||
    findings.staleLinks > 0 ||
    Object.values(findings.mismatchedAccounts).some((n) => n > 0)
  );
}
