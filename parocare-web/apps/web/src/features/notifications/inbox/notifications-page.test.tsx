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

import { NotificationsPage } from './notifications-page';

const { get, getPage, post } = vi.hoisted(() => ({
  get: vi.fn(),
  getPage: vi.fn(),
  post: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({ api: { get, getPage, post } }));

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const CHECKING = 'Checking your access…';
const UNAVAILABLE = 'We can’t confirm your access right now';

let hidden = false;
/** What the server would answer now. */
let server: { notices: Notice[]; followUps: object[] };
let failure: { inbox?: unknown; followUps?: unknown };

const notice = (id: string, title: string, body: string, link: string | null) => ({
  id,
  category: 'verification',
  title,
  body,
  link,
  createdAt: '2026-12-30T10:00:00Z',
  readAt: null as string | null,
});
type Notice = ReturnType<typeof notice>;

/** One of each kind of sensitive content that notices carry. */
const corrected = () =>
  notice(
    'corrected',
    'Visit times corrected',
    'The office recorded your visit on 2026-12-29 as 08:10 to 09:05. Reason: Margaret Chen fell',
    '/my/visits/private-visit',
  );
const accepted = () =>
  notice('offer', 'Offer accepted', 'Sam Rivera accepted 2026-12-31, 09:00–10:00.', '/coverage/v2');
const followUp = {
  id: 'follow-up',
  kind: 'identity.invitation',
  recipientName: 'Priya Private',
  recipientEmail: 'priya@private.test',
  attempts: 5,
  lastAttemptAt: '2026-12-30T10:00:00Z',
};
const SENSITIVE = [
  'Margaret Chen',
  '2026-12-29',
  'Visit times corrected',
  'private-visit',
  'Sam Rivera',
  'Priya Private',
  'priya@private.test',
];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-30T12:00:00Z') });
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
    hidden ? 'hidden' : 'visible',
  );
  server = { notices: [corrected(), accepted()], followUps: [followUp] };
  failure = {};
  get.mockImplementation(async () => ({
    unread: server.notices.filter((item) => !item.readAt).length,
  }));
  getPage.mockImplementation(
    async (path: string, { query }: { query: { page: number; pageSize: number } }) => {
      const isInbox = path === '/api/v1/notifications';
      const error = isInbox ? failure.inbox : failure.followUps;
      if (error) throw error;
      const all: object[] = isInbox ? server.notices : server.followUps;
      const start = (query.page - 1) * query.pageSize;
      return {
        items: all.slice(start, start + query.pageSize),
        pagination: { ...query, totalItems: all.length },
      };
    },
  );
  post.mockImplementation(async (path: string) => {
    server.notices = server.notices.map((item) =>
      path.endsWith('/read-all') || path.endsWith(`/${item.id}/read`)
        ? { ...item, readAt: '2026-12-30T12:00:00Z' }
        : item,
    );
    if (path.includes('/follow-ups/')) server.followUps = [];
  });
});

afterEach(() => {
  cleanup();
  for (const mock of [get, getPage, post]) mock.mockReset();
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const settle = () => pass(1);
const setOnline = (value: boolean) => act(() => onlineManager.setOnline(value));

const all = [...Object.values(Permission.notifications).flatMap((group) => Object.values(group))];

/** Opens the page exactly now, so ages below are counted from its first check. */
async function open(permissions: string[] = all) {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'person',
    name: 'Person',
    email: 'person@example.test',
    permissions,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={client}>
        <NotificationsPage />
      </QueryClientProvider>
    </SessionProvider>,
  );
  await pass(0);
  return client;
}

function setHidden(value: boolean) {
  hidden = value;
  act(() => {
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  });
}

const page = () => document.body.innerHTML;
const cached = (client: QueryClient) =>
  JSON.stringify([
    ...client
      .getQueryCache()
      .getAll()
      .map((query) => query.state),
    ...client
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
  ]);

function expectShown() {
  for (const value of SENSITIVE) expect(page()).toContain(value);
}

/** Neither on the page, link addresses and labels included, nor in the cache. */
function expectGone(client: QueryClient) {
  for (const value of SENSITIVE) {
    expect(page()).not.toContain(value);
    expect(cached(client)).not.toContain(value);
  }
  expect(screen.getByRole('heading', { name: 'Notifications' })).toBeDefined();
}

const inboxCalls = () =>
  getPage.mock.calls.filter(([path]) => path === '/api/v1/notifications').length;

const network = () => new ApiError('NETWORK_ERROR', 'Could not reach the server');

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => (resolve = yes));
  return { promise, resolve };
}

it('distinguishes failed schedule changes by the original visit times', async () => {
  const ranges = ['09:00–11:00', '14:00–16:00'];
  server.followUps = ranges.map((range, index) => ({
    ...followUp,
    id: 'change-' + index,
    kind: 'notifications.scheduleChange',
    scheduleDetails: 'Priya — removed 2026-12-29, ' + range,
  }));
  await open();
  for (const range of ranges)
    expect(screen.getByText('Priya — removed 2026-12-29, ' + range)).toBeDefined();
});

it('stays while checks keep succeeding, however long that is', async () => {
  await open();
  for (let minute = 0; minute < 12; minute += 1) {
    await pass(MINUTE);
    expectShown();
  }
  // The first check, then one every 30 seconds.
  expect(inboxCalls()).toBe(25);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('stays for 4:59 of failed checks, goes at 5:00 and returns after a good one', async () => {
  const client = await open();
  failure = { inbox: network(), followUps: network() };
  await pass(5 * MINUTE - 1);
  expectShown();
  await pass(2);
  expectGone(client);
  // One message, not one for each list.
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('alert').textContent).toContain(UNAVAILABLE);
  expect(screen.getByRole('alert').textContent).toContain('Your notifications are hidden');
  expect(screen.getByRole('button', { name: 'Mark all read' })).toBeDefined();
  failure = {};
  await pass(30 * SECOND);
  expectShown();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('does not outlive five minutes offline, and recovers by itself after reconnecting', async () => {
  const client = await open();
  setOnline(false);
  await pass(5 * MINUTE - 1);
  expectShown();
  await pass(2);
  expectGone(client);
  expect(screen.getByRole('alert').textContent).toContain(UNAVAILABLE);
  const calls = getPage.mock.calls.length;
  await pass(8 * 60 * MINUTE);
  expectGone(client);
  expect(getPage).toHaveBeenCalledTimes(calls);
  setOnline(true);
  await settle();
  expectShown();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('says so when it is opened offline', async () => {
  onlineManager.setOnline(false);
  await open();
  await settle();
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('alert').textContent).toContain(UNAVAILABLE);
});

it('goes when the tab hides and returns only after a new check', async () => {
  const client = await open();
  setHidden(true);
  expectGone(client);
  await pass(MINUTE);
  expect(inboxCalls()).toBe(1);

  const gate = deferred<void>();
  const answer = getPage.getMockImplementation()!;
  getPage.mockImplementation(async (...args: unknown[]) => {
    await gate.promise;
    return answer(...args);
  });
  setHidden(false);
  await settle();
  expect(inboxCalls()).toBe(2);
  expectGone(client);
  expect(screen.getByRole('status').textContent).toContain(CHECKING);
  gate.resolve();
  await settle();
  expectShown();
  expect(page()).not.toContain(CHECKING);
});

it('stays hidden when the check on return is refused', async () => {
  const client = await open();
  setHidden(true);
  const refused = new ApiError('FORBIDDEN', 'Not allowed', null, 403);
  failure = { inbox: refused, followUps: refused };
  setHidden(false);
  await settle();
  expectGone(client);
  // Going offline afterwards cannot bring it back.
  setOnline(false);
  setHidden(true);
  setHidden(false);
  await settle();
  expectGone(client);
});

const many = () =>
  Array.from({ length: 21 }, (_, index) =>
    notice(
      `n${index}`,
      `Notice ${index}`,
      index < 20 ? `First page ${index}` : 'Second page',
      null,
    ),
  );
const next = () => screen.getByRole('button', { name: 'Next' });

it('keeps the page before on screen while the next one loads', async () => {
  server = { notices: many(), followUps: [] };
  await open();
  const gate = deferred<void>();
  const answer = getPage.getMockImplementation()!;
  getPage.mockImplementationOnce(async (...args: unknown[]) => {
    await gate.promise;
    return answer(...args);
  });
  fireEvent.click(next());
  await settle();
  expect(page()).toContain('First page 3');
  gate.resolve();
  await settle();
  expect(page()).toContain('Second page');
  expect(page()).not.toContain('First page 3');
});

it.each([
  ['after five minutes', () => pass(5 * MINUTE)],
  [
    'on return to the tab',
    async () => {
      setHidden(true);
      setHidden(false);
      await settle();
    },
  ],
])('does not keep the page before %s while the next one cannot load', async (_name, later) => {
  server = { notices: many(), followUps: [] };
  await open();
  setOnline(false);
  fireEvent.click(next());
  await settle();
  expect(page()).toContain('First page 3');
  await later();
  await settle();
  expect(page()).not.toContain('First page');
  expect(screen.getByRole('alert').textContent).toContain(UNAVAILABLE);
  setOnline(true);
  await settle();
  // Back on the page that was asked for.
  expect(page()).toContain('Second page');
});

const markRead = () => screen.queryByRole('button', { name: 'Mark read: Visit times corrected' });

it('marks one notice read, and the others stay new', async () => {
  await open();
  fireEvent.click(markRead()!);
  await settle();
  expect(post).toHaveBeenCalledExactlyOnceWith('/api/v1/notifications/corrected/read');
  expect(markRead()).toBeNull();
  expect(screen.getByRole('button', { name: 'Mark read: Offer accepted' })).toBeDefined();
});

it('sends a notice marked read offline once, though the list was hidden meanwhile', async () => {
  const client = await open();
  setOnline(false);
  fireEvent.click(markRead()!);
  await pass(6 * MINUTE);
  expectGone(client);
  setHidden(true);
  await pass(MINUTE);
  setHidden(false);
  await settle();
  expect(post).not.toHaveBeenCalled();
  setOnline(true);
  await settle();
  await settle();
  expect(post).toHaveBeenCalledExactlyOnceWith('/api/v1/notifications/corrected/read');
  expectShown();
  expect(markRead()).toBeNull();
});

it('reports a follow-up that finishes while the tab is hidden', async () => {
  const success = vi.spyOn(toast, 'success');
  await open();
  const gate = deferred<void>();
  const answer = post.getMockImplementation()!;
  post.mockImplementationOnce(async (...args: unknown[]) => {
    await gate.promise;
    return answer(...args);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Followed up' }));
  await settle();
  setHidden(true);
  gate.resolve();
  await settle();
  expect(success).toHaveBeenCalledExactlyOnceWith('Marked as followed up');
  // It would normally reload both lists, which has to wait for the return.
  expect(getPage).toHaveBeenCalledTimes(2);
  setHidden(false);
  await settle();
  expect(page()).toContain('Margaret Chen');
  expect(page()).not.toContain('Priya Private');
});

it('hides only the follow-ups when only they cannot be checked', async () => {
  await open();
  failure = { followUps: network() };
  await pass(5 * MINUTE + 1);
  expect(page()).toContain('Margaret Chen');
  expect(page()).not.toContain('Priya Private');
  expect(screen.getByRole('alert').textContent).toContain('Your follow-ups are hidden');
});

it('says so for someone who sees follow-ups but no inbox', async () => {
  const { read } = Permission.notifications.deliveries;
  await open([read]);
  expect(page()).toContain('Priya Private');
  setOnline(false);
  setHidden(true);
  setHidden(false);
  await settle();
  expect(page()).not.toContain('Priya Private');
  expect(screen.getByRole('alert').textContent).toContain('Your follow-ups are hidden');
});
