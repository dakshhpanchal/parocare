// @vitest-environment jsdom
import { ApiError } from '@parocare/api';
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { MyAvailability } from './my-availability';
import { MyOffers } from './my-offers';
import { MySchedule } from './my-schedule';
import { MyTimeOff } from './my-time-off';
import { MyVisit } from './my-visit';

const { get, request } = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: { get, request } }));

afterEach(() => {
  cleanup();
  get.mockReset();
  request.mockReset();
  onlineManager.setOnline(true);
});

const visit = {
  id: 'visit',
  date: '2026-12-30',
  startMinute: 480,
  endMinute: 540,
  status: 'scheduled',
  clientName: 'Private client',
  accessNotes: 'Key under mat',
  clock: [],
  notes: [],
};
const permissions = Permission.selfService;

function show(view: React.ReactNode) {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'caregiver',
    name: 'Caregiver',
    email: 'caregiver@example.test',
    permissions: [
      permissions.schedule.read,
      permissions.visits.clock,
      permissions.notes.create,
      permissions.offers.respond,
      permissions.availability.update,
      permissions.timeOff.create,
    ],
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={client}>{view}</QueryClientProvider>
    </SessionProvider>,
  );
  return client;
}

it.each([
  ['schedule', <MySchedule />, { visits: [visit] }, 'Private client'],
  ['visits/visit', <MyVisit id="visit" />, visit, 'Key under mat'],
  [
    'offers',
    <MyOffers />,
    [{ ...visit, status: 'declined', message: 'Private offer' }],
    'Private offer',
  ],
  [
    'time-off',
    <MyTimeOff />,
    [
      {
        id: 'one',
        startsOn: visit.date,
        endsOn: visit.date,
        reason: 'Private reason',
        status: 'pending',
      },
    ],
    'Private reason',
  ],
  [
    'availability',
    <MyAvailability />,
    { version: 1, weekly: [], exceptions: [] },
    'Weekly pattern',
  ],
] as const)(
  'removes /me/%s from the screen and query cache on association loss',
  async (path, view, data, sensitive) => {
    get.mockResolvedValueOnce(data);
    const client = show(view);
    expect(await screen.findByText(sensitive, { exact: false })).toBeDefined();
    expect(get).toHaveBeenCalledWith(`/api/v1/me/${path}`, expect.anything());
    get.mockRejectedValueOnce(new ApiError('NO_CAREGIVER_RECORD', 'Profile inactive.', null, 409));
    await act(() => client.invalidateQueries());
    expect(await screen.findByText('Profile inactive.')).toBeDefined();
    expect(screen.queryByText(sensitive, { exact: false })).toBeNull();
    expect(client.getQueryCache().getAll()[0]?.state.data).toMatchObject({ data: undefined });
    get.mockRejectedValueOnce(new Error('Network unavailable'));
    await act(() => client.invalidateQueries());
    expect(screen.queryByText(sensitive, { exact: false })).toBeNull();
    get.mockResolvedValueOnce(data);
    await act(() => client.invalidateQueries());
    expect(await screen.findByText(sensitive, { exact: false })).toBeDefined();
  },
);

it.each([401, 403, 404])('hides a previously loaded client after a %i response', async (status) => {
  get.mockResolvedValueOnce(visit);
  const client = show(<MyVisit id="visit" />);
  expect(await screen.findByText('Key under mat')).toBeDefined();
  get.mockRejectedValueOnce(new ApiError('DENIED', 'Unavailable.', null, status));
  await act(() => client.invalidateQueries());
  expect(
    await screen.findByText(status === 403 ? 'You don’t have access' : 'Unavailable.'),
  ).toBeDefined();
  expect(screen.queryByText('Private client')).toBeNull();
  expect(screen.queryByText('Key under mat')).toBeNull();
});

const denied = () => new ApiError('NO_CAREGIVER_RECORD', 'Profile inactive.', null, 409);

function expectVisitGone() {
  expect(screen.queryByText('Private client')).toBeNull();
  expect(screen.queryByText('Key under mat')).toBeNull();
}

it('closes an open note with the visit it belongs to', async () => {
  get.mockResolvedValueOnce(visit);
  const client = show(<MyVisit id="visit" />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Add note' }));
  await user.type(screen.getByLabelText('Note'), 'Private observation');
  get.mockRejectedValueOnce(denied());
  await act(() => client.invalidateQueries());
  expect(await screen.findByText('Profile inactive.')).toBeDefined();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByDisplayValue('Private observation')).toBeNull();
  expectVisitGone();
});

it('hides the visit when an action is the first request to be denied', async () => {
  get.mockResolvedValueOnce({ ...visit, canClockIn: true });
  show(<MyVisit id="visit" />);
  request.mockRejectedValueOnce(denied());
  get.mockRejectedValueOnce(denied());
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Clock in' }));
  expect(await screen.findByText('Profile inactive.')).toBeDefined();
  expect(get).toHaveBeenCalledTimes(2);
  expectVisitGone();
});

it.each([
  ['the network drops', new ApiError('NETWORK_ERROR', 'Could not reach the server')],
  ['the API fails', new ApiError('INTERNAL', 'Internal server error', null, 500)],
  ['requests are limited', new ApiError('RATE_LIMITED', 'Too many requests', null, 429)],
])('keeps a loaded visit while %s, then hides it on denial', async (_name, failure) => {
  get.mockResolvedValueOnce(visit);
  const client = show(<MyVisit id="visit" />);
  expect(await screen.findByText('Key under mat')).toBeDefined();
  get.mockRejectedValueOnce(failure);
  await act(() => client.invalidateQueries());
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Key under mat')).toBeDefined();
  get.mockRejectedValueOnce(denied());
  await act(() => client.invalidateQueries());
  expect(await screen.findByText('Profile inactive.')).toBeDefined();
  expectVisitGone();
});

it('checks access as soon as an offline device reconnects', async () => {
  get.mockResolvedValueOnce(visit);
  show(<MyVisit id="visit" />);
  expect(await screen.findByText('Key under mat')).toBeDefined();
  act(() => onlineManager.setOnline(false));
  get.mockRejectedValueOnce(denied());
  act(() => onlineManager.setOnline(true));
  expect(await screen.findByText('Profile inactive.')).toBeDefined();
  expectVisitGone();
});

it('forgets a visit once its screen closes', async () => {
  get.mockResolvedValueOnce(visit);
  const client = show(<MyVisit id="visit" />);
  expect(await screen.findByText('Key under mat')).toBeDefined();
  cleanup();
  await vi.waitFor(() => expect(client.getQueryCache().getAll()).toEqual([]));
});
