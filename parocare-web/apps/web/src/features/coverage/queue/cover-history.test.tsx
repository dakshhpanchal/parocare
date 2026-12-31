// @vitest-environment jsdom
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CoverVisit } from './cover-visit';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));

const visit = {
  id: 'visit',
  date: '2027-01-10',
  startMinute: 540,
  endMinute: 600,
  status: 'scheduled',
  priority: 'EP1',
  clientName: 'Margaret Chen',
  caregiverId: null,
  caregiverName: null,
  address: '1412 Oak Street',
  service: 'Personal care',
  moveNote: null,
  problems: [],
  version: 7,
};
const person = (name: string, offer: unknown) => ({
  caregiverId: name,
  name,
  phone: null,
  engagement: 'contractor',
  outcome: 'eligible',
  reasons: [],
  concerns: [],
  weeklyMinutesBefore: 0,
  weeklyMinutesAfter: 60,
  preferredWeeklyMinutes: null,
  sameDay: [],
  canSignIn: true,
  areas: [],
  travelMinutes: null,
  travelFrom: null,
  offer,
});
const offer = (status: string) => ({
  status,
  deadlineText: '2027-01-05 12:00',
  respondedText: status === 'pending' ? null : '2027-01-04 09:00',
});
const callOff = {
  id: 'call-off',
  version: 2,
  caregiverName: 'Asha',
  reason: 'Sick',
  receivedText: '2027-01-04 07:10',
  recordedText: '2027-01-04 08:30',
  recordedBy: 'Alex Owner',
  correctedText: null,
  correctedBy: null,
  correctionReason: null,
};

let answers: Record<string, unknown>;
beforeEach(() => {
  answers = {
    suggestions: { visit, suggestions: [], defaultDeadlineMinutes: 240, owner: null },
    offers: [],
    'call-offs': [],
    staff: [
      { id: 'office', name: 'Office' },
      { id: 'sam', name: 'Sam' },
    ],
  };
  api.get.mockImplementation(async (path: string) => answers[path.split('/').at(-1) as string]);
  api.request.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

async function show() {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'office',
    name: 'Office',
    email: 'office@example.test',
    permissions: [
      ...Object.values(Permission.coverage.callOffs),
      ...Object.values(Permission.coverage.offers),
      Permission.coverage.suggestions.read,
      Permission.scheduling.visits.update,
      Permission.scheduling.assignments.assign,
    ],
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <CoverVisit id="visit" />
      </QueryClientProvider>
    </SessionProvider>,
  );
  await screen.findByRole('heading', { name: 'Cover visit' });
  return userEvent.setup();
}
const sent = () => api.request.mock.calls.map(([path, options]) => [path, options.body]);

it.each([
  ['pending', 'Offer: waiting', false],
  ['accepted', 'Offer: accepted', false],
  ['declined', 'Offer: declined', true],
  ['expired', 'Offer: no response', true],
  ['ended', 'Offer: ended', true],
])('shows an offer that is %s, and offers to send another: %s, %s', async (status, text, again) => {
  answers.suggestions = {
    ...(answers.suggestions as object),
    suggestions: [person('Priya', offer(status)), person('Ben', null)],
  };
  await show();
  expect(screen.getByText(text)).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Send offer to Priya' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Send another offer to Priya' }) !== null).toBe(
    again,
  );
  expect(screen.getByRole('button', { name: 'Send offer to Ben' })).toBeDefined();
});

it('R7 sends the reviewed version, refreshes stale details and binds a new offer to them', async () => {
  const suggestions = [
    { ...person('Asha', null), engagement: 'employee' },
    person('Priya', null),
    { ...person('Lee', null), canSignIn: false },
  ];
  answers.suggestions = { ...(answers.suggestions as object), suggestions };
  const user = await show();
  expect(screen.queryByRole('button', { name: 'Send offer to Lee' })).toBeNull();
  answers.suggestions = {
    ...(answers.suggestions as object),
    visit: { ...visit, version: 8, service: 'Meals' },
  };
  api.request.mockRejectedValueOnce(new Error('Visit changed'));
  await user.click(screen.getByRole('button', { name: 'Assign Asha' }));
  expect(sent()[0]?.[1]).toMatchObject({ version: 7, caregiverId: 'Asha' });
  expect(await screen.findByText('Meals')).toBeDefined();
  expect(screen.getByText(/Review the updated details/)).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Send offer to Priya' }));
  await user.click(
    within(await screen.findByRole('dialog')).getByRole('button', { name: 'Send offer' }),
  );
  await waitFor(() => expect(sent()[1]?.[1]).toMatchObject({ version: 8, caregiverId: 'Priya' }));
});

it('shows when the call came in apart from when it was entered, and corrects a mistake', async () => {
  answers['call-offs'] = [
    callOff,
    {
      ...callOff,
      id: 'older',
      caregiverName: 'Ben',
      receivedText: null,
      correctedText: '2027-01-04 09:00',
      correctedBy: 'Alex Owner',
      correctionReason: 'Wrong Ben',
    },
  ];
  const user = await show();
  const list = within(await screen.findByRole('region', { name: 'Call-offs' }));
  expect(
    list.getByText('Call received 4 Jan 2027, 7:10 AM · Entered 4 Jan 2027, 8:30 AM by Alex Owner'),
  ).toBeDefined();
  expect(list.getByText(/Time of the call wasn’t recorded/)).toBeDefined();
  expect(list.getByText(/Corrected 4 Jan 2027, 9:00 AM by Alex Owner: Wrong Ben/)).toBeDefined();
  expect(list.queryByRole('button', { name: 'Correct call-off by Ben' })).toBeNull();
  await user.click(list.getByRole('button', { name: 'Correct call-off by Asha' }));
  const form = within(screen.getByRole('dialog', { name: 'Correct call-off' }));
  await user.type(form.getByLabelText('What was wrong'), 'It was Ben');
  await user.click(form.getByRole('button', { name: 'Correct call-off' }));
  await waitFor(() =>
    expect(sent()).toEqual([
      ['/api/v1/coverage/call-offs/call-off/correction', { reason: 'It was Ben', version: 2 }],
    ]),
  );
});

it('names who is finding cover, and hands it over', async () => {
  const user = await show();
  expect(screen.getByText('Nobody is responsible for finding cover')).toBeDefined();
  await user.click(await screen.findByRole('button', { name: 'Choose someone' }));
  const form = within(screen.getByRole('dialog', { name: 'Who is finding cover?' }));
  // Taking it on is the likely choice.
  expect((form.getByLabelText('Responsible') as HTMLSelectElement).value).toBe('office');
  await user.selectOptions(form.getByLabelText('Responsible'), 'sam');
  await user.click(form.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(sent()).toEqual([
      ['/api/v1/coverage/visits/visit/owner', { userId: 'sam', version: 7 }],
    ]),
  );
  cleanup();
  answers.suggestions = {
    ...(answers.suggestions as object),
    owner: { id: 'sam', name: 'Sam' },
  };
  await show();
  expect(screen.getByText('Sam is finding cover')).toBeDefined();
});

it('moves a visit overnight only when "Ends next day" is ticked', async () => {
  const user = await show();
  await user.click(screen.getByRole('button', { name: 'Move to another day' }));
  const form = within(screen.getByRole('dialog', { name: 'Move to another day' }));
  await user.type(form.getByLabelText('What the family agreed'), 'Amy agreed');
  fireEvent.change(form.getByLabelText('Start'), { target: { value: '22:00' } });
  fireEvent.change(form.getByLabelText('End'), { target: { value: '06:00' } });
  await user.click(form.getByRole('button', { name: 'Move visit' }));
  expect(await form.findByText(/The end is before the start/)).toBeDefined();
  expect(sent()).toEqual([]);
  await user.click(form.getByLabelText('Ends next day'));
  expect(form.getByText('10:00 PM to 6:00 AM the next day, 8 hours')).toBeDefined();
  await user.click(form.getByRole('button', { name: 'Move visit' }));
  await waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0]?.[1]).toMatchObject({ startMinute: 1320, endMinute: 1800 });
});

it('shows the reassigned owner and escalation, and requires a named handover after publishing', async () => {
  answers.suggestions = {
    ...(answers.suggestions as object),
    visit: { ...visit, published: true, escalated: true },
    owner: { id: 'sam', name: 'Sam' },
  };
  const user = await show();
  expect(screen.getByText('Sam is finding cover')).toBeDefined();
  expect(screen.getByText('Escalated')).toBeDefined();
  await user.click(await screen.findByRole('button', { name: 'Hand over' }));
  expect(screen.queryByRole('option', { name: 'Nobody' })).toBeNull();
  await user.selectOptions(screen.getByLabelText('Responsible'), 'office');
  answers.suggestions = {
    ...(answers.suggestions as object),
    owner: { id: 'office', name: 'Office' },
  };
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Office is finding cover')).toBeDefined();
  expect(screen.getByText('Escalated')).toBeDefined();
});

it.each([true, false])(
  'only lets employees cover a started visit before its end (ended %s)',
  async (ended) => {
    answers.suggestions = {
      ...(answers.suggestions as object),
      visit: { ...visit, started: true, ended },
      suggestions: [{ ...person('Asha', null), engagement: 'employee' }, person('Priya', null)],
    };
    await show();
    expect(Boolean(screen.queryByRole('button', { name: 'Assign Asha' }))).toBe(!ended);
    expect(screen.queryByRole('button', { name: 'Send offer to Priya' })).toBeNull();
    expect(Boolean(screen.queryByText(/This visit has ended/))).toBe(ended);
  },
);
