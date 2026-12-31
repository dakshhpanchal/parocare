// @vitest-environment jsdom
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Visit } from './model';
import { VisitDrawer } from './visit-drawer';
import { VisitForm } from './visit-form';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function show(content: ReactElement) {
  api.get.mockResolvedValue([]);
  api.getPage.mockResolvedValue({ items: [], pagination: { totalItems: 0 } });
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'office',
    name: 'Office',
    email: 'office@example.test',
    permissions: [
      ...Object.values(Permission.scheduling.visits),
      Permission.scheduling.assignments.assign,
      Permission.coverage.suggestions.read,
    ],
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>{content}</QueryClientProvider>
    </SessionProvider>,
  );
}

const visitFor = (status: string) =>
  ({
    id: 'visit',
    clientId: 'client',
    clientName: 'Margaret Chen',
    locationId: 'home',
    locationLabel: 'Home',
    address: '1412 Oak Street',
    date: '2027-01-10',
    startMinute: 540,
    endMinute: 600,
    status: 'scheduled',
    priority: 'EP0',
    caregiverId: null,
    caregiverName: null,
    seriesId: null,
    published: false,
    escalated: false,
    version: 1,
    warnings: [],
    problems:
      status === 'active' ? [] : [{ code: 'clientNotActive', message: `Client is ${status}` }],
  }) as unknown as Visit;

const cases: Array<[string, boolean]> = [
  ['hospitalized', false],
  ['active', true],
];

it.each(cases)('visit details of a client who is %s offer cover: %s', (status, open) => {
  const nothing = () => undefined;
  show(
    <VisitDrawer
      visit={visitFor(status)}
      today="2027-01-04"
      onClose={nothing}
      onEdit={nothing}
      onDuplicate={nothing}
      onOpenShift={nothing}
    />,
  );
  expect(screen.queryByText('Client is hospitalized') !== null).toBe(!open);
  expect(screen.queryByRole('link', { name: 'Find cover' }) !== null).toBe(open);
  expect(screen.getByRole('button', { name: 'Cancel visit' })).toBeDefined();
});

it.each(cases)('the form for a client who is %s lets a caregiver be chosen: %s', (status, open) => {
  show(
    <VisitForm
      visit={visitFor(status)}
      initial={{
        clientId: 'client',
        locationId: 'home',
        date: '2027-01-10',
        start: '09:00',
        end: '10:00',
        service: '',
        instructions: '',
        caregiverId: '',
      }}
      onDone={() => undefined}
    />,
  );
  expect((screen.getByLabelText('Caregiver') as HTMLSelectElement).disabled).toBe(!open);
  expect(screen.queryByText(/Nobody can be assigned/) !== null).toBe(!open);
});
