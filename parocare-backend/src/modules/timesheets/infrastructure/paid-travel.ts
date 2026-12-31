import { sql, type SQL } from 'drizzle-orm';

import type { DatabaseContext } from '../../../database/transaction.js';
import type { PaidTravel, PaidTravelLookup } from '../domain/paid-travel.js';

/** Reads the functions of migration 0020, so the app and the upgrade compare the same way. */
export class DrizzlePaidTravel implements PaidTravelLookup {
  constructor(private readonly database: DatabaseContext) {}

  async drives(periodId: string): Promise<Array<{ visitId: string; minutes: number | null }>> {
    return this.rows(sql`select visit_id as "visitId", minutes from timesheet_drives(${periodId})`);
  }

  async compare(periodId: string): Promise<PaidTravel[]> {
    return this.rows(sql`select caregiver_id as "caregiverId", engagement,
      paid_minutes as "paidMinutes", calculated_minutes as "calculatedMinutes"
      from timesheet_travel_comparison(${periodId})`);
  }

  private async rows<T>(query: SQL): Promise<T[]> {
    // PGlite wraps the rows; postgres.js returns them.
    const result: unknown = await this.database.current().execute(query);
    return Array.isArray(result) ? (result as T[]) : (result as { rows: T[] }).rows;
  }
}
