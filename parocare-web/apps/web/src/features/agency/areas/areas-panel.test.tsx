// @vitest-environment jsdom
import { ApiError } from '@parocare/api';
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { AreasPanel } from './areas-panel';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));
const toast = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function showPanel() {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'owner',
    name: 'Owner',
    email: 'owner@example.test',
    permissions: [Permission.agency.settings.read, Permission.agency.settings.update],
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <AreasPanel />
      </QueryClientProvider>
    </SessionProvider>,
  );
}

it('shows what removing an area touches, and new numbers when they change', async () => {
  let addresses = 3;
  api.get.mockImplementation(async (path: string) => {
    if (path.endsWith('/impact')) {
      return {
        name: 'West',
        addresses,
        caregivers: 2,
        driveTimes: 1,
        upcomingVisits: 14,
        unsettledVisits: 5,
        token: `1-${addresses}`,
      };
    }
    return path.endsWith('/areas')
      ? { areas: [{ id: 'west', name: 'West', postalPrefixes: ['V6K'], version: 1 }], travel: [] }
      : [];
  });
  api.request.mockImplementationOnce(async () => {
    addresses = 4;
    throw new ApiError('AREA_IMPACT_CHANGED', 'What uses this area has changed', null, 409);
  });
  api.request.mockResolvedValue({});
  showPanel();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove West' }));
  const box = within(await screen.findByRole('dialog', { name: 'Remove West?' }));
  const facts = await box.findByRole('list', { name: 'What this affects' });
  for (const text of ['no area: 3', 'usual area: 2', 'removed: 1', 'estimate: 14', 'change: 5']) {
    expect(facts.textContent).toContain(text);
  }
  // Periods submitted before drives were kept can still change, and are counted.
  expect(box.getByText(/submitted pay periods, apart from any visits counted above/)).toBeDefined();
  await user.click(box.getByRole('button', { name: 'Remove area' }));
  expect(await box.findByText('What uses this area has changed')).toBeDefined();
  expect(await box.findByText(/no area: 4/)).toBeDefined();
  await user.click(box.getByRole('button', { name: 'Remove area' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.request.mock.calls.map(([path]) => path)).toEqual([
    '/api/v1/agency/areas/west?confirmed=1-3',
    '/api/v1/agency/areas/west?confirmed=1-4',
  ]);
});

it('says an area was removed even when the refreshed list has already dropped its row', async () => {
  const impact = {
    addresses: 0,
    caregivers: 0,
    driveTimes: 0,
    upcomingVisits: 0,
    unsettledVisits: 0,
    token: '1',
  };
  let areas = [{ id: 'west', name: 'West', postalPrefixes: [], version: 1 }];
  api.get.mockImplementation(async (path: string) =>
    path.endsWith('/impact') ? impact : path.endsWith('/areas') ? { areas, travel: [] } : [],
  );
  api.request.mockImplementation(async () => {
    areas = [];
    return {};
  });
  showPanel();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove West' }));
  const box = within(await screen.findByRole('dialog', { name: 'Remove West?' }));
  await box.findByRole('list', { name: 'What this affects' });
  // The dialog's own refresh is slow, so the row goes while the removal is still settling.
  api.get.mockImplementation((path: string) =>
    path.endsWith('/impact')
      ? new Promise((resolve) => setTimeout(() => resolve(impact), 200))
      : Promise.resolve(path.endsWith('/areas') ? { areas, travel: [] } : []),
  );
  await user.click(box.getByRole('button', { name: 'Remove area' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove West' })).toBeNull());
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Area removed'));
});
