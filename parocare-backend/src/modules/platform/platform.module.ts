import type { DatabaseContext } from '../../database/transaction.js';
import type { AuditLog } from '../../shared/audit/audit-log.js';
import type { Clock } from '../../shared/clock/clock.js';
import type { IdGenerator } from '../../shared/ids/id-generator.js';
import type { AgencyProvisioner } from './domain/agency-provisioner.js';
import { PlatformAgencyCreationService } from './application/agency-creation-service.js';
import { AgencyDirectoryService } from './application/agency-directory-service.js';
import { PlatformAgencyLifecycleService } from './application/agency-lifecycle-service.js';
import { DrizzleAgencyDirectoryRepository } from './infrastructure/drizzle-agency-directory-repository.js';
import { DrizzleSupportSessionRepository } from './infrastructure/drizzle-support-session-repository.js';
import {
  SupportSessionService,
  type SupportNotice,
} from './application/support-session-service.js';
import { DemoRequestService } from './application/demo-request-service.js';
import { DrizzleDemoRequestRepository } from './infrastructure/drizzle-demo-request-repository.js';

export function createPlatformModule(deps: {
  database: DatabaseContext;
  provisioning: AgencyProvisioner;
  audit: AuditLog;
  clock: Clock;
  ids: IdGenerator;
  demoRequestNotify?: ConstructorParameters<typeof DemoRequestService>[3];
  /** Tells an agency's owners when support opens their records. */
  supportNotice?: SupportNotice;
}) {
  const agencies = new DrizzleAgencyDirectoryRepository(deps.database);
  const supportSessions = new SupportSessionService(
    new DrizzleSupportSessionRepository(deps.database),
    deps.database,
    deps.audit,
    deps.clock,
    deps.ids,
    deps.supportNotice,
  );
  return {
    agencyDirectory: new AgencyDirectoryService(agencies),
    agencyCreation: new PlatformAgencyCreationService(deps.provisioning),
    agencyLifecycle: new PlatformAgencyLifecycleService(
      agencies,
      deps.database,
      deps.audit,
      deps.clock,
    ),
    supportSessions,
    demoRequests: new DemoRequestService(
      new DrizzleDemoRequestRepository(deps.database),
      deps.clock,
      deps.ids,
      deps.demoRequestNotify,
    ),
  };
}

export type PlatformModule = ReturnType<typeof createPlatformModule>;
