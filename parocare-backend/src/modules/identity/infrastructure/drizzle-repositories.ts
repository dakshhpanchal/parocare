import { and, desc, eq, gte, isNull, sql, sum } from 'drizzle-orm';

import type { DatabaseContext } from '../../../database/transaction.js';
import type {
  Agency,
  AgencyRepository,
  LoginAttemptRepository,
  LoginAttempts,
  LoginCode,
  LoginCodeRepository,
  LoginSubject,
  OneTimeToken,
  OneTimeTokenRepository,
  Operator,
  OperatorLoginCode,
  OperatorLoginCodeRepository,
  OperatorRepository,
  Session,
  SessionRepository,
} from '../domain/repositories.js';
import { agenciesTable as agencies } from '../../../database/agencies.table.js';
import {
  loginAttemptsTable as loginAttempts,
  loginCodesTable as loginCodes,
  oneTimeTokensTable as tokens,
  operatorLoginCodesTable as operatorCodes,
  operatorsTable as operators,
  sessionsTable as sessions,
  usersTable as users,
} from './tables.js';

export class DrizzleAgencyRepository implements AgencyRepository {
  constructor(private readonly database: DatabaseContext) {}

  async insert(agency: Agency, at: Date): Promise<void> {
    await this.database
      .current()
      .insert(agencies)
      .values({ ...agency, createdAt: at, updatedAt: at });
  }

  async findById(id: string): Promise<Agency | null> {
    const rows = await this.database
      .current()
      .select({ id: agencies.id, name: agencies.name, status: agencies.status })
      .from(agencies)
      .where(eq(agencies.id, id))
      .limit(1);
    return rows[0] ?? null;
  }

  async nameTaken(name: string): Promise<boolean> {
    const rows = await this.database
      .current()
      .select({ id: agencies.id })
      .from(agencies)
      .where(sql`lower(btrim(${agencies.name})) = lower(btrim(${name}))`)
      .limit(1);
    return rows.length > 0;
  }

  async lock(id: string): Promise<void> {
    await this.database
      .current()
      .select({ id: agencies.id })
      .from(agencies)
      .where(eq(agencies.id, id))
      // Serialize staff changes but allow the FK key-share locks taken by
      // sign-in and activation while they hold the account or token row.
      .for('no key update');
  }
}

export class DrizzleOneTimeTokenRepository implements OneTimeTokenRepository {
  constructor(private readonly database: DatabaseContext) {}

  async resetTarget(tokenHash: string): Promise<{ tenantId: string; userId: string } | null> {
    const [target] = await this.database
      .current()
      .select({ tenantId: tokens.tenantId, userId: tokens.userId })
      .from(tokens)
      .where(
        and(
          eq(tokens.tokenHash, tokenHash),
          eq(tokens.purpose, 'password_reset'),
          isNull(tokens.usedAt),
        ),
      );
    return target ?? null;
  }

  async cancelAll(userId: string, at: Date): Promise<void> {
    await this.database
      .current()
      .update(tokens)
      .set({ usedAt: at })
      .where(and(eq(tokens.userId, userId), isNull(tokens.usedAt)));
  }

  async issue(token: OneTimeToken & { tokenHash: string; createdAt: Date }): Promise<void> {
    await this.database
      .current()
      .delete(tokens)
      .where(
        and(
          eq(tokens.userId, token.userId),
          eq(tokens.purpose, token.purpose),
          isNull(tokens.usedAt),
        ),
      );
    await this.database.current().insert(tokens).values(token);
  }

  async discard(id: string): Promise<void> {
    await this.database
      .current()
      .delete(tokens)
      .where(and(eq(tokens.id, id), isNull(tokens.usedAt)));
  }

  async findForUpdate(tokenHash: string): Promise<OneTimeToken | null> {
    const rows = await this.database
      .current()
      .select()
      .from(tokens)
      .where(eq(tokens.tokenHash, tokenHash))
      .for('update');
    return rows[0] ?? null;
  }

  async markUsed(id: string, at: Date): Promise<void> {
    await this.database.current().update(tokens).set({ usedAt: at }).where(eq(tokens.id, id));
  }
}

export class DrizzleSessionRepository implements SessionRepository {
  constructor(private readonly database: DatabaseContext) {}

  async insert(session: Session & { tokenHash: string; createdAt: Date }): Promise<void> {
    await this.database.current().insert(sessions).values(session);
  }

  async isUnrevoked(id: string, subjectId: string): Promise<boolean> {
    const rows = await this.database
      .current()
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, id),
          eq(sessions.subjectId, subjectId),
          eq(sessions.audience, 'agency'),
          isNull(sessions.revokedAt),
        ),
      );
    return rows.length === 1;
  }

  async findForUpdate(tokenHash: string): Promise<Session | null> {
    // Serialize rotation with password changes and deactivation. Lock the user
    // before its session, so a concurrent revocation also sees any new child.
    await this.database
      .current()
      .select({ id: users.id })
      .from(users)
      .innerJoin(sessions, eq(sessions.subjectId, users.id))
      .where(and(eq(sessions.tokenHash, tokenHash), eq(sessions.audience, 'agency')))
      .for('share', { of: users });
    const rows = await this.database
      .current()
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, tokenHash))
      .for('update');
    return rows[0] ?? null;
  }

  async markRotated(id: string, at: Date): Promise<void> {
    await this.database
      .current()
      .update(sessions)
      .set({ rotatedAt: at })
      .where(eq(sessions.id, id));
  }

  async revokeFamily(familyId: string, at: Date): Promise<void> {
    await this.database
      .current()
      .update(sessions)
      .set({ revokedAt: at })
      .where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)));
  }

  async revokeAll(subjectId: string, at: Date): Promise<void> {
    await this.database
      .current()
      .update(sessions)
      .set({ revokedAt: at })
      .where(and(eq(sessions.subjectId, subjectId), isNull(sessions.revokedAt)));
  }
}

export class DrizzleOperatorRepository implements OperatorRepository {
  constructor(private readonly database: DatabaseContext) {}

  async insert(operator: Operator, at: Date): Promise<void> {
    await this.database
      .current()
      .insert(operators)
      .values({ ...operator, createdAt: at, updatedAt: at });
  }

  async findForAuthentication(by: { id: string } | { email: string }): Promise<Operator | null> {
    const rows = await this.database
      .current()
      .select()
      .from(operators)
      .where('id' in by ? eq(operators.id, by.id) : eq(operators.email, by.email))
      .limit(1);
    return rows[0] ?? null;
  }
}

export class DrizzleLoginCodeRepository implements LoginCodeRepository {
  constructor(private readonly database: DatabaseContext) {}

  private readonly columns = {
    id: loginCodes.id,
    tenantId: loginCodes.tenantId,
    userId: loginCodes.userId,
    codeHash: loginCodes.codeHash,
    attempts: loginCodes.attempts,
    expiresAt: loginCodes.expiresAt,
    usedAt: loginCodes.usedAt,
  };

  async issue(code: LoginCode & { challengeHash: string; createdAt: Date }): Promise<void> {
    await this.cancelAll(code.userId, code.createdAt);
    await this.database.current().insert(loginCodes).values(code);
  }

  async findForUpdate(challengeHash: string): Promise<LoginCode | null> {
    const rows = await this.database
      .current()
      .select(this.columns)
      .from(loginCodes)
      .where(eq(loginCodes.challengeHash, challengeHash))
      .for('update');
    return rows[0] ?? null;
  }

  async latestFor(userId: string): Promise<LoginCode | null> {
    const rows = await this.database
      .current()
      .select(this.columns)
      .from(loginCodes)
      .where(and(eq(loginCodes.userId, userId), isNull(loginCodes.usedAt)))
      .orderBy(desc(loginCodes.createdAt))
      .limit(1)
      .for('update');
    return rows[0] ?? null;
  }

  async ownerOf(challengeHash: string): Promise<string | null> {
    const rows = await this.database
      .current()
      .select({ ownerId: loginCodes.userId })
      .from(loginCodes)
      .where(eq(loginCodes.challengeHash, challengeHash));
    return rows[0]?.ownerId ?? null;
  }

  async setCode(id: string, codeHash: string): Promise<void> {
    await this.database.current().update(loginCodes).set({ codeHash }).where(eq(loginCodes.id, id));
  }

  async countAttempt(id: string): Promise<void> {
    await this.database
      .current()
      .update(loginCodes)
      .set({ attempts: sql`${loginCodes.attempts} + 1` })
      .where(eq(loginCodes.id, id));
  }

  async markUsed(id: string, at: Date): Promise<void> {
    await this.database
      .current()
      .update(loginCodes)
      .set({ usedAt: at })
      .where(eq(loginCodes.id, id));
  }

  async cancelAll(userId: string, at: Date): Promise<void> {
    await this.database
      .current()
      .update(loginCodes)
      .set({ usedAt: at })
      .where(and(eq(loginCodes.userId, userId), isNull(loginCodes.usedAt)));
  }

  async wrongSince(userId: string, since: Date): Promise<number> {
    const rows = await this.database
      .current()
      .select({ total: sum(loginCodes.attempts) })
      .from(loginCodes)
      .where(and(eq(loginCodes.userId, userId), gte(loginCodes.createdAt, since)));
    return Number(rows[0]?.total ?? 0);
  }
}

export class DrizzleOperatorLoginCodeRepository implements OperatorLoginCodeRepository {
  constructor(private readonly database: DatabaseContext) {}

  async issue(code: OperatorLoginCode & { challengeHash: string; createdAt: Date }): Promise<void> {
    await this.cancelAll(code.operatorId, code.createdAt);
    await this.database.current().insert(operatorCodes).values(code);
  }

  async findForUpdate(challengeHash: string): Promise<OperatorLoginCode | null> {
    const rows = await this.database
      .current()
      .select()
      .from(operatorCodes)
      .where(eq(operatorCodes.challengeHash, challengeHash))
      .for('update');
    return rows[0] ?? null;
  }

  async ownerOf(challengeHash: string): Promise<string | null> {
    const rows = await this.database
      .current()
      .select({ ownerId: operatorCodes.operatorId })
      .from(operatorCodes)
      .where(eq(operatorCodes.challengeHash, challengeHash));
    return rows[0]?.ownerId ?? null;
  }

  async setCode(id: string, codeHash: string): Promise<void> {
    await this.database
      .current()
      .update(operatorCodes)
      .set({ codeHash })
      .where(eq(operatorCodes.id, id));
  }

  async countAttempt(id: string): Promise<void> {
    await this.database
      .current()
      .update(operatorCodes)
      .set({ attempts: sql`${operatorCodes.attempts} + 1` })
      .where(eq(operatorCodes.id, id));
  }

  async markUsed(id: string, at: Date): Promise<void> {
    await this.database
      .current()
      .update(operatorCodes)
      .set({ usedAt: at })
      .where(eq(operatorCodes.id, id));
  }

  async cancelAll(operatorId: string, at: Date): Promise<void> {
    await this.database
      .current()
      .update(operatorCodes)
      .set({ usedAt: at })
      .where(and(eq(operatorCodes.operatorId, operatorId), isNull(operatorCodes.usedAt)));
  }

  async wrongSince(operatorId: string, since: Date): Promise<number> {
    const rows = await this.database
      .current()
      .select({ total: sum(operatorCodes.attempts) })
      .from(operatorCodes)
      .where(and(eq(operatorCodes.operatorId, operatorId), gte(operatorCodes.createdAt, since)));
    return Number(rows[0]?.total ?? 0);
  }
}

export class DrizzleLoginAttemptRepository implements LoginAttemptRepository {
  constructor(private readonly database: DatabaseContext) {}

  async findForUpdate(subject: LoginSubject): Promise<LoginAttempts> {
    // Two first tries at once must meet on the same row.
    await this.database.current().insert(loginAttempts).values(subject).onConflictDoNothing();
    const rows = await this.database
      .current()
      .select({ failures: loginAttempts.failures, lockedUntil: loginAttempts.lockedUntil })
      .from(loginAttempts)
      .where(this.matches(subject))
      .for('update');
    return rows[0] ?? { failures: 0, lockedUntil: null };
  }

  async save(subject: LoginSubject, attempts: LoginAttempts): Promise<void> {
    await this.database
      .current()
      .insert(loginAttempts)
      .values({ ...subject, ...attempts })
      .onConflictDoUpdate({
        target: [loginAttempts.audience, loginAttempts.subjectId],
        set: attempts,
      });
  }

  async remove(subject: LoginSubject): Promise<void> {
    await this.database.current().delete(loginAttempts).where(this.matches(subject));
  }

  private matches({ audience, subjectId }: LoginSubject) {
    return and(eq(loginAttempts.audience, audience), eq(loginAttempts.subjectId, subjectId));
  }
}
