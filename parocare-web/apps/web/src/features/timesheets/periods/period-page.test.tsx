// @vitest-environment jsdom
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { PeriodPage } from './period-page';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const drive = (index: number) => ({
  visitId: `visit-${index}`,
  caregiverId: 'asha',
  name: 'Asha',
  date: '2026-01-14',
  startMinute: 600 + index * 60,
});

function show(status: 'open' | 'submitted' | 'approved', drives: number, more: object = {}) {
  api.get.mockResolvedValue({
    startsOn: '2026-01-05',
    endsOn: '2026-01-18',
    id: null,
    status,
    version: 1,
    submittedAt: null,
    approvedAt: null,
    rows: [],
    unknownDrives: Array.from({ length: drives }, (_, index) => drive(index)),
    toDecide: [],
    travelReview: null,
    ...more,
  });
  api.request.mockResolvedValue({});
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'owner',
    name: 'Owner',
    email: 'owner@example.test',
    permissions: Object.values(Permission.timesheets.periods),
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <PeriodPage span="2026-01-05_2026-01-18" />
      </QueryClientProvider>
    </SessionProvider>,
  );
  return userEvent.setup();
}

it('warns before submitting unknown drives, and submits only when told to', async () => {
  const user = show('open', 7);
  await user.click(await screen.findByRole('button', { name: 'Submit period' }));
  const box = within(await screen.findByRole('dialog', { name: '7 drives will not be paid' }));
  const list = box.getByRole('list', { name: 'Drives with no time' });
  expect(list.textContent).toContain('to the 10:00 AM visit');
  expect(list.textContent).toContain('and 2 more');
  await user.click(box.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(api.request).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Submit period' }));
  await user.click(await screen.findByRole('button', { name: 'Submit without them' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.request.mock.calls.map(([path]) => path)).toEqual(['/api/v1/timesheets/submit']);
});

it('submits at once when every drive is known', async () => {
  const user = show('open', 0);
  await user.click(await screen.findByRole('button', { name: 'Submit period' }));
  await waitFor(() => expect(api.request).toHaveBeenCalledOnce());
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('tells the approver which drives are not paid', async () => {
  show('submitted', 1);
  expect((await screen.findByRole('alert')).textContent).toContain('1 drive will not be paid');
  expect(screen.getByRole('list', { name: 'Drives with no time' }).textContent).toContain('Asha');
});

it('asks for the travel of a period that did not match, without filling in estimates', async () => {
  const user = show('approved', 0, {
    travelReview: {
      waiting: true,
      normalMinutes: null,
      drives: [{ ...drive(0), estimateMinutes: 60, verifiedMinutes: null }],
    },
  });
  expect((await screen.findByRole('alert')).textContent).toContain('not billed for extra travel');
  await user.click(screen.getByRole('button', { name: 'Enter travel' }));
  const box = within(await screen.findByRole('dialog'));
  const minutes = box.getByLabelText<HTMLInputElement>(/to the 10:00 AM visit/);
  expect(minutes.value).toBe('');
  await user.click(box.getByRole('button', { name: 'Save travel' }));
  expect(box.getByRole('alert').textContent).toContain('Enter whole minutes everywhere');
  expect(api.request).not.toHaveBeenCalled();

  await user.type(box.getByLabelText(/Normal travel at the time/), '15');
  await user.type(minutes, '30');
  await user.click(box.getByRole('button', { name: 'Save travel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const [path, options] = api.request.mock.calls[0]!;
  expect(path).toBe('/api/v1/timesheets/verify-travel');
  expect(JSON.stringify(options)).toContain('visit-0');
});

it('says nothing about travel that matched', async () => {
  show('approved', 0);
  expect(await screen.findByText('Approved', { selector: 'span' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: /travel/ })).toBeNull();
});
