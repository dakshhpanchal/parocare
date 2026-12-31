// @vitest-environment jsdom
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { addDays } from '../../records/clock-text';
import { WeekPage } from './week-page';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('goes to any date in the day and the week view, only when asked', async () => {
  api.get.mockImplementation(async (path: string) => {
    const date = path.split('date=')[1] ?? '2027-01-06';
    const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
    return { weekStart: addDays(date, -weekday), today: '2027-01-06', visits: [] };
  });
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'office',
    name: 'Office',
    email: 'office@example.test',
    permissions: [Permission.scheduling.visits.read],
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <WeekPage />
      </QueryClientProvider>
    </SessionProvider>,
  );
  const user = userEvent.setup();
  const go = async (date: string) => {
    fireEvent.change(await screen.findByLabelText('Go to date'), { target: { value: date } });
    await user.click(screen.getByRole('button', { name: 'Go' }));
  };
  await go('2027-03-17');
  expect(await screen.findByText(/Mon.*15.*–.*Sun.*21/)).toBeDefined();
  await user.selectOptions(screen.getByLabelText('Show'), 'day');
  await go('2027-02-10');
  expect(await screen.findByText(/^Wed.*10/)).toBeDefined();
  // Typing alone asks for nothing.
  fireEvent.change(screen.getByLabelText('Go to date'), { target: { value: '2028-01-01' } });
  expect(api.get.mock.calls.filter(([path]) => path.includes('2028'))).toEqual([]);
});
