// @vitest-environment jsdom
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { InviteDialog } from './invite-dialog';

const invite = vi.hoisted(() => vi.fn());
vi.mock('../api/accounts', () => ({
  useInvite: () => ({ mutate: invite }),
  useRoles: () => ({
    data: [
      { key: 'scheduler', label: 'Scheduler', assignable: true },
      { key: 'caregiver', label: 'Caregiver', assignable: true },
    ],
  }),
}));

async function chooseCaregiver(permissions: string[]) {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'staff',
    name: 'Staff',
    email: 'staff@example.test',
    permissions: [Permission.identity.accounts.invite, ...permissions],
  });
  render(
    <SessionProvider store={store}>
      <InviteDialog />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Invite staff' }));
  await user.selectOptions(screen.getByLabelText('Role'), 'caregiver');
  return user;
}

afterEach(() => {
  cleanup();
  invite.mockReset();
});

it('directs a linking administrator to the profile and preserves other staff invitations', async () => {
  const user = await chooseCaregiver([Permission.caregivers.profiles.linkAccount]);
  expect(document.activeElement).toBe(screen.getByLabelText('Role'));
  expect(screen.getByRole('link', { name: 'Open caregivers' }).getAttribute('href')).toBe(
    '/caregivers',
  );
  expect(screen.queryByRole('button', { name: 'Send invite' })).toBeNull();
  await user.selectOptions(screen.getByLabelText('Role'), 'scheduler');
  expect(document.activeElement).toBe(screen.getByLabelText('Role'));
  expect(screen.getByRole('button', { name: 'Send invite' })).toBeDefined();
  expect(invite).not.toHaveBeenCalled();
});

it('explains account-only invitations without giving a delegate linking controls', async () => {
  const user = await chooseCaregiver([]);
  expect(screen.getByRole('status').textContent).toContain('Owner or Admin');
  expect(screen.queryByRole('link', { name: 'Open caregivers' })).toBeNull();
  await user.type(screen.getByLabelText('Full name'), 'Morgan');
  await user.type(screen.getByLabelText('Email'), 'morgan@example.test');
  await user.click(screen.getByRole('button', { name: 'Invite account only' }));
  expect(invite).toHaveBeenCalledWith(
    expect.objectContaining({ roles: ['caregiver'], extraPermissions: [] }),
    expect.any(Object),
  );
});
