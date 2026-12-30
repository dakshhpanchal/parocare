import { describe, expect, it } from 'vitest';

import { DemoRequestService } from '../src/modules/platform/application/demo-request-service.js';
import type {
  DemoRequest,
  DemoRequestRepository,
} from '../src/modules/platform/domain/demo-request.js';
import type { Mail } from '../src/shared/mail/mailer.js';
import { SystemIdGenerator } from '../src/shared/ids/id-generator.js';
import { FakeClock, RecordingLogger } from './fakes.js';

function repository(saved: DemoRequest[]): DemoRequestRepository {
  return {
    insert: async (request) => void saved.push(request),
    list: async () => ({ items: saved, totalItems: saved.length }),
    setStatus: async () => null,
    find: async () => null,
  };
}

const input = {
  name: 'Priya Singh',
  email: 'Priya@CareAgency.ca',
  organization: 'Care Agency',
  phone: null,
  caregiverCount: '10-30' as const,
  message: 'Show us scheduling',
};

describe('demo request email', () => {
  it('tells Parocare staff, with a reply going to the agency', async () => {
    const saved: DemoRequest[] = [];
    const sent: Mail[] = [];
    const service = new DemoRequestService(
      repository(saved),
      new FakeClock(new Date()),
      new SystemIdGenerator(),
      {
        mailer: { send: async (mail) => void sent.push(mail) },
        to: 'sales@parocare.test',
        logger: { info: () => undefined, error: () => undefined },
      },
    );
    await service.submit(input);
    await Promise.resolve();
    expect(saved).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: 'sales@parocare.test',
      subject: 'Demo request: Care Agency',
      replyTo: 'priya@careagency.ca',
    });
    expect(sent[0]?.text).toContain('Show us scheduling');
  });

  it('keeps the request and logs when the mail fails', async () => {
    const saved: DemoRequest[] = [];
    const logger = new RecordingLogger();
    const refusal = Object.assign(
      new Error('550 priya@careagency.ca (Priya Singh, 604-555-0199): Show us scheduling'),
      { code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550 },
    );
    const service = new DemoRequestService(
      repository(saved),
      new FakeClock(new Date()),
      new SystemIdGenerator(),
      {
        mailer: { send: () => Promise.reject(refusal) },
        to: 'sales@parocare.test',
        logger,
      },
    );
    const { id } = await service.submit(input);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(saved).toHaveLength(1);
    // Only this: nothing the visitor typed, and nothing the mail server said.
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: 'demo request email failed',
        fields: { requestId: id, error: 'MAIL_RECIPIENT_REJECTED_550' },
      },
    ]);
  });
});
