// @vitest-environment jsdom
import { ApiError } from '@parocare/api';
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Visit } from './model';
import { draftOf, emptyDraft, VisitForm } from './visit-form';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  request: vi.fn(),
  getPage: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));
vi.mock('sonner', () => ({ toast }));

beforeEach(() => {
  api.get.mockImplementation(async (path: string) =>
    path.endsWith('/time-impact')
      ? { groups: [], token: null }
      : path.endsWith('/locations')
        ? [{ id: 'home', label: 'Home', addressLine1: '1412 Oak Street', isPrimary: true }]
        : [],
  );
  api.post.mockResolvedValue({ groups: [], affected: [], lostAssignments: [], token: null });
  api.getPage.mockResolvedValue({ items: [{ id: 'client', name: 'Margaret Chen' }] });
  api.request.mockResolvedValue({ changed: 1, leftOpen: [] });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const saved = (over: Partial<Visit> = {}) =>
  ({
    id: 'visit',
    clientId: 'client',
    clientName: 'Margaret Chen',
    locationId: 'home',
    date: '2027-01-10',
    startMinute: 540,
    endMinute: 660,
    service: 'Personal care',
    instructions: null,
    status: 'scheduled',
    caregiverId: null,
    seriesId: null,
    published: false,
    version: 3,
    problems: [],
    ...over,
  }) as unknown as Visit;

async function show(visit: Visit | null) {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'office',
    name: 'Office',
    email: 'office@example.test',
    permissions: [
      ...Object.values(Permission.scheduling.visits),
      ...Object.values(Permission.scheduling.series),
      Permission.scheduling.assignments.assign,
    ],
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <VisitForm
          visit={visit}
          initial={visit ? draftOf(visit) : { ...emptyDraft('2027-01-10'), clientId: 'client' }}
          onDone={() => undefined}
        />
      </QueryClientProvider>
    </SessionProvider>,
  );
  await waitFor(() =>
    expect(screen.getByRole('option', { name: /1412 Oak Street/ })).toBeDefined(),
  );
  return userEvent.setup();
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const bodies = () => api.request.mock.calls.map(([, options]) => options.body);

it('books overnight only when "Ends next day" is ticked', async () => {
  const user = await show(null);
  type('Service', 'Night care');
  type('Start time', '11:00');
  type('End time', '10:00');
  await user.click(screen.getByRole('button', { name: 'Create visit' }));
  expect(screen.getByRole('alert').textContent).toContain('The end is before the start');
  type('End time', '11:00');
  await user.click(screen.getByRole('button', { name: 'Create visit' }));
  expect(screen.getByRole('alert').textContent).toContain('are the same');
  await user.click(screen.getByLabelText('Ends next day'));
  await user.click(screen.getByRole('button', { name: 'Create visit' }));
  expect(bodies()).toEqual([]);

  type('End time', '10:00');
  expect(screen.getByText('11:00 AM to 10:00 AM the next day, 23 hours')).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Create visit' }));
  await waitFor(() => expect(bodies()).toHaveLength(1));
  expect(bodies()[0]).toMatchObject({ startMinute: 660, endMinute: 2040 });
});

it('needs a service for a new visit', async () => {
  const user = await show(null);
  type('Service', '   ');
  await user.click(screen.getByRole('button', { name: 'Create visit' }));
  expect(screen.getByRole('alert').textContent).toBe('Enter the service');
  expect(bodies()).toEqual([]);
});

it('keeps an older visit without a service, or 24 hours long, editable', async () => {
  const user = await show(saved({ service: null, startMinute: 0, endMinute: 1440 }));
  type('Instructions for the caregiver', 'Ring twice');
  await user.click(screen.getByRole('button', { name: 'Save visit' }));
  await waitFor(() => expect(bodies()).toHaveLength(1));
  expect(bodies()[0]).toMatchObject({ service: null, startMinute: 0, endMinute: 1440 });
});

it('asks why a published visit changes, and sends the reason', async () => {
  const user = await show(saved({ published: true }));
  type('Start time', '09:30');
  await user.type(screen.getByLabelText('Reason for the change'), 'Family asked');
  await user.click(screen.getByRole('button', { name: 'Save visit' }));
  await waitFor(() => expect(bodies()).toHaveLength(1));
  expect(bodies()[0]).toMatchObject({ changeReason: 'Family asked', startMinute: 570 });
});

it('asks for the reason when only another visit of the series is published', async () => {
  const user = await show(saved({ seriesId: 'series' }));
  expect(screen.queryByLabelText('Reason for the change')).toBeNull();
  await user.selectOptions(screen.getByLabelText('Apply changes to'), 'all');
  type('Start time', '09:30');
  api.request.mockRejectedValueOnce(
    new ApiError('CHANGE_REASON_REQUIRED', 'This changes a published visit', 'r', 422),
  );
  await user.click(screen.getByRole('button', { name: 'Save visit' }));
  await user.type(await screen.findByLabelText('Reason for the change'), 'New routine');
  api.request.mockResolvedValueOnce({ changed: 12, leftOpen: [] });
  await user.click(screen.getByRole('button', { name: 'Save visit' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('12 visits changed'));
  expect(bodies()[1]).toMatchObject({ scope: 'all', changeReason: 'New routine' });
});

it('requires a fresh preview after going back or getting a conflict, and sends the whole range', async () => {
  const user = await show(saved({ seriesId: 'series' }));
  const preview = (token: string) => ({
    token,
    affected: [],
    lostAssignments:
      token === 'fresh'
        ? [
            {
              visitId: 'later',
              date: '2027-02-07',
              startMinute: 840,
              endMinute: 960,
              caregiverName: 'Asha',
              reason: 'Overlapping visit',
            },
          ]
        : [],
    groups: [
      { startMinute: 540, endMinute: 660, visits: 3, from: '2027-01-10', to: '2027-01-24' },
      { startMinute: 840, endMinute: 960, visits: 5, from: '2027-01-31', to: null },
    ],
  });
  const button = (name: string) => screen.findByRole('button', { name });
  const save = async (token: string) => {
    api.post.mockResolvedValueOnce(preview(token));
    await user.click(await button('Save visit'));
    await screen.findByRole('region', { name: 'Review series times' });
  };
  await user.selectOptions(screen.getByLabelText('Apply changes to'), 'all');
  type('Start time', '08:00');
  await save('old');
  expect(api.post).toHaveBeenCalledWith('/api/v1/schedule/visits/visit/time-impact', {
    scope: 'all',
    startMinute: 480,
    endMinute: 660,
    locationId: 'home',
    service: 'Personal care',
    instructions: null,
    caregiverId: null,
    date: '2027-01-10',
    version: 3,
  });
  expect(screen.getByText('9:00 AM to 11:00 AM, 2 hours')).toBeDefined();
  expect(screen.getByText('2:00 PM to 4:00 PM, 2 hours')).toBeDefined();
  expect(screen.getByText(/31 Jan 2027 onwards.*5 visits/)).toBeDefined();
  await user.click(await button('Back to editing'));
  expect(bodies()).toEqual([]);
  type('End time', '10:00');
  await user.selectOptions(screen.getByLabelText('Apply changes to'), 'future');
  await save('stale');
  api.request.mockRejectedValueOnce(new ApiError('TIMES_DIFFER', 'Visits changed', 'r', 409));
  await user.click(await button('Apply this time range'));
  expect((await screen.findByRole('alert')).textContent).toBe('Visits changed');
  expect(screen.queryByRole('button', { name: 'Apply this time range' })).toBeNull();
  await save('fresh');
  expect(screen.getByRole('alert').textContent).toMatch(
    /become open.*7 Feb 2027.*Asha.*Overlapping visit/,
  );
  api.request.mockResolvedValueOnce({ changed: 8, unreachable: ['Asha'] });
  await user.click(await button('Apply this time range'));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Please phone Asha')),
  );
  expect(bodies()).toMatchObject(
    ['stale', 'fresh'].map((confirmedTimes) => ({
      scope: 'future',
      startMinute: 480,
      endMinute: 600,
      confirmedTimes,
      version: 3,
    })),
  );
});

it('RR2 reviews service-only assignment losses and cancels without writing', async () => {
  const user = await show(saved({ seriesId: 'series' }));
  await user.selectOptions(screen.getByLabelText('Apply changes to'), 'all');
  type('Service', 'Meals');
  const later = { visitId: 'later', date: '2027-01-17', startMinute: 840, endMinute: 960 };
  api.post.mockResolvedValueOnce({
    token: 'review',
    groups: [],
    affected: [{ ...later, before: 'Asha', after: null }],
    lostAssignments: [{ ...later, caregiverName: 'Asha', reason: 'No engagement' }],
  });
  await user.click(screen.getByRole('button', { name: 'Save visit' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Asha');
  expect(api.post).toHaveBeenCalledWith(
    expect.stringContaining('time-impact'),
    expect.objectContaining({ service: 'Meals', scope: 'all', version: 3 }),
  );
  expect(screen.getByRole('button', { name: 'Confirm series changes' })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Back to editing' }));
  expect(bodies()).toEqual([]);
});

it('RR3 submits the same service and range for review and confirmation', async () => {
  const user = await show(saved({ seriesId: 'series' }));
  await user.selectOptions(screen.getByLabelText('Apply changes to'), 'all');
  type('Service', 'Meals');
  type('Start time', '14:00');
  type('End time', '16:00');
  api.post.mockResolvedValueOnce({
    token: 'combined',
    affected: [],
    groups: [
      { startMinute: 540, endMinute: 660, visits: 1, from: '2027-01-10', to: '2027-01-10' },
      { startMinute: 840, endMinute: 960, visits: 2, from: '2027-01-17', to: '2027-01-24' },
    ],
    lostAssignments: [],
  });
  await user.click(screen.getByRole('button', { name: 'Save visit' }));
  const proposal = { scope: 'all', version: 3, service: 'Meals', startMinute: 840, endMinute: 960 };
  expect(api.post).toHaveBeenCalledWith(
    expect.stringContaining('time-impact'),
    expect.objectContaining(proposal),
  );
  expect(bodies()).toEqual([]);
  api.request.mockResolvedValueOnce({ changed: 3, unreachable: [] });
  await user.click(await screen.findByRole('button', { name: 'Apply this time range' }));
  await waitFor(() =>
    expect(bodies()).toMatchObject([{ ...proposal, confirmedTimes: 'combined' }]),
  );
});

it('prevents assigning an ended visit in the editor', async () => {
  await show(saved({ ended: true }));
  expect((screen.getByLabelText('Caregiver') as HTMLSelectElement).disabled).toBe(true);
  expect(screen.getByText(/Nobody can be assigned/)).toBeDefined();
});
