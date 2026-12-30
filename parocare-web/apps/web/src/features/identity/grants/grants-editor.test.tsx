// @vitest-environment jsdom
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import type { AccountDetail, Role } from '../accounts/api/accounts';
import { GrantsEditor } from './grants-editor';
import { permissionLabel } from './labels';

const { save, failure } = vi.hoisted(() => ({
  save: vi.fn(),
  failure: { current: null as Error | null },
}));
vi.mock('../accounts/api/accounts', () => ({
  useSaveGrants: () => ({ mutate: save, isPending: false, error: failure.current }),
}));

const read = Permission.identity.accounts.read;
const approve = Permission.timesheets.periods.approve;
const roles: Role[] = [
  {
    key: 'scheduler',
    label: 'Scheduler',
    permissions: [Permission.scheduling.visits.read],
    assignable: true,
  },
  {
    key: 'caregiver',
    label: 'Caregiver',
    permissions: [Permission.selfService.schedule.read],
    assignable: true,
  },
  { key: 'owner', label: 'Owner', permissions: [read], assignable: false },
  { key: 'admin', label: 'Admin', permissions: [read, approve], assignable: true },
];
function show(overrides: Partial<AccountDetail> = {}) {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'staff',
    email: 'staff@example.test',
    name: 'Staff',
    permissions: [Permission.identity.grants.update],
  });
  const account: AccountDetail = {
    id: 'account',
    email: 'account@example.test',
    name: 'Staff',
    status: 'active',
    roles: ['scheduler'],
    version: 7,
    createdAt: '',
    updatedAt: '',
    extraPermissions: [],
    effectivePermissions: [Permission.scheduling.visits.read],
    grantableExtras: [read],
    restrictedExtras: [approve],
    reactivationRequiresInvite: false,
    canLinkCaregiver: false,
    ownerProtected: false,
    lastActiveOwner: false,
    ...overrides,
  };
  render(
    <SessionProvider store={store}>
      <GrantsEditor account={account} roles={roles} />
    </SessionProvider>,
  );
  return userEvent.setup();
}

afterEach(() => {
  cleanup();
  save.mockReset();
  failure.current = null;
});

it('limits choices to server-authorized grants and retains filtered changes', async () => {
  const user = show();
  expect(screen.getByLabelText('Owner').matches(':disabled')).toBe(true);
  expect(screen.getByLabelText('Accounts: update').matches(':disabled')).toBe(true);
  await user.click(screen.getByLabelText('Caregiver'));
  expect(screen.getByText('From role · Caregiver')).toBeDefined();
  await user.type(screen.getByLabelText('Search permissions'), read);
  await user.click(screen.getByLabelText('Accounts: read'));
  expect(screen.getByText('Additional')).toBeDefined();
  await user.clear(screen.getByLabelText('Search permissions'));
  await user.click(screen.getByRole('button', { name: 'Save permissions' }));
  expect(save).toHaveBeenCalledWith({
    roles: ['scheduler', 'caregiver'],
    extraPermissions: [read],
    version: 7,
  });
});

it('shows protected Owners read-only even with grants.update', () => {
  show({ roles: ['owner'], ownerProtected: true });
  expect(screen.getByLabelText('Scheduler').matches(':disabled')).toBe(true);
  expect(screen.queryByRole('button', { name: 'Save permissions' })).toBeNull();
});

it('keeps a restricted direct grant inactive after the last supplying role is removed', async () => {
  const user = show({
    roles: ['admin', 'scheduler'],
    extraPermissions: [approve],
    effectivePermissions: [read, approve, Permission.scheduling.visits.read],
  });
  const approval = screen.getByLabelText('Periods: approve');
  expect(approval.matches(':checked')).toBe(true);
  await user.click(screen.getByLabelText('Admin'));
  expect(approval.matches(':checked')).toBe(false);
  expect(approval.matches(':disabled')).toBe(true);
  await user.click(
    screen.getByRole('button', { name: 'Remove direct grant for Periods: approve' }),
  );
  expect(approval.matches(':disabled')).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Save permissions' }));
  expect(save).toHaveBeenCalledWith({ roles: ['scheduler'], extraPermissions: [], version: 7 });
});

it('can remove a redundant grant while preserving inherited access', async () => {
  const user = show({
    roles: ['admin'],
    extraPermissions: [read],
    effectivePermissions: [read, approve],
  });
  await user.click(screen.getByRole('button', { name: 'Remove direct grant for Accounts: read' }));
  expect(screen.getByLabelText('Accounts: read').matches(':checked')).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Save permissions' }));
  expect(save).toHaveBeenCalledWith({ roles: ['admin'], extraPermissions: [], version: 7 });
});

it('keeps valid direct grants effective even when the editor cannot delegate them', async () => {
  const user = show({
    extraPermissions: [read],
    grantableExtras: [],
    effectivePermissions: [read],
  });
  const permission = screen.getByLabelText('Accounts: read');
  expect(permission.matches(':checked')).toBe(true);
  await user.click(permission);
  await user.click(permission);
  expect(screen.getByRole('button', { name: 'Save permissions' }).matches(':disabled')).toBe(true);
});

it('searching with Enter never saves unsaved permissions', async () => {
  const user = show();
  await user.click(screen.getByLabelText('Accounts: read'));
  const search = screen.getByLabelText('Search permissions');
  await user.type(search, 'schedule{Enter}');
  expect(document.activeElement).toBe(search);
  expect(save).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Save permissions' }));
  expect(save).toHaveBeenCalledOnce();
});

it('previews exactly the access the saved roles and grants will give', async () => {
  const user = show({
    roles: ['admin', 'scheduler'],
    extraPermissions: [read, approve],
    effectivePermissions: [read, approve, Permission.scheduling.visits.read],
  });
  await user.click(screen.getByLabelText('Caregiver'));
  await user.click(screen.getByLabelText('Admin'));
  // The direct grant is now the only source, so it stays effective and can be cleared.
  const accountsRead = screen.getByLabelText('Accounts: read');
  expect(accountsRead.matches(':checked')).toBe(true);
  expect(accountsRead.matches(':disabled')).toBe(false);

  await user.click(screen.getByRole('button', { name: 'Save permissions' }));
  const saved = save.mock.calls[0]![0] as { roles: string[]; extraPermissions: string[] };
  expect(saved).toEqual({
    roles: ['scheduler', 'caregiver'],
    extraPermissions: [read, approve],
    version: 7,
  });
  // The API rule: every selected role plus the grants that are not role-only.
  const effective = [
    ...roles.filter((r) => saved.roles.includes(r.key)).flatMap((r) => r.permissions),
    ...saved.extraPermissions.filter((p) => p !== approve),
  ];
  const roleBoxes = roles.map((r) => screen.getByLabelText(r.label));
  const shown = screen
    .getAllByRole<HTMLInputElement>('checkbox', { checked: true })
    .filter((box) => !roleBoxes.includes(box))
    .map((box) => box.labels?.[0]?.textContent);
  expect(shown.sort()).toEqual(effective.map(permissionLabel).sort());
});

it('reports a failed save beside the Save button', () => {
  failure.current = new Error('You cannot delegate this access');
  show();
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toContain('You cannot delegate this access');
  expect(alert.nextElementSibling).toBe(screen.getByRole('button', { name: 'Save permissions' }));
});
