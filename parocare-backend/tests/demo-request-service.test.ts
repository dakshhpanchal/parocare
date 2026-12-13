import { describe, expect, it } from 'vitest';

import { DemoRequestService } from '../src/modules/platform/application/demo-request-service.js';
import type {
  DemoRequest,
  DemoRequestRepository,
} from '../src/modules/platform/domain/demo-request.js';
import type { Mail } from '../src/shared/mail/mailer.js';
import { SystemIdGenerator } from '../src/shared/ids/id-generator.js';
import { FakeClock } from './fakes.js';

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
    const errors: string[] = [];
    const service = new DemoRequestService(
      repository(saved),
      new FakeClock(new Date()),
      new SystemIdGenerator(),
      {
        mailer: { send: () => Promise.reject(new Error('SMTP down')) },
        to: 'sales@parocare.test',
        logger: { info: () => undefined, error: (message) => void errors.push(message) },
      },
    );
    await expect(service.submit(input)).resolves.toHaveProperty('id');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(saved).toHaveLength(1);
    expect(errors).toEqual(['demo request email failed']);
  });
});
