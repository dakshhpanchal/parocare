// @vitest-environment jsdom
import { ApiError } from '@parocare/api';
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { MySchedule } from './my-schedule';

const refetch = vi.hoisted(() => vi.fn());
vi.mock('../records/api', () => ({
  useOwnRecord: () => ({
    data: { visits: [], from: '2026-12-30' },
    error: new ApiError('NO_CAREGIVER_RECORD', 'Ask the office to check your profile.', null, 409),
    refetch,
  }),
}));

afterEach(cleanup);

it('hides cached schedule data after a link is revoked and allows a fresh check', async () => {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'caregiver',
    name: 'Caregiver',
    email: 'caregiver@example.test',
    permissions: [Permission.selfService.schedule.read],
  });
  render(
    <SessionProvider store={store}>
      <MySchedule />
    </SessionProvider>,
  );
  expect(screen.queryByText('No visits in these two weeks')).toBeNull();
  expect(screen.getByText('Ask the office to check your profile.')).toBeDefined();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Check again' }));
  expect(refetch).toHaveBeenCalledOnce();
});
