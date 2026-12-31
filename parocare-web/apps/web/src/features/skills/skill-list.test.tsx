// @vitest-environment jsdom
import { ApiError } from '@parocare/api';
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { skillOptions } from './model';
import { SkillList } from './skill-list';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../lib/api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const SKILLS = [
  { id: 'dementia', name: 'Dementia', version: 1, caregivers: 1, clients: 0 },
  { id: 'care', name: 'Dementia care', version: 1, caregivers: 2, clients: 1 },
  { id: 'spare', name: 'Spare', version: 1, caregivers: 0, clients: 0 },
];

async function open(permissions: string[]) {
  const store = createSessionStore();
  store
    .getState()
    .setSession('session', { id: 'me', name: 'Me', email: 'me@example.test', permissions });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <SkillList />
      </QueryClientProvider>
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Skills' }));
  await screen.findByText('Dementia care');
  return user;
}

it('merges two names only after showing whom it touches, and asks again when that changed', async () => {
  let caregivers = ['Asha'];
  api.get.mockImplementation(async (path: string) =>
    path.includes('/merge-impact')
      ? {
          from: 'Dementia',
          into: 'Dementia care',
          caregivers,
          clients: [],
          token: caregivers.join(),
        }
      : SKILLS,
  );
  api.request.mockImplementationOnce(async () => {
    caregivers = ['Asha', 'Ben'];
    throw new ApiError('SKILL_IMPACT_CHANGED', 'What uses this skill has changed', null, 409);
  });
  api.request.mockResolvedValue({});
  const user = await open([Permission.caregivers.profiles.read, Permission.agency.settings.update]);

  await user.click(screen.getByRole('button', { name: 'Merge Dementia' }));
  const box = within(await screen.findByRole('dialog', { name: 'Merge Dementia' }));
  const confirm = box.getByRole('button', { name: 'Merge skills' }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  await user.selectOptions(box.getByLabelText('Merge into'), 'care');
  expect(await box.findByText('Caregivers: Asha')).toBeDefined();
  await user.click(confirm);
  expect(await box.findByText('What uses this skill has changed')).toBeDefined();
  expect(await box.findByText('Caregivers: Asha, Ben')).toBeDefined();
  await waitFor(() => expect(confirm.disabled).toBe(false));
  await user.click(confirm);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Merge Dementia' })).toBeNull());
  expect(api.request.mock.calls.map(([, options]) => options.body.confirmed)).toEqual([
    'Asha',
    'Asha,Ben',
  ]);
});

it('lets a scheduler add a skill, but not change those in use', async () => {
  api.get.mockResolvedValue(SKILLS);
  await open([Permission.caregivers.profiles.read, Permission.caregivers.profiles.update]);
  expect(screen.getByRole('button', { name: 'Add skill' })).toBeDefined();
  for (const name of ['Rename Dementia', 'Merge Dementia', 'Remove Spare']) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
});

it('offers to remove only a skill nobody uses', async () => {
  api.get.mockResolvedValue(SKILLS);
  await open([Permission.caregivers.profiles.read, Permission.agency.settings.update]);
  expect(screen.getByRole('button', { name: 'Remove Spare' })).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Remove Dementia' })).toBeNull();
});

it('keeps a saved skill that the list no longer has among the choices', () => {
  expect(skillOptions(SKILLS, ['spare', 'Old label']).map((option) => option.value)).toEqual([
    'Dementia',
    'Dementia care',
    'Spare',
    'Old label',
  ]);
});
