import type { DatabaseContext } from '../../database/transaction.js';
import type { AuditLog } from '../../shared/audit/audit-log.js';
import type { Outbox } from '../../shared/outbox/outbox.js';
import type { PasswordHasher } from '../../shared/auth/password-hasher.js';
import type { Clock } from '../../shared/clock/clock.js';
import type { IdGenerator } from '../../shared/ids/id-generator.js';
import type { Logger } from '../../shared/logging/logger.js';
import { UserService } from './application/user-service.js';
import { DrizzleUserRepository } from './infrastructure/drizzle-user-repository.js';
import { UserDao } from './infrastructure/user.dao.js';
import { UserController } from './presentation/user.controller.js';

export function createUserModule(deps: {
  database: DatabaseContext;
  audit: AuditLog;
  outbox: Outbox;
  passwords: PasswordHasher;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
}): UserController {
  const repository = new DrizzleUserRepository(new UserDao(deps.database));
  const service = new UserService(
    repository,
    deps.passwords,
    deps.clock,
    deps.ids,
    deps.logger,
    deps.database,
    deps.audit,
    deps.outbox,
  );
  return new UserController(service);
}
