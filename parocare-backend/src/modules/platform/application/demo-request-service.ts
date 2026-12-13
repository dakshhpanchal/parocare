import { authorizePlatform } from '../../../shared/application/platform-authorization.js';
import { PlatformPermission } from '../../../shared/auth/permissions.js';
import type { Clock } from '../../../shared/clock/clock.js';
import { ConcurrentModificationError, NotFoundError } from '../../../shared/errors/domain-error.js';
import type { OperatorPrincipal } from '../../../shared/http/actor.js';
import type { IdGenerator } from '../../../shared/ids/id-generator.js';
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
    return { id: request.id };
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
