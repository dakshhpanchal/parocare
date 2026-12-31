import type { SecretTokens } from '../../../shared/auth/secret-token.js';
import type { Clock } from '../../../shared/clock/clock.js';
import type { IdGenerator } from '../../../shared/ids/id-generator.js';
import type { UnitOfWork } from '../../../shared/persistence/unit-of-work.js';
import type {
  Operator,
  OperatorLoginCode,
  OperatorLoginCodeRepository,
} from '../domain/repositories.js';
import { CodeChecker, hashCode, maskEmail, newCode, type CodeStep } from './code-check.js';
import type { OperatorMail } from './operator-mail.js';

/** A stored code that still has to reach the operator. */
export type UnsentCode = { operator: Operator; challenge: string; code: string; expiresAt: Date };

/** Second step of every operator sign-in, with the same rules as for Owners and Admins. */
export class OperatorLoginCodes {
  private readonly checker: CodeChecker<OperatorLoginCode>;

  constructor(
    private readonly codes: OperatorLoginCodeRepository,
    private readonly secrets: SecretTokens,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly unitOfWork: UnitOfWork,
    private readonly mail: OperatorMail,
    private readonly showCode: boolean,
  ) {
    this.checker = new CodeChecker(codes, secrets, clock);
  }

  /** Null after too many wrong codes. Call inside a unit of work, then `deliver` after it. */
  async start(operator: Operator): Promise<UnsentCode | null> {
    if (await this.checker.exhausted(operator.id)) {
      return null;
    }
    const { token, hash } = this.secrets.create();
    const id = this.ids.uuid();
    const code = newCode();
    const expiresAt = this.checker.expiry();
    await this.codes.issue({
      id,
      operatorId: operator.id,
      challengeHash: hash,
      codeHash: hashCode(id, code),
      attempts: 0,
      createdAt: this.clock.now(),
      expiresAt,
      usedAt: null,
    });
    return { operator, challenge: token, code, expiresAt };
  }

  /** A new code for the same sign-in. `active` rechecks that the operator may still sign in. */
  async resend(
    challenge: string,
    active: (operatorId: string) => Promise<Operator | null>,
    requestId: string,
  ): Promise<CodeStep | null> {
    const unsent = await this.unitOfWork.run(async () => {
      const found = await this.checker.live(challenge);
      const operator = found ? await active(found.operatorId) : null;
      if (!found || !operator) {
        return null;
      }
      const code = newCode();
      await this.codes.setCode(found.id, hashCode(found.id, code));
      return { operator, challenge, code, expiresAt: found.expiresAt };
    });
    return unsent ? this.deliver(unsent, requestId) : null;
  }

  /** Call inside a unit of work; a wrong code still counts when the work commits. */
  check(challenge: string, code: string) {
    return this.checker.check(challenge, code);
  }

  ownerOf(challenge: string): Promise<string | null> {
    return this.checker.ownerOf(challenge);
  }

  /** Ends every sign-in of the operator that still waits for a code. */
  cancelAll(operatorId: string): Promise<void> {
    return this.checker.cancelAll(operatorId);
  }

  /** After a failed email the operator can ask for a new code. */
  deliver({ operator, challenge, code, expiresAt }: UnsentCode, requestId: string): CodeStep {
    if (!this.showCode) {
      const mail = this.checker.email(operator.email, code, expiresAt);
      this.mail.send(operator, mail, 'sign-in code', requestId);
    }
    return {
      codeRequired: true,
      challenge,
      sentTo: maskEmail(operator.email),
      demoCode: this.showCode ? code : null,
    };
  }
}
