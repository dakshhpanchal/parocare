// @vitest-environment jsdom
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { CredentialTypes } from './credential-types';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const office = [
  Permission.caregivers.credentials.read,
  Permission.caregivers.credentials.create,
  Permission.caregivers.credentials.update,
];

it.each([
  ['a scheduler', office, false],
  ['an owner', [...office, Permission.scheduling.assignments.override], true],
])('lets %s stop requiring a credential: %#', async (_, permissions, allowed) => {
  api.get.mockResolvedValue([
    { id: 'aid', name: 'First Aid', mandatory: true, version: 1 },
    { id: 'cpr', name: 'CPR', mandatory: false, version: 1 },
  ]);
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'me',
    name: 'Me',
    email: 'me@example.test',
    permissions,
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <CredentialTypes />
      </QueryClientProvider>
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Credential types' }));
  await user.click(await screen.findByRole('button', { name: 'Edit First Aid' }));
  expect(screen.queryByLabelText('Required of every caregiver') !== null).toBe(allowed);
  expect(screen.queryByText(/An owner or admin can change that/) !== null).toBe(!allowed);
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  // Requiring one is still ordinary credential work.
  await user.click(await screen.findByRole('button', { name: 'Edit CPR' }));
  expect(screen.getByLabelText('Required of every caregiver')).toBeDefined();
});
