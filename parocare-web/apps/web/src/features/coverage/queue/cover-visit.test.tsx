// @vitest-environment jsdom
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { CoverVisit } from './cover-visit';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it.each([
  ['hospitalized', false],
  ['active', true],
])('for a client who is %s, offers cover: %s', async (status, open) => {
  const visit = {
    id: 'visit',
    date: '2027-01-10',
    startMinute: 540,
    endMinute: 600,
    status: 'scheduled',
    priority: 'EP0',
    clientName: 'Margaret Chen',
    caregiverId: null,
    caregiverName: null,
    address: '1412 Oak Street',
    service: 'Personal care',
    moveNote: null,
    problems: open ? [] : [{ code: 'clientNotActive', message: `Client is ${status}` }],
  };
  const offer = {
    id: 'offer',
    caregiverName: 'Daniel Reyes',
    status: 'accepted',
    closedReason: null,
    deadlineText: 'today',
    sentText: 'today',
    respondedText: null,
  };
  api.get.mockImplementation(async (path: string) =>
    path.endsWith('/suggestions')
      ? { visit, suggestions: [], defaultDeadlineMinutes: null, owner: null }
      : path.endsWith('/offers')
        ? [offer]
        : [],
  );
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'office',
    name: 'Office',
    email: 'office@example.test',
    permissions: [
      Permission.coverage.suggestions.read,
      Permission.coverage.offers.read,
      Permission.coverage.offers.create,
      Permission.coverage.offers.confirm,
    ],
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <CoverVisit id="visit" />
      </QueryClientProvider>
    </SessionProvider>,
  );
  await screen.findByRole('button', { name: 'Withdraw offer to Daniel Reyes' });
  expect(screen.queryByRole('heading', { name: 'Eligible caregivers' }) !== null).toBe(open);
  expect(screen.queryByRole('button', { name: 'Confirm Daniel Reyes' }) !== null).toBe(open);
  expect(screen.queryByText(/nobody can be assigned or offered/) !== null).toBe(!open);
});
