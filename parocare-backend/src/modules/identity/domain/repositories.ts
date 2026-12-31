import type { Account, AccountStatus } from './account.js';

export type Agency = {
  id: string;
  name: string;
  status: 'active' | 'suspended';
  /** Only when it is created; the agency module owns them afterwards. */
  timezone?: string;
  province?: string;
};

export const ACCOUNT_SORT_FIELDS = ['created_at', 'name', 'email'] as const;
export type AccountSortField = (typeof ACCOUNT_SORT_FIELDS)[number];

export type AccountListQuery = {
  page: number;
  pageSize: number;
  sort: AccountSortField;
  direction: 'asc' | 'desc';
  search?: string;
  status?: AccountStatus;
};

export interface AccountRepository {
  insert(account: Account): Promise<void>;
  /** False when the stored version is not `expectedVersion`. */
  update(account: Account, expectedVersion: number): Promise<boolean>;
  findById(tenantId: string, id: string): Promise<Account | null>;
  /** Keeps an account as it is until the unit of work ends. Others may hold it too. */
  hold(tenantId: string, id: string): Promise<void>;
  /** Across all agencies. Only for authentication, where the tenant is not yet known. */
  findForAuthentication(by: { id: string } | { email: string }): Promise<Account | null>;
  /** The stored password hash. It cannot change until the unit of work ends. */
  holdPassword(id: string): Promise<string | null>;
  list(
    tenantId: string,
    query: AccountListQuery,
  ): Promise<{ items: Account[]; totalItems: number }>;
  countActiveOwners(tenantId: string): Promise<number>;
  findMany(tenantId: string, ids: readonly string[]): Promise<Account[]>;
  listActive(tenantId: string): Promise<Account[]>;
}

export interface AgencyRepository {
  insert(agency: Agency, at: Date): Promise<void>;
  findById(id: string): Promise<Agency | null>;
  /** Whether another agency already has this name, ignoring case and spaces. */
  nameTaken(name: string): Promise<boolean>;
  /** Serializes changes to one agency's staff until the unit of work ends. */
  lock(id: string): Promise<void>;
}

export type TokenPurpose = 'invite' | 'password_reset';

export type OneTimeToken = {
  id: string;
  tenantId: string;
  userId: string;
  purpose: TokenPurpose;
  expiresAt: Date;
  usedAt: Date | null;
};

export interface OneTimeTokenRepository {
  /** Identifies the queue to invalidate before locking and consuming the token. */
  resetTarget(tokenHash: string): Promise<{ tenantId: string; userId: string } | null>;
  cancelAll(userId: string, at: Date): Promise<void>;
  /** Replaces any unused token the user holds for the same purpose. */
  issue(token: OneTimeToken & { tokenHash: string; createdAt: Date }): Promise<void>;
  /** Removes a token that was never used. */
  discard(id: string): Promise<void>;
  /** Locks the row until the unit of work ends, so a token is used once. */
  findForUpdate(tokenHash: string): Promise<OneTimeToken | null>;
  markUsed(id: string, at: Date): Promise<void>;
}

/** A sign-in waiting for its code, whoever is signing in. */
export type PendingCode = {
  id: string;
  codeHash: string | null;
  attempts: number;
  /** Fixed when the password was accepted. Nothing extends it. */
  expiresAt: Date;
  /** When it stopped working: used, replaced, cancelled or expired. */
  usedAt: Date | null;
};

export type LoginCode = PendingCode & { tenantId: string; userId: string };
export type OperatorLoginCode = PendingCode & { operatorId: string };

export interface PendingCodeRepository<T extends PendingCode> {
  /** Ends any other sign-in of the person that still waits for a code. */
  issue(code: T & { challengeHash: string; createdAt: Date }): Promise<void>;
  /** Locks the row until the unit of work ends. */
  findForUpdate(challengeHash: string): Promise<T | null>;
  /** Who is signing in, without locking anything. */
  ownerOf(challengeHash: string): Promise<string | null>;
  /** Replaces the code. Wrong tries so far and the deadline stay. */
  setCode(id: string, codeHash: string): Promise<void>;
  countAttempt(id: string): Promise<void>;
  markUsed(id: string, at: Date): Promise<void>;
  /** Ends every sign-in of the person that still waits for a code. */
  cancelAll(ownerId: string, at: Date): Promise<void>;
  /** Wrong codes entered in sign-ins begun since then. */
  wrongSince(ownerId: string, since: Date): Promise<number>;
}

export interface LoginCodeRepository extends PendingCodeRepository<LoginCode> {
  /** The newest unused code of a user, locked; for writing the email. */
  latestFor(userId: string): Promise<LoginCode | null>;
}

export type OperatorLoginCodeRepository = PendingCodeRepository<OperatorLoginCode>;

export type LoginAttempts = {
  /** Wrong passwords in a row. */
  failures: number;
  lockedUntil: Date | null;
};

/** Whose password is being tried. The subject is an agency account or an operator. */
export type LoginSubject = Pick<Session, 'subjectId' | 'audience'>;

export interface LoginAttemptRepository {
  /** Locks the subject's row until the unit of work ends, adding it when missing. */
  findForUpdate(subject: LoginSubject): Promise<LoginAttempts>;
  save(subject: LoginSubject, attempts: LoginAttempts): Promise<void>;
  remove(subject: LoginSubject): Promise<void>;
}

export type Session = {
  id: string;
  subjectId: string;
  audience: 'agency' | 'platform';
  /** Shared by every token descended from one sign-in. */
  familyId: string;
  expiresAt: Date;
  rotatedAt: Date | null;
  revokedAt: Date | null;
};

export interface SessionRepository {
  isUnrevoked(id: string, subjectId: string): Promise<boolean>;
  insert(session: Session & { tokenHash: string; createdAt: Date }): Promise<void>;
  findForUpdate(tokenHash: string): Promise<Session | null>;
  markRotated(id: string, at: Date): Promise<void>;
  revokeFamily(familyId: string, at: Date): Promise<void>;
  revokeAll(subjectId: string, at: Date): Promise<void>;
}

export type Operator = {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  isActive: boolean;
};

export interface OperatorRepository {
  insert(operator: Operator, at: Date): Promise<void>;
  findForAuthentication(by: { id: string } | { email: string }): Promise<Operator | null>;
}
