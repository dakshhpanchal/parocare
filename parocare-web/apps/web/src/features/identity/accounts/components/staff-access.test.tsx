// @vitest-environment jsdom
import { ApiError } from '@parocare/api';
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cloneElement, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { agencyNav } from '../../../../shell/nav';
import { StaffDetail } from './staff-detail';
import { StaffList } from './staff-list';

const { directory, account, roles, mutate } = vi.hoisted(() => ({
  directory: vi.fn(),
  account: vi.fn(),
  roles: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock('../api/accounts', () => ({
  useAccount: account,
  useAccounts: directory,
  useRoles: roles,
  useAccountAction: () => ({ mutate }),
  useSaveGrants: () => ({ mutate, isPending: false }),
}));

const { accounts, grants } = Permission.identity;
function show(view: ReactElement, permissions: string[]) {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'delegate',
    name: 'Delegate',
    email: 'delegate@example.test',
    permissions,
  });
  const page = (content: ReactElement) => (
    <SessionProvider store={store}>{content}</SessionProvider>
  );
  const { rerender } = render(page(view));
  return Object.assign(userEvent.setup(), { refresh: () => rerender(page(cloneElement(view))) });
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('shows Staff to an inviter without requesting or showing the directory', () => {
  const permissions = [accounts.invite];
  expect(agencyNav(permissions).some((item) => item.href === '/staff')).toBe(true);
  expect(agencyNav([]).some((item) => item.href === '/staff')).toBe(false);
  show(<StaffList />, permissions);
  expect(screen.getByRole('button', { name: 'Invite staff' })).toBeDefined();
  expect(screen.queryByLabelText('Search staff')).toBeNull();
  expect(directory).not.toHaveBeenCalled();
});

const pending = {
  id: 'staff',
  name: 'Alex',
  roles: ['scheduler'],
  status: 'deactivated',
  version: 2,
  reactivationRequiresInvite: true,
};

it('shows linking guidance for eligible staff with individual self-service access', () => {
  account.mockReturnValue({ data: { ...pending, status: 'active', canLinkCaregiver: true } });
  show(<StaffDetail id="staff" />, [accounts.read, Permission.caregivers.profiles.linkAccount]);
  expect(screen.getByRole('link', { name: 'caregiver profile' })).toBeDefined();
});

it('retries only the failed role catalog and still shows staff information', async () => {
  const refetchAccount = vi.fn();
  const refetchRoles = vi.fn();
  account.mockReturnValue({ data: pending, refetch: refetchAccount });
  roles.mockReturnValue({ error: new Error('Could not load roles'), refetch: refetchRoles });
  const user = show(<StaffDetail id="staff" />, [accounts.read, grants.read]);
  expect(screen.getByRole('heading', { name: 'Alex' })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(refetchRoles).toHaveBeenCalledOnce();
  expect(refetchAccount).not.toHaveBeenCalled();
});

it('recovers one step at a time when the account and the role catalog both fail', async () => {
  const refetchAccount = vi.fn();
  const refetchRoles = vi.fn();
  account.mockReturnValue({ error: new Error('Could not load account'), refetch: refetchAccount });
  roles.mockReturnValue({ error: new Error('Could not load roles'), refetch: refetchRoles });
  const user = show(<StaffDetail id="staff" />, [accounts.read, grants.read]);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(refetchAccount).toHaveBeenCalledOnce();
  expect(refetchRoles).not.toHaveBeenCalled();

  account.mockReturnValue({ data: pending, refetch: refetchAccount });
  user.refresh();
  expect(screen.getByRole('alert').textContent).toContain('Could not load roles');
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(refetchRoles).toHaveBeenCalledOnce();
  expect(refetchAccount).toHaveBeenCalledOnce();
});

it('keeps unsaved permissions through a failed refresh but not through lost access', async () => {
  const data = {
    ...pending,
    status: 'active',
    extraPermissions: [],
    effectivePermissions: [],
    grantableExtras: [],
    restrictedExtras: [],
  };
  const catalog = ['scheduler', 'caregiver'].map((key) => ({
    key,
    label: key,
    permissions: [],
    assignable: true,
  }));
  account.mockReturnValue({ data });
  roles.mockReturnValue({ data: catalog });
  const user = show(<StaffDetail id="staff" />, [accounts.read, grants.read, grants.update]);
  await user.click(screen.getByLabelText('caregiver'));

  const offline = new ApiError('NETWORK_ERROR', 'Could not reach Parocare', null, null);
  account.mockReturnValue({ data, error: offline });
  roles.mockReturnValue({ data: catalog, error: offline });
  user.refresh();
  expect(screen.getByLabelText('caregiver').matches(':checked')).toBe(true);

  const denied = new ApiError('FORBIDDEN', 'Not allowed', null, 403);
  roles.mockReturnValue({ data: catalog, error: denied });
  user.refresh();
  expect(screen.queryByLabelText('caregiver')).toBeNull();
  account.mockReturnValue({ data, error: denied });
  user.refresh();
  expect(screen.queryByRole('heading', { name: 'Alex' })).toBeNull();
});

it('withholds invitation-producing reactivation from a lifecycle-only delegate', () => {
  account.mockReturnValue({ data: pending });
  show(<StaffDetail id="staff" />, [accounts.read, accounts.deactivate]);
  expect(screen.queryByRole('button', { name: /Reactivate/ })).toBeNull();
  expect(screen.getByText(/requires invitation permission/)).toBeDefined();
  expect(roles).not.toHaveBeenCalled();
});

it.each([
  { requiresInvite: false, extra: [], button: 'Reactivate' },
  { requiresInvite: true, extra: [accounts.invite], button: 'Reactivate and invite' },
])('permits $button with the appropriate authority', async ({ requiresInvite, extra, button }) => {
  account.mockReturnValue({ data: { ...pending, reactivationRequiresInvite: requiresInvite } });
  const user = show(<StaffDetail id="staff" />, [accounts.read, accounts.deactivate, ...extra]);
  await user.click(screen.getByRole('button', { name: button }));
  expect(mutate).toHaveBeenCalledWith({ action: 'reactivate', version: 2 }, expect.any(Object));
});
