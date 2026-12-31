import { errorCode } from '../../../shared/logging/error-code.js';
import type { Logger } from '../../../shared/logging/logger.js';
import type { Mailer } from '../../../shared/mail/mailer.js';
import type { Operator } from '../domain/repositories.js';

/**
 * Email to operators, sent straight away because tracked email belongs to an agency and
 * operators have none. Send after the work is stored. A failure is logged and nothing waits.
 */
export class OperatorMail {
  constructor(
    private readonly mailer: Mailer,
    private readonly logger: Logger,
  ) {}

  send(
    operator: Operator,
    mail: { subject: string; text: string },
    about: string,
    requestId: string,
  ): void {
    this.mailer.send({ ...mail, to: operator.email }).catch((error: unknown) =>
      this.logger.error(`operator ${about} email failed`, {
        requestId,
        operatorId: operator.id,
        error: errorCode(error),
      }),
    );
  }
}
