import { and, eq, sql } from 'drizzle-orm';

import { agenciesTable as agencies } from '../../../database/agencies.table.js';
import { BusyError, ValidationError, ConflictError } from '../../../shared/errors/domain-error.js';
import type { DatabaseContext } from '../../../database/transaction.js';
import type { Settings, SettingsRepository, SettingsValues } from '../domain/settings.js';

export class DrizzleSettingsRepository implements SettingsRepository {
  constructor(private readonly database: DatabaseContext) {}

  async holdTimezone(tenantId: string): Promise<void> {
    // Same key as the interval triggers. Don't wait behind an agency change
    // while holding a visit. Read the timezone in a fresh statement afterwards.
    const [row] = await this.database
      .current()
      .select({
        held: sql<boolean>`pg_try_advisory_xact_lock_shared(23, hashtext(${agencies.id}::text))`,
      })
      .from(agencies)
      .where(eq(agencies.id, tenantId));
    if (!row?.held) throw new BusyError();
  }

  async find(tenantId: string): Promise<Settings | null> {
    const rows = await this.database
      .current()
      .select({
        name: agencies.name,
        timezone: agencies.timezone,
        opsEmail: agencies.opsEmail,
        offerDeadlineMinutes: agencies.offerDeadlineMinutes,
        visitToleranceMinutes: agencies.visitToleranceMinutes,
        timesheetPeriod: agencies.timesheetPeriod,
        timesheetAnchor: agencies.timesheetAnchor,
        normalTravelMinutes: agencies.normalTravelMinutes,
        locationCheck: agencies.locationCheck,
        locationRadiusMeters: agencies.locationRadiusMeters,
        version: agencies.version,
      })
      .from(agencies)
      .where(eq(agencies.id, tenantId))
      .limit(1);
    return rows[0] ?? null;
  }

  async update(
    tenantId: string,
    values: SettingsValues,
    expectedVersion: number,
    actorId: string,
    at: Date,
  ): Promise<boolean> {
    try {
      const rows = await this.database
        .current()
        .update(agencies)
        .set({ ...values, updatedAt: at, updatedBy: actorId, version: expectedVersion + 1 })
        .where(and(eq(agencies.id, tenantId), eq(agencies.version, expectedVersion)))
        .returning({ id: agencies.id });
      return rows.length === 1;
    } catch (error) {
      // Only this trigger's explicitly formatted schedule detail is safe to display.
      const cause = error instanceof Error && error.cause ? error.cause : error;
      if (cause && typeof cause === 'object' && 'code' in cause) {
        if (cause.code === 'PC001')
          throw new ValidationError('Choose a timezone supported by the scheduling database.');
        if (cause.code === 'PC003' && 'detail' in cause && typeof cause.detail === 'string') {
          throw new ConflictError(
            'TIMEZONE_CONFLICT',
            'Timezone unchanged. The past visit on ' +
              cause.detail +
              ' conflicts with the proposed timezone. In Verification, only if the visit did not take place, record Not worked with a reason, then retry. If it was worked, keep the current timezone.',
          );
        }
        if (cause.code === 'PC002' && 'detail' in cause && typeof cause.detail === 'string') {
          throw new ConflictError(
            'TIMEZONE_CONFLICT',
            'Timezone unchanged. Visit on ' +
              cause.detail +
              '. Review the schedule before changing the timezone.',
          );
        }
      }
      throw error;
    }
  }
}
