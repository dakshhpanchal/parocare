// @vitest-environment jsdom
import { ApiError } from '@parocare/api';
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { MyAvailability } from './my-availability';
import { MyOffers } from './my-offers';
import { MySchedule } from './my-schedule';
import { MyTimeOff } from './my-time-off';
import { MyVisit } from './my-visit';

const { get, request } = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: { get, request } }));

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const CHECKING = 'Checking your access…';
const UNAVAILABLE = 'We can’t confirm your access right now';

let hidden = false;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-30T12:00:00Z') });
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
    hidden ? 'hidden' : 'visible',
  );
});

afterEach(() => {
  cleanup();
  get.mockReset();
  request.mockReset();
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const visit = {
  id: 'visit',
  date: '2026-12-30',
  startMinute: 480,
  endMinute: 540,
  status: 'scheduled',
  clientName: 'Private client',
  accessNotes: 'Key under mat',
  allergies: 'Penicillin',
  canClockIn: true,
  clock: [],
  notes: [],
};
const saved = {
  version: 1,
  weekly: [{ weekday: 1, startMinute: 540, endMinute: 1020 }],
  exceptions: [],
};

/** Every caregiver self-service screen. The schedule is also the caregiver's home page. */
const screens = [
  {
    path: 'schedule',
    view: <MySchedule />,
    data: { visits: [visit], from: visit.date, today: visit.date },
    sensitive: 'Private client',
    stays: 'My schedule',
  },
  {
    path: 'visits/visit',
    view: <MyVisit id="visit" />,
    data: visit,
    sensitive: 'Key under mat',
    stays: 'Back to my schedule',
  },
  {
    path: 'offers',
    view: <MyOffers />,
    data: [{ ...visit, status: 'pending', message: 'Private offer' }],
    sensitive: 'Private offer',
    stays: 'My offers',
  },
  {
    path: 'availability',
    view: <MyAvailability />,
    data: saved,
    sensitive: 'Weekly pattern',
    stays: 'My availability',
  },
  {
    path: 'time-off',
    view: <MyTimeOff />,
    data: [
      {
        id: 'one',
        startsOn: visit.date,
        endsOn: visit.date,
        reason: 'Private reason',
        status: 'pending',
      },
    ],
    sensitive: 'Private reason',
    stays: 'My time off',
  },
];

const network = () => new ApiError('NETWORK_ERROR', 'Could not reach the server');
const denied = () => new ApiError('NO_CAREGIVER_RECORD', 'Profile inactive.', null, 409);

function show(view: React.ReactNode) {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'caregiver',
    name: 'Caregiver',
    email: 'caregiver@example.test',
    permissions: Object.values(Permission.selfService).flatMap((group) => Object.values(group)),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={client}>{view}</QueryClientProvider>
    </SessionProvider>,
  );
  return client;
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Lets React Query tell React, which it does in a timer of its own. */
const settle = () => pass(1);

/** Opens a screen exactly now, so ages below are counted from its first check. */
async function open(view: React.ReactNode, data: unknown) {
  get.mockResolvedValueOnce(data);
  const client = show(view);
  await pass(0);
  return client;
}

/** A real event on the document, which is what the browser sends. */
function setHidden(value: boolean) {
  hidden = value;
  act(() => {
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  });
}

const text = (value: string) => screen.queryByText(value, { exact: false });
const cached = (client: QueryClient) =>
  JSON.stringify([
    client
      .getQueryCache()
      .getAll()
      .map((query) => query.state),
    client
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
  ]);

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

it.each(screens)(
  '/me/$path stays for 4:59 of failed checks, goes at 5:00 and returns after a good one',
  async ({ path, view, data, sensitive, stays }) => {
    const client = await open(view, data);
    expect(get).toHaveBeenCalledWith(`/api/v1/me/${path}`, expect.anything());
    get.mockRejectedValue(network());
    await pass(4 * MINUTE);
    // Still checking about every 15 seconds.
    expect(get.mock.calls.length).toBe(17);
    expect(text(sensitive)).not.toBeNull();
    await pass(MINUTE - 1);
    expect(text(sensitive)).not.toBeNull();
    expect(text(UNAVAILABLE)).toBeNull();
    await pass(1);
    expect(client.getQueryCache().getAll()[0]?.state.data).toMatchObject({ data: undefined });
    expect(cached(client)).not.toContain(JSON.stringify(data));
    await settle();
    expect(text(sensitive)).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain(UNAVAILABLE);
    expect(screen.getByText(stays)).toBeDefined();
    // Failing again changes nothing, and says nothing new.
    await pass(MINUTE);
    expect(text(sensitive)).toBeNull();
    expect(screen.getByRole('alert')).toBeDefined();
    get.mockResolvedValue(data);
    await pass(15 * SECOND);
    expect(text(sensitive)).not.toBeNull();
    expect(text(UNAVAILABLE)).toBeNull();
  },
);

it.each(screens)(
  '/me/$path does not outlive five minutes offline, however long that lasts',
  async ({ view, data, sensitive }) => {
    const client = await open(view, data);
    act(() => onlineManager.setOnline(false));
    await pass(5 * MINUTE - 1);
    expect(text(sensitive)).not.toBeNull();
    await pass(1);
    expect(client.getQueryCache().getAll()[0]?.state.data).toMatchObject({ data: undefined });
    await settle();
    expect(text(sensitive)).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain(UNAVAILABLE);
    await pass(8 * 60 * MINUTE);
    expect(text(sensitive)).toBeNull();
    expect(get).toHaveBeenCalledTimes(1);
    get.mockResolvedValue(data);
    act(() => onlineManager.setOnline(true));
    await settle();
    expect(text(sensitive)).not.toBeNull();
  },
);

it.each(screens)(
  '/me/$path goes when the tab hides and returns only after a new check',
  async ({ view, data, sensitive, stays }) => {
    const client = await open(view, data);
    setHidden(true);
    expect(text(sensitive)).toBeNull();
    expect(client.getQueryCache().getAll()[0]?.state.data).toMatchObject({ data: undefined });
    // Nothing loads it again behind the hidden tab, not even a save that finishes there.
    await act(() => client.invalidateQueries());
    await pass(MINUTE);
    expect(get).toHaveBeenCalledTimes(1);
    const check = deferred();
    get.mockReturnValueOnce(check.promise);
    setHidden(false);
    expect(text(sensitive)).toBeNull();
    await settle();
    expect(get).toHaveBeenCalledTimes(2);
    expect(text(sensitive)).toBeNull();
    expect(screen.getByRole('status').textContent).toContain(CHECKING);
    expect(screen.getByText(stays)).toBeDefined();
    check.resolve(data);
    await settle();
    expect(text(sensitive)).not.toBeNull();
    expect(text(CHECKING)).toBeNull();
  },
);

it.each(screens)(
  '/me/$path stays hidden when the check on return is refused',
  async ({ view, data, sensitive }) => {
    await open(view, data);
    setHidden(true);
    get.mockRejectedValue(denied());
    setHidden(false);
    await settle();
    expect(text('Profile inactive.')).not.toBeNull();
    // Hiding and returning offline cannot turn the refusal back into the record.
    setHidden(true);
    act(() => onlineManager.setOnline(false));
    setHidden(false);
    await settle();
    expect(text('Profile inactive.')).not.toBeNull();
    expect(text(sensitive)).toBeNull();
  },
);

const openVisit = () => open(<MyVisit id="visit" />, visit);

function expectVisitGone(client: QueryClient) {
  for (const value of ['Private client', 'Key under mat', 'Penicillin']) {
    expect(text(value)).toBeNull();
    expect(cached(client)).not.toContain(value);
  }
  expect(screen.queryByRole('button', { name: 'Clock in' })).toBeNull();
}

it.each([
  ['the network drops', network()],
  ['the API fails', new ApiError('INTERNAL', 'Internal server error', null, 500)],
  ['requests are limited', new ApiError('RATE_LIMITED', 'Too many requests', null, 429)],
])('says so when %s on return, and tries again when asked', async (_name, failure) => {
  const client = await openVisit();
  setHidden(true);
  get.mockRejectedValue(failure);
  setHidden(false);
  await settle();
  expect(screen.getByRole('alert').textContent).toContain(UNAVAILABLE);
  expectVisitGone(client);
  const retry = screen.getByRole('button', { name: 'Try again' });
  expect(document.activeElement).toBe(retry);
  const check = deferred();
  get.mockReturnValueOnce(check.promise);
  fireEvent.click(retry);
  await settle();
  expect(screen.getByRole('status').textContent).toContain(CHECKING);
  check.resolve(visit);
  await settle();
  expect(text('Key under mat')).not.toBeNull();
});

it('says so at once when the device is offline on return', async () => {
  const client = await openVisit();
  setHidden(true);
  act(() => onlineManager.setOnline(false));
  setHidden(false);
  await settle();
  expect(screen.getByRole('alert').textContent).toContain(UNAVAILABLE);
  expectVisitGone(client);
});

it('says so when a visit is opened offline', async () => {
  onlineManager.setOnline(false);
  show(<MyVisit id="visit" />);
  await settle();
  expect(screen.getByRole('alert').textContent).toContain(UNAVAILABLE);
});

it('is blank before a hidden page can be frozen', async () => {
  await openVisit();
  // Outside act, React renders on its own schedule. No timer runs here.
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  await Promise.resolve();
  const shown = document.body.textContent;
  vi.unstubAllGlobals();
  expect(shown).not.toContain('Key under mat');
});

it('drops the visit for the back/forward cache without a visibility change', async () => {
  const client = await openVisit();
  act(() => void window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  expectVisitGone(client);
  get.mockRejectedValue(network());
  act(() => void window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await settle();
  expect(screen.getByRole('alert').textContent).toContain(UNAVAILABLE);
  expectVisitGone(client);
});

it('keeps the visit when only the window loses and regains focus', async () => {
  await openVisit();
  act(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
  });
  await settle();
  expect(text('Key under mat')).not.toBeNull();
});

it('expires while the regular checks are paused', async () => {
  const client = await openVisit();
  act(() => focusManager.setFocused(false));
  await pass(5 * MINUTE - 1);
  expect(get).toHaveBeenCalledTimes(1);
  expect(text('Key under mat')).not.toBeNull();
  get.mockRejectedValue(network());
  await pass(1);
  await settle();
  expectVisitGone(client);
});

it('counts the time a device slept, although no timer ran', async () => {
  const client = await openVisit();
  await pass(10 * SECOND);
  get.mockRejectedValue(network());
  vi.setSystemTime(Date.now() + 8 * 60 * MINUTE);
  await pass(SECOND);
  await settle();
  expectVisitGone(client);
});

it('is not given more time by a clock that is set back', async () => {
  const client = await openVisit();
  act(() => onlineManager.setOnline(false));
  await pass(3 * MINUTE);
  vi.setSystemTime(Date.now() - 2 * MINUTE);
  await pass(2 * MINUTE - 1);
  expect(text('Key under mat')).not.toBeNull();
  await pass(1);
  await settle();
  expectVisitGone(client);
});

it('checks again when the clock is set back past the last check', async () => {
  const client = await openVisit();
  act(() => onlineManager.setOnline(false));
  vi.setSystemTime(Date.now() - 60 * MINUTE);
  await pass(SECOND);
  await settle();
  expectVisitGone(client);
});

it('counts from when a check started, not from when it was answered', async () => {
  const check = deferred();
  get.mockReturnValueOnce(check.promise);
  const client = show(<MyVisit id="visit" />);
  await pass(4 * MINUTE);
  check.resolve(visit);
  get.mockRejectedValue(network());
  await pass(MINUTE - 1);
  expect(text('Key under mat')).not.toBeNull();
  await pass(1);
  await settle();
  expectVisitGone(client);
});

it('refuses an answer that took five minutes', async () => {
  const check = deferred();
  get.mockReturnValueOnce(check.promise);
  const client = show(<MyVisit id="visit" />);
  await pass(5 * MINUTE);
  const seen: string[] = [];
  client.getQueryCache().subscribe(() => seen.push(cached(client)));
  check.resolve(visit);
  await settle();
  // Not even for the moment until the age is next looked at.
  expect(seen.join()).not.toContain('Key under mat');
  expectVisitGone(client);
});

it('ignores an answer to a check from before the tab was hidden', async () => {
  const client = await openVisit();
  const old = deferred();
  get.mockReturnValueOnce(old.promise);
  await pass(15 * SECOND);
  setHidden(true);
  get.mockRejectedValueOnce(denied());
  setHidden(false);
  await settle();
  expect(text('Profile inactive.')).not.toBeNull();
  old.resolve(visit);
  await settle();
  expect(text('Profile inactive.')).not.toBeNull();
  expectVisitGone(client);
});

it('ignores an old answer that arrives after a newer denial', async () => {
  const client = await openVisit();
  const old = deferred();
  get.mockReturnValueOnce(old.promise);
  await pass(15 * SECOND);
  // Clocking in is refused, and the check that follows is refused too.
  request.mockRejectedValueOnce(denied());
  get.mockRejectedValueOnce(denied());
  fireEvent.click(screen.getByRole('button', { name: 'Clock in' }));
  await settle();
  old.resolve(visit);
  await settle();
  expect(text('Profile inactive.')).not.toBeNull();
  expectVisitGone(client);
});

it('keeps no second copy of the visit from the answer to clocking in', async () => {
  const client = await openVisit();
  request.mockResolvedValueOnce(visit);
  get.mockResolvedValueOnce(visit);
  fireEvent.click(screen.getByRole('button', { name: 'Clock in' }));
  await settle();
  setHidden(true);
  expectVisitGone(client);
});

const note = () => screen.queryByLabelText<HTMLTextAreaElement>('Note');

async function typeNote(value: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
  fireEvent.change(screen.getByLabelText('Note'), { target: { value } });
  await settle();
}

async function comeBack(answer: unknown) {
  get.mockResolvedValueOnce(answer);
  setHidden(false);
  await settle();
}

it('brings an unsaved note back with the visit, and hides it until then', async () => {
  const client = await openVisit();
  await typeNote('Private observation');
  setHidden(true);
  expect(note()).toBeNull();
  expect(cached(client)).not.toContain('Private observation');
  get.mockRejectedValueOnce(network());
  setHidden(false);
  await settle();
  expect(note()).toBeNull();
  expect(document.body.innerHTML).not.toContain('Private observation');
  get.mockResolvedValueOnce(visit);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await settle();
  expect(note()?.value).toBe('Private observation');
});

it('brings an unsaved note back after the visit expired', async () => {
  await openVisit();
  await typeNote('Private observation');
  act(() => onlineManager.setOnline(false));
  await pass(5 * MINUTE);
  expect(note()).toBeNull();
  get.mockResolvedValueOnce(visit);
  act(() => onlineManager.setOnline(true));
  await settle();
  expect(note()?.value).toBe('Private observation');
});

it('drops an unsaved note for good once access is refused', async () => {
  await openVisit();
  await typeNote('Private observation');
  setHidden(true);
  get.mockRejectedValueOnce(denied());
  setHidden(false);
  await settle();
  get.mockResolvedValueOnce(visit);
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  await settle();
  expect(text('Key under mat')).not.toBeNull();
  expect(note()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
  expect(note()?.value).toBe('');
});

it('does not bring back a note that was cancelled, or another visit’s note', async () => {
  await openVisit();
  await typeNote('Private observation');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  setHidden(true);
  await comeBack(visit);
  expect(note()).toBeNull();
  await typeNote('Private observation');
  cleanup();
  await open(<MyVisit id="other" />, { ...visit, id: 'other' });
  expect(note()).toBeNull();
});

it('does not offer a note again while it is being saved', async () => {
  const success = vi.spyOn(toast, 'success');
  await openVisit();
  await typeNote('Private observation');
  const save = deferred();
  request.mockReturnValueOnce(save.promise);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await settle();
  setHidden(true);
  await comeBack(visit);
  expect(note()).toBeNull();
  get.mockResolvedValue(visit);
  save.resolve(visit);
  await settle();
  expect(success).toHaveBeenCalledWith('Note added');
  expect(note()).toBeNull();
});

it('keeps a note whose save failed behind a hidden tab, and says so', async () => {
  const error = vi.spyOn(toast, 'error');
  await openVisit();
  await typeNote('Private observation');
  const save = deferred();
  request.mockReturnValueOnce(save.promise);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await settle();
  setHidden(true);
  save.reject(network());
  await settle();
  expect(error).toHaveBeenCalledWith('Not saved. Could not reach the server');
  await comeBack(visit);
  expect(note()?.value).toBe('Private observation');
});

it('a save that fails after a denial cannot put its note back', async () => {
  await openVisit();
  await typeNote('Private observation');
  const save = deferred();
  request.mockReturnValueOnce(save.promise);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await settle();
  setHidden(true);
  get.mockRejectedValueOnce(denied());
  setHidden(false);
  await settle();
  get.mockResolvedValue(visit);
  save.reject(network());
  await settle();
  expect(text('Key under mat')).not.toBeNull();
  expect(note()).toBeNull();
});

it('brings back unsaved time off', async () => {
  await open(<MyTimeOff />, []);
  fireEvent.click(screen.getByRole('button', { name: 'Request time off' }));
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Private reason' } });
  setHidden(true);
  expect(document.body.innerHTML).not.toContain('Private reason');
  await comeBack([]);
  expect(screen.getByLabelText<HTMLInputElement>('Reason').value).toBe('Private reason');
});

const from = () => screen.getByLabelText<HTMLInputElement>('From 1').value;

it('brings back an availability edit, unless the office changed it meanwhile', async () => {
  await open(<MyAvailability />, saved);
  fireEvent.change(screen.getByLabelText('From 1'), { target: { value: '07:30' } });
  setHidden(true);
  await comeBack(saved);
  expect(from()).toBe('07:30');
  setHidden(true);
  await comeBack({ ...saved, version: 2 });
  expect(from()).toBe('09:00');
});

it('keeps no availability after expiry when nothing was edited', async () => {
  await open(<MyAvailability />, saved);
  setHidden(true);
  await comeBack({ ...saved, weekly: [{ weekday: 1, startMinute: 600, endMinute: 1020 }] });
  expect(from()).toBe('10:00');
});
