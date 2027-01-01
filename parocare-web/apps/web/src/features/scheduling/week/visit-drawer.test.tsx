// @vitest-environment jsdom
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Change, Summary, Visit } from './model';
import { PublishDialog } from './publish-dialog';
import { VisitDrawer } from './visit-drawer';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));
vi.mock('sonner', () => ({ toast }));

beforeEach(() => {
  api.get.mockResolvedValue([]);
  api.request.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function show(content: ReactElement) {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'office',
    name: 'Office',
    email: 'office@example.test',
    permissions: [
      ...Object.values(Permission.scheduling.visits),
      ...Object.values(Permission.coverage.callOffs),
      Permission.scheduling.assignments.assign,
      Permission.coverage.suggestions.read,
    ],
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>{content}</QueryClientProvider>
    </SessionProvider>,
  );
  return userEvent.setup();
}

const drawer = (over: Partial<Visit> = {}) => {
  const visit = {
    id: 'visit',
    clientId: 'client',
    clientName: 'Margaret Chen',
    locationId: 'home',
    locationLabel: 'Home',
    address: '1412 Oak Street',
    date: '2027-01-10',
    startMinute: 540,
    endMinute: 600,
    service: null,
    instructions: null,
    status: 'scheduled',
    priority: 'EP0',
    caregiverId: 'asha',
    caregiverName: 'Asha',
    assignedAs: 'employee',
    seriesId: 'series',
    published: true,
    version: 4,
    scheduledMinutes: 60,
    warnings: [],
    problems: [],
    ...over,
  } as unknown as Visit;
  const nothing = () => undefined;
  return show(
    <VisitDrawer
      visit={visit}
      today="2027-01-04"
      onClose={nothing}
      onEdit={nothing}
      onDuplicate={nothing}
    />,
  );
};
const open = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole('button', { name }));
  return within(screen.getByRole('dialog', { name }));
};
const sent = () => api.request.mock.calls.map(([path, options]) => [path, options.body]);

it('sends when the call came in, or that it was just now', async () => {
  const user = drawer();
  let form = await open(user, 'Record call-off');
  await user.type(form.getByLabelText('Reason'), 'Sick');
  await user.click(form.getByRole('button', { name: 'Record call-off' }));
  await waitFor(() => expect(sent()).toHaveLength(1));

  form = await open(user, 'Record call-off');
  await user.type(form.getByLabelText('Reason'), 'Sick');
  await user.selectOptions(form.getByLabelText('When was the call received?'), 'earlier');
  await user.click(form.getByRole('button', { name: 'Record call-off' }));
  expect(await form.findByText('Choose a time')).toBeDefined();
  expect(sent()).toHaveLength(1);
  fireEvent.change(form.getByLabelText('Date received'), { target: { value: '2027-01-03' } });
  fireEvent.change(form.getByLabelText('Time received'), { target: { value: '21:15' } });
  await user.click(form.getByRole('button', { name: 'Record call-off' }));
  await waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent()).toEqual([
    ['/api/v1/coverage/visits/visit/call-off', { reason: 'Sick', received: null, version: 4 }],
    [
      '/api/v1/coverage/visits/visit/call-off',
      { reason: 'Sick', received: { date: '2027-01-03', minute: 1275 }, version: 4 },
    ],
  ]);
});

it.each([
  [1, 'Visit cancelled'],
  [12, '12 visits cancelled'],
  [0, '0 visits cancelled'],
])('says how many visits were cancelled: %s', async (changed, message) => {
  const user = drawer();
  const form = await open(user, 'Cancel visit');
  await user.type(form.getByLabelText('Reason'), 'Moved away');
  await user.selectOptions(form.getByLabelText('Cancel'), 'all');
  api.request.mockResolvedValueOnce({ changed, leftOpen: [] });
  await user.click(form.getByRole('button', { name: 'Confirm cancellation' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith(message));
});

it('asks why a published visit is made open, but not a draft', async () => {
  const user = drawer();
  const form = await open(user, 'Make open');
  await user.type(form.getByLabelText('Reason'), 'Asha moved team');
  await user.click(form.getByRole('button', { name: 'Make open' }));
  await waitFor(() => expect(sent()).toHaveLength(1));
  cleanup();
  await drawer({ published: false }).click(screen.getByRole('button', { name: 'Make open' }));
  await waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent().map(([, body]) => body)).toMatchObject([
    { caregiverId: null, changeReason: 'Asha moved team', scope: 'this' },
    { caregiverId: null, changeReason: null, scope: 'this' },
  ]);
});

it('shows what was changed after publishing, by whom and why', async () => {
  const change: Change = {
    id: 'change',
    reason: 'Family asked',
    at: '2027-01-03 10:00',
    by: 'Alex Owner',
    changes: [
      { field: 'time', before: '09:00–10:00', after: '10:00–11:00' },
      { field: 'caregiver', before: 'Asha', after: null },
    ],
  };
  api.get.mockResolvedValue([change]);
  drawer();
  const list = within(await screen.findByRole('region', { name: 'Changes' }));
  expect(list.getByText('Family asked')).toBeDefined();
  expect(list.getByText('Time: 09:00–10:00 → 10:00–11:00')).toBeDefined();
  expect(list.getByText('Caregiver: Asha → None')).toBeDefined();
  expect(list.getByText('3 Jan 2027, 10:00 AM by Alex Owner')).toBeDefined();
});

it('names who is told and who has to be phoned, before and after publishing', async () => {
  const summary: Summary = {
    weekStart: '2027-01-04',
    ready: 3,
    remainingDrafts: 0,
    open: 0,
    alreadyPublished: 0,
    caregivers: 1,
    notified: ['Asha'],
    publishedEarlier: ['Sam'],
    unreachable: ['Ben', 'Priya'],
    conflicts: [],
  };
  api.get.mockResolvedValue(summary);
  const user = show(<PublishDialog date="2027-01-04" />);
  await user.click(screen.getByRole('button', { name: 'Publish week' }));
  expect(await screen.findByText('Will be told by email and in the app: Asha')).toBeDefined();
  expect(screen.getByRole('alert').textContent).toContain('please phone: Ben, Priya');
  // Someone got an account in the meantime: the answer counts, not the preview.
  api.request.mockResolvedValue({ ...summary, notified: ['Asha', 'Ben'], unreachable: ['Priya'] });
  await user.click(screen.getByRole('button', { name: 'Publish and notify' }));
  expect(await screen.findByText('Being told by email and in the app: Asha, Ben')).toBeDefined();
  expect(screen.getByRole('alert').textContent).toContain('please phone: Priya');
  expect(screen.getByText(/published earlier.*Sam/)).toBeDefined();
  expect(screen.queryByText(/^Told by email/)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Done' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('R8 reports drafts created during publication and does not claim completion', async () => {
  const summary = {
    ready: 1,
    open: 0,
    alreadyPublished: 0,
    conflicts: [],
    caregivers: 1,
    notified: ['Asha'],
    unreachable: [],
    publishedEarlier: [],
    remainingDrafts: 1,
  };
  api.get.mockResolvedValue(summary);
  api.request.mockResolvedValue(summary);
  const user = show(<PublishDialog date="2027-01-04" />);
  await user.click(screen.getByRole('button', { name: 'Publish week' }));
  await user.click(await screen.findByRole('button', { name: 'Publish and notify' }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    '1 new draft remains unpublished',
  );
  expect(screen.getByText(/Being told.*Asha/)).toBeDefined();
});

it('retains the weekly audience on a publish race or retry', async () => {
  const result = {
    ready: 0,
    open: 0,
    alreadyPublished: 2,
    caregivers: 0,
    conflicts: [],
    notified: [],
    publishedEarlier: ['Asha'],
    unreachable: ['Ben'],
  };
  api.get.mockResolvedValue({ ...result, ready: 2, notified: ['Asha'], publishedEarlier: [] });
  api.request.mockResolvedValue(result);
  const user = show(<PublishDialog date="2027-01-04" />);
  await user.click(screen.getByRole('button', { name: 'Publish week' }));
  await user.click(await screen.findByRole('button', { name: 'Publish and notify' }));
  expect(await screen.findByText(/published earlier.*Asha/)).toBeDefined();
  expect(screen.getByRole('alert').textContent).toContain('please phone: Ben');
  expect(screen.queryByText(/Nobody was told|Being told/)).toBeNull();
});

it('requires an explicit call time during last night’s visit and keeps coverage actionable', async () => {
  const user = drawer({
    date: '2027-01-03',
    startMinute: 1320,
    endMinute: 1800,
    started: true,
    ended: false,
  });
  const form = await open(user, 'Record call-off');
  expect(form.queryByText('Just now')).toBeNull();
  await user.type(form.getByLabelText('Reason'), 'Sick');
  await user.click(form.getByRole('button', { name: 'Record call-off' }));
  expect(await form.findByText('Choose a time')).toBeDefined();
  expect(sent()).toEqual([]);
  fireEvent.change(form.getByLabelText('Time received'), { target: { value: '00:15' } });
  await user.click(form.getByRole('button', { name: 'Record call-off' }));
  await waitFor(() =>
    expect(sent()[0]?.[1]).toMatchObject({ received: { date: '2027-01-04', minute: 15 } }),
  );
  cleanup();
  drawer({ date: '2027-01-03', started: true, ended: false, caregiverId: null });
  expect(screen.getByRole('link', { name: 'Find cover' })).toBeDefined();
});

it('explains why an ended visit cannot be called off or covered', () => {
  drawer({ started: true, ended: true });
  expect(screen.queryByRole('button', { name: 'Record call-off' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Make open' })).toBeNull();
  expect(screen.getByText(/This visit has ended/)).toBeDefined();
});
