import type { DatabaseContext } from '../../database/transaction.js';
import type { AuditLog } from '../../shared/audit/audit-log.js';
import type { Clock } from '../../shared/clock/clock.js';
import { SettingsService } from './application/settings-service.js';
import { DrizzleSettingsRepository } from './infrastructure/drizzle-settings-repository.js';

export function createAgencyModule(deps: {
  database: DatabaseContext;
  clock: Clock;
  audit: AuditLog;
}) {
  const repository = new DrizzleSettingsRepository(deps.database);
  return {
    settings: new SettingsService(repository, deps.clock, deps.database, deps.audit),
    /** Replies to Parocare mail go to the agency's operations address. */
    replyTo: async (tenantId: string): Promise<string | null> =>
      (await repository.find(tenantId))?.opsEmail ?? null,
  };
}

export type AgencyModule = ReturnType<typeof createAgencyModule>;
