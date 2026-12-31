import type { WallTime } from './zoned.js';

/** One reading for comparing scheduled wall times across clock changes. */
export type AgencyTime = WallTime & { instant: Date; timezone: string };

/** Time as the agency sees it. */
export interface AgencyClock {
  /** Take the booking side of the timezone lock before reading settings, until commit. */
  holdTimezone(tenantId: string): Promise<void>;
  snapshot(tenantId: string): Promise<AgencyTime>;
  now(tenantId: string): Promise<WallTime>;
  toInstant(tenantId: string, wall: WallTime): Promise<Date>;
  /** Text like "2026-12-15 13:05" for an instant. */
  text(tenantId: string, instant: Date): Promise<string>;
}
