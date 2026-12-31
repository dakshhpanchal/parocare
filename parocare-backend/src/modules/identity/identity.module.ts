import type { DatabaseContext } from '../../database/transaction.js';
import type { AuditLog } from '../../shared/audit/audit-log.js';
import type { AccessTokens } from '../../shared/auth/jwt-token.js';
import type { PasswordHasher } from '../../shared/auth/password-hasher.js';
import { RandomSecretTokens } from '../../shared/auth/secret-token.js';
import type { Clock } from '../../shared/clock/clock.js';
import type { IdGenerator } from '../../shared/ids/id-generator.js';
import type { Logger } from '../../shared/logging/logger.js';
import type { Mailer } from '../../shared/mail/mailer.js';
import type { EmailDispatch, Notifier } from '../../shared/notifications/ports.js';
import type { Outbox } from '../../shared/outbox/outbox.js';
import type { OutboxHandler, OutboxHandlers } from '../../shared/outbox/outbox-worker.js';
import { AccountService } from './application/account-service.js';
import { AuthService } from './application/auth-service.js';
import { LoginCodes } from './application/login-codes.js';
import { LOGIN_UNLOCKED, LoginLock, type LoginLockPolicy } from './application/login-lock.js';
import { OneTimeLinks } from './application/one-time-links.js';
import { OperatorLoginCodes } from './application/operator-login-codes.js';
import { OperatorMail } from './application/operator-mail.js';
import { PlatformAuthService } from './application/platform-auth-service.js';
import { ProvisioningService } from './application/provisioning-service.js';
import { SessionIssuer } from './application/session-issuer.js';
import { AccountDirectory } from './application/staff-directory.js';
import { DrizzleAccountRepository } from './infrastructure/drizzle-account-repository.js';
import {
  DrizzleAgencyRepository,
  DrizzleLoginAttemptRepository,
  DrizzleLoginCodeRepository,
  DrizzleOneTimeTokenRepository,
  DrizzleOperatorLoginCodeRepository,
  DrizzleOperatorRepository,
  DrizzleSessionRepository,
} from './infrastructure/drizzle-repositories.js';

export function createIdentityModule(deps: {
  database: DatabaseContext;
  passwords: PasswordHasher;
  accessTokens: AccessTokens;
  mail: EmailDispatch;
  /** For operators, who have no agency to track email under. */
  mailer: Mailer;
  notifier: Notifier;
  outbox: Outbox;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  audit: AuditLog;
  webAppUrl: string;
  /** Demo only: show sign-in codes on screen instead of emailing them. */
  showLoginCode?: boolean;
  /** When to lock an account or operator after wrong passwords. */
  loginLock: LoginLockPolicy;
}) {
  const { database, clock, ids, passwords, accessTokens, audit, logger } = deps;
  const accounts = new DrizzleAccountRepository(database);
  const agencies = new DrizzleAgencyRepository(database);
  const sessions = new DrizzleSessionRepository(database);
  const tokens = new DrizzleOneTimeTokenRepository(database);
  const operators = new DrizzleOperatorRepository(database);
  const secrets = new RandomSecretTokens();
  const issuer = new SessionIssuer(sessions, accessTokens, secrets, clock, ids, database);
  const links = new OneTimeLinks(accounts, agencies, tokens, secrets, clock, ids, deps.webAppUrl);
  const loginCodes = new LoginCodes(
    new DrizzleLoginCodeRepository(database),
    accounts,
    secrets,
    clock,
    ids,
    deps.mail,
    deps.showLoginCode ?? false,
  );
  const loginLock = new LoginLock(
    new DrizzleLoginAttemptRepository(database),
    audit,
    deps.outbox,
    clock,
    deps.loginLock,
  );
  const operatorMail = new OperatorMail(deps.mailer, logger);
  const operatorLoginCodes = new OperatorLoginCodes(
    new DrizzleOperatorLoginCodeRepository(database),
    secrets,
    clock,
    ids,
    database,
    operatorMail,
    deps.showLoginCode ?? false,
  );
  const outboxHandlers: OutboxHandlers = new Map<string, readonly OutboxHandler[]>([
    [LOGIN_UNLOCKED, [(event) => loginLock.release(event)]],
  ]);
  return {
    auth: new AuthService(
      accounts,
      agencies,
      tokens,
      sessions,
      issuer,
      accessTokens,
      passwords,
      secrets,
      clock,
      database,
      audit,
      deps.mail,
      deps.notifier,
      logger,
      loginCodes,
      loginLock,
    ),
    platformAuth: new PlatformAuthService(
      operators,
      issuer,
      accessTokens,
      passwords,
      logger,
      loginLock,
      operatorLoginCodes,
      operatorMail,
      database,
    ),
    accounts: new AccountService(
      accounts,
      agencies,
      sessions,
      tokens,
      loginCodes,
      clock,
      ids,
      database,
      audit,
      deps.mail,
      deps.notifier,
      deps.outbox,
    ),
    provisioning: new ProvisioningService(
      accounts,
      agencies,
      operators,
      links,
      passwords,
      clock,
      ids,
      database,
      audit,
      deps.mail,
    ),
    directory: new AccountDirectory(accounts),
    outboxHandlers,
    emailComposers: [...links.composers(), ...loginCodes.composers()],
  };
}

export type IdentityModule = ReturnType<typeof createIdentityModule>;
