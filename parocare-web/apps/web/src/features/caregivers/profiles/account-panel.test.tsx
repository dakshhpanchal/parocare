// @vitest-environment jsdom
import { ApiError } from '@parocare/api';
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { AccountPanel } from './account-panel';
import { CaregiverDetail } from './caregiver-detail';
import type { Caregiver } from './model';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const person: Caregiver = {
  id: 'person',
  name: 'Caregiver',
  email: 'caregiver@example.test',
  phone: null,
  version: 7,
  status: 'active',
  userId: null,
  skills: [],
  preferredWeeklyMinutes: null,
  serviceAreas: [],
  workPreferences: null,
  gender: null,
  petAllergy: false,
  smokeFreeOnly: false,
  areaIds: [],
};

function show(view = <AccountPanel caregiver={person} />, permissions: string[] = []) {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'office',
    name: 'Office',
    email: 'office@example.test',
    permissions: [Permission.identity.accounts.invite, ...permissions],
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>{view}</QueryClientProvider>
    </SessionProvider>,
  );
  return userEvent.setup();
}

it('invites the displayed version once and requests a fresh review after a conflict', async () => {
  api.request.mockRejectedValueOnce(new ApiError('CONFLICT', 'Changed', null, 409));
  const user = show();
  expect(screen.getByText('Invitation recipient: caregiver@example.test')).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Invite to sign in' }));
  expect(await screen.findByText(/Check the email address and account/)).toBeDefined();
  expect(api.request).toHaveBeenCalledExactlyOnceWith('/api/v1/caregivers/person/invitation', {
    method: 'POST',
    body: { version: 7 },
  });
});

it('offers the eligible self-service delegate and excludes a deactivated caregiver', async () => {
  api.getPage.mockResolvedValueOnce({
    items: [
      {
        id: 'delegate',
        name: 'Delegate',
        email: 'delegate@example.test',
        roles: ['scheduler'],
        canLinkCaregiver: true,
      },
      {
        id: 'inactive',
        name: 'Inactive',
        email: 'inactive@example.test',
        roles: ['caregiver'],
        canLinkCaregiver: false,
      },
    ],
    pagination: { totalItems: 2, pageSize: 20 },
  });
  const user = show();
  await user.click(screen.getByRole('button', { name: 'Link existing account' }));
  expect(await screen.findByRole('option', { name: /Delegate/ })).toBeDefined();
  expect(screen.queryByRole('option', { name: /Inactive/ })).toBeNull();
});

it('shows the changed recipient after a conflict and invites only that version', async () => {
  api.get.mockResolvedValueOnce(person);
  const user = show(<CaregiverDetail id="person" />, [
    Permission.caregivers.profiles.read,
    Permission.caregivers.profiles.linkAccount,
  ]);
  const invite = await screen.findByRole('button', { name: 'Invite to sign in' });
  api.request.mockRejectedValueOnce(new ApiError('CONFLICT', 'Changed', null, 409));
  api.get.mockResolvedValueOnce({ ...person, email: 'changed@example.test', version: 8 });
  await user.click(invite);
  expect(await screen.findByText('Invitation recipient: changed@example.test')).toBeDefined();
  expect(await screen.findByText(/Check the email address and account/)).toBeDefined();
  expect(api.request).toHaveBeenCalledOnce();
  api.request.mockResolvedValueOnce({});
  api.get.mockResolvedValueOnce({ ...person, email: 'changed@example.test', version: 9 });
  await user.click(screen.getByRole('button', { name: 'Invite to sign in' }));
  expect(api.request).toHaveBeenLastCalledWith('/api/v1/caregivers/person/invitation', {
    method: 'POST',
    body: { version: 8 },
  });
});
