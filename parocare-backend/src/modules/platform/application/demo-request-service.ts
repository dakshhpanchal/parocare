import { authorizePlatform } from '../../../shared/application/platform-authorization.js';
import { PlatformPermission } from '../../../shared/auth/permissions.js';
import type { Clock } from '../../../shared/clock/clock.js';
import { ConcurrentModificationError, NotFoundError } from '../../../shared/errors/domain-error.js';
import type { OperatorPrincipal } from '../../../shared/http/actor.js';
import type { IdGenerator } from '../../../shared/ids/id-generator.js';
import { errorCode } from '../../../shared/logging/error-code.js';
import type { Logger } from '../../../shared/logging/logger.js';
import type { Mailer } from '../../../shared/mail/mailer.js';
import type {
  DemoRequest,
  DemoRequestRepository,
  DemoRequestStatus,
  NewDemoRequest,
} from '../domain/demo-request.js';

/** Requests for a demo from the public website, worked by Parocare staff in the admin portal. */
export class DemoRequestService {
  constructor(
    private readonly repository: DemoRequestRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    /** Who hears of each new request by email. Absent: the admin portal only. */
    private readonly notify?: { mailer: Mailer; to: string; logger: Logger },
  ) {}

  /** Anyone may submit; nothing is returned but the request's id. */
  async submit(input: NewDemoRequest): Promise<{ id: string }> {
    const request: DemoRequest = {
      ...input,
      email: input.email.toLowerCase(),
      id: this.ids.uuid(),
      status: 'new',
      createdAt: this.clock.now(),
      handledAt: null,
      handledBy: null,
      version: 1,
    };
    await this.repository.insert(request);
    this.announce(request);
    return { id: request.id };
  }

  /** Best effort: the request is already saved, so a mail failure is only logged. */
  private announce(request: DemoRequest): void {
    if (!this.notify) return;
    const { mailer, to, logger } = this.notify;
    const lines = [
      `${request.name} from ${request.organization} asked for a Parocare demo.`,
      '',
      `Email: ${request.email}`,
      `Phone: ${request.phone ?? 'not given'}`,
      `Caregivers: ${request.caregiverCount ?? 'not given'}`,
      '',
      request.message ?? '(no message)',
      '',
      'Mark it contacted in the admin portal under Demo requests.',
    ];
    mailer
      .send({
        to,
        subject: `Demo request: ${request.organization}`,
        text: lines.join('\n'),
        replyTo: request.email,
      })
      .catch((error: unknown) =>
        logger.error('demo request email failed', {
          requestId: request.id,
          error: errorCode(error),
        }),
      );
  }

  list(
    operator: OperatorPrincipal,
    query: { status?: DemoRequestStatus; page: number; limit: number },
  ) {
    authorizePlatform(operator, PlatformPermission.demoRequests.read);
    return this.repository.list(query);
  }

  async setStatus(
    operator: OperatorPrincipal,
    id: string,
    status: DemoRequestStatus,
    expectedVersion: number,
  ): Promise<DemoRequest> {
    authorizePlatform(operator, PlatformPermission.demoRequests.update);
    const updated = await this.repository.setStatus(id, expectedVersion, {
      status,
      handledAt: this.clock.now(),
      handledBy: operator.operatorId,
    });
    if (updated) return updated;
    if (await this.repository.find(id)) throw new ConcurrentModificationError('Demo request', id);
    throw new NotFoundError('Demo request', id);
  }
}
