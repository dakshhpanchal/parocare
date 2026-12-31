// @vitest-environment jsdom
import { ApiError } from '@parocare/api';
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { AvailabilityTab } from './availability-tab';
import { CaregiverDetail } from './caregiver-detail';
import { CaregiverList } from './caregiver-list';
import { CredentialsTab } from './credentials-tab';
import { TimeOffInbox } from './time-off';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function show(view: ReactNode, permissions: string[]) {
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'office',
    name: 'Office',
    email: 'office@example.test',
    permissions,
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        {view}
      </QueryClientProvider>
    </SessionProvider>,
  );
  return userEvent.setup();
}

/** Answers by path. A function is called each time, so an answer can change or fail. */
function answers(paths: Record<string, unknown>) {
  api.get.mockImplementation(async (path: string) => {
    const found = Object.entries(paths).find(([end]) => path.endsWith(end))?.[1];
    return typeof found === 'function' ? (found as () => unknown)() : found;
  });
}

const caregivers = Permission.caregivers;
const request = {
  id: 'off',
  version: 3,
  caregiverId: 'asha',
  caregiverName: 'Asha Patel',
  startsOn: '2026-02-13',
  endsOn: '2026-02-14',
  reason: null,
  status: 'pending',
  decisionReason: null,
  decidedBy: null,
  decidedAt: null,
};
const visit = (id: string, clientName: string) => ({
  visitId: id,
  date: '2026-02-13',
  startMinute: 540,
  clientName,
});
const mayApprove = [caregivers.timeOff.read, caregivers.timeOff.approve];
const approve = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Approve time off' });

async function openApproval() {
  const user = show(<TimeOffInbox />, mayApprove);
  await user.click(await screen.findByRole('button', { name: 'Approve' }));
  return { user, dialog: await screen.findByRole('dialog', { name: 'Approve time off' }) };
}

it('approves only after the affected visits were shown, with their token', async () => {
  answers({
    '/impact': { visits: [visit('v1', 'Margaret Chen')], token: 'first' },
    'status=pending': [request],
  });
  api.request.mockResolvedValue({});
  const { user, dialog } = await openApproval();
  expect(api.request).not.toHaveBeenCalled();
  expect(await within(dialog).findByText('1 visit will need cover')).toBeDefined();
  expect(within(dialog).getByText(/09:00 · Margaret Chen/)).toBeDefined();
  await user.click(approve());
  expect(api.request).toHaveBeenCalledExactlyOnceWith('/api/v1/time-off/off/decision', {
    method: 'POST',
    body: { decision: 'approved', confirmed: 'first', version: 3 },
  });
});

it('cannot approve while the impact is being checked', async () => {
  answers({ '/impact': () => new Promise(() => undefined), 'status=pending': [request] });
  const { dialog } = await openApproval();
  expect(within(dialog).getByText('Checking which visits this affects…')).toBeDefined();
  expect(approve().disabled).toBe(true);
});

it('cannot approve while the impact is unknown, until a new check succeeds', async () => {
  let works = false;
  answers({
    '/impact': () => {
      if (!works) throw new ApiError('NETWORK_ERROR', 'Could not reach the server');
      return { visits: [], token: 'none' };
    },
    'status=pending': [request],
  });
  const { user, dialog } = await openApproval();
  expect(await within(dialog).findByText(/could not be checked/)).toBeDefined();
  expect(approve().disabled).toBe(true);
  works = true;
  await user.click(within(dialog).getByRole('button', { name: 'Check again' }));
  expect(await within(dialog).findByText('No visits are scheduled on these days.')).toBeDefined();
  expect(approve().disabled).toBe(false);
});

it('shows the new list after a stale approval and approves that one', async () => {
  let impact = { visits: [visit('v1', 'Margaret Chen')], token: 'first' };
  answers({ '/impact': () => impact, 'status=pending': [request] });
  const { user, dialog } = await openApproval();
  await within(dialog).findByText(/Margaret Chen/);
  impact = { visits: [visit('v1', 'Margaret Chen'), visit('v2', 'James Wong')], token: 'second' };
  api.request.mockRejectedValueOnce(
    new ApiError('TIME_OFF_IMPACT_CHANGED', 'The visits this affects have changed', null, 409),
  );
  await user.click(approve());
  expect(await within(dialog).findByText('2 visits will need cover')).toBeDefined();
  expect(within(dialog).getByText('The visits this affects have changed')).toBeDefined();
  api.request.mockResolvedValueOnce({});
  await user.click(approve());
  expect(api.request).toHaveBeenLastCalledWith(
    '/api/v1/time-off/off/decision',
    expect.objectContaining({ body: { decision: 'approved', confirmed: 'second', version: 3 } }),
  );
});

const person = {
  id: 'asha',
  version: 1,
  name: 'Asha Patel',
  email: null,
  phone: null,
  status: 'active',
  userId: null as string | null,
  skills: ['lifting', 'Old skill'],
  preferredWeeklyMinutes: null,
  serviceAreas: [],
  workPreferences: null,
  gender: null,
  petAllergy: false,
  smokeFreeOnly: false,
  areaIds: [],
};

it('asks for the contact details a saved profile lacks, and keeps its skills', async () => {
  answers({ '/skills': [{ name: 'Dementia care' }, { name: 'Lifting' }], '/asha': person });
  api.request.mockResolvedValue({});
  const user = show(<CaregiverDetail id="asha" />, [
    caregivers.profiles.read,
    caregivers.profiles.update,
  ]);
  await user.click(await screen.findByRole('button', { name: 'Edit profile' }));
  const form = await screen.findByRole('dialog', { name: 'Edit profile' });
  expect(within(form).getByText(/has no phone number/)).toBeDefined();
  await user.click(within(form).getByRole('button', { name: 'Save' }));
  expect(await within(form).findByText('Enter a phone number')).toBeDefined();
  await user.type(within(form).getByLabelText('Phone (required)'), 'n/a');
  expect(await within(form).findByText(/at least 7 digits/)).toBeDefined();
  await user.type(within(form).getByLabelText('Phone (required)'), ' 604-555-0100');
  expect(within(form).getByLabelText<HTMLInputElement>('Lifting').checked).toBe(true);
  expect(within(form).getByLabelText<HTMLInputElement>('Old skill').checked).toBe(true);
  await user.click(within(form).getByLabelText('Dementia care'));
  await user.click(within(form).getByRole('button', { name: 'Save' }));
  const [, sent] = api.request.mock.calls[0] as [string, { body: { skills: string[] } }];
  expect(sent.body.skills).toEqual(['Lifting', 'Old skill', 'Dementia care']);
});

it('makes someone inactive without the contact details their profile lacks', async () => {
  answers({ '/skills': [], '/asha': { ...person, userId: 'account', skills: [] } });
  api.request.mockResolvedValue({});
  const user = show(<CaregiverDetail id="asha" />, [
    caregivers.profiles.read,
    caregivers.profiles.update,
  ]);
  await user.click(await screen.findByRole('button', { name: 'Edit profile' }));
  const form = within(await screen.findByRole('dialog', { name: 'Edit profile' }));
  await user.selectOptions(form.getByLabelText('Status'), 'on_leave');
  await user.click(form.getByRole('button', { name: 'Save' }));
  expect(await form.findByText('Enter a phone number')).toBeDefined();
  expect(form.getByText(/Enter an email/)).toBeDefined();
  expect(api.request).not.toHaveBeenCalled();

  await user.selectOptions(form.getByLabelText('Status'), 'inactive');
  await user.click(form.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(api.request).toHaveBeenCalledOnce());
  const [, sent] = api.request.mock.calls[0] as [string, { body: object }];
  expect(sent.body).toMatchObject({ status: 'inactive', phone: null, email: null, version: 1 });
});

it('needs an email for someone who signs in', async () => {
  answers({ '/skills': [], '/asha': { ...person, phone: '604-555-0100', userId: 'account' } });
  const user = show(<CaregiverDetail id="asha" />, [
    caregivers.profiles.read,
    caregivers.profiles.update,
  ]);
  await user.click(await screen.findByRole('button', { name: 'Edit profile' }));
  await user.click(await screen.findByRole('button', { name: 'Save' }));
  expect(await screen.findByText(/Enter an email/)).toBeDefined();
  expect(api.request).not.toHaveBeenCalled();
});

it.each([
  [[], []],
  [
    [caregivers.engagements.read, caregivers.credentials.read],
    ['Works as', 'Credentials'],
  ],
])('offers only the filters a person may use: %j', async (extra, labels) => {
  answers({ '': [] });
  api.getPage.mockResolvedValue({
    items: [],
    pagination: { page: 1, pageSize: 20, totalItems: 0 },
  });
  const user = show(<CaregiverList />, [caregivers.profiles.read, ...extra]);
  await screen.findByText('No caregivers found');
  expect(
    ['Works as', 'Credentials'].filter((label) => screen.queryByLabelText(label) !== null),
  ).toEqual(labels);
  if (labels.length > 0) {
    await user.selectOptions(screen.getByLabelText('Works as'), 'contractor');
    await user.selectOptions(screen.getByLabelText('Credentials'), 'notYetValid');
    expect(api.getPage).toHaveBeenLastCalledWith(
      '/api/v1/caregivers',
      expect.objectContaining({
        query: expect.objectContaining({ engagement: 'contractor', credentials: 'notYetValid' }),
      }),
    );
  } else {
    const [, { query }] = api.getPage.mock.calls[0] as [string, { query: object }];
    expect(query).not.toHaveProperty('credentials');
    expect(query).not.toHaveProperty('engagement');
  }
});

it('offers all day, names midnight, and says which row is wrong', async () => {
  answers({
    '/availability': {
      version: 1,
      weekly: [
        { weekday: 1, startMinute: 0, endMinute: 1440 },
        { weekday: 2, startMinute: 1320, endMinute: 1440 },
      ],
      exceptions: [],
    },
  });
  api.request.mockResolvedValue({});
  const user = show(<AvailabilityTab caregiverId="asha" />, [
    caregivers.availability.read,
    caregivers.availability.update,
  ]);
  const monday = within(await screen.findByRole('group', { name: 'Weekly row 1, Monday' }));
  expect(monday.getByLabelText<HTMLInputElement>('All day').checked).toBe(true);
  expect(monday.queryByLabelText('From')).toBeNull();
  const tuesday = within(screen.getByRole('group', { name: 'Weekly row 2, Tuesday' }));
  expect(tuesday.getByText('Midnight, at the end of the day')).toBeDefined();
  await user.clear(tuesday.getByLabelText('Until'));
  await user.click(screen.getByRole('button', { name: 'Save availability' }));
  expect(await screen.findByText('Weekly row 2, Tuesday: enter the end time.')).toBeDefined();
  expect(api.request).not.toHaveBeenCalled();
  await user.click(tuesday.getByLabelText('All day'));
  await user.click(screen.getByRole('button', { name: 'Save availability' }));
  expect(api.request).toHaveBeenCalledExactlyOnceWith('/api/v1/caregivers/asha/availability', {
    method: 'PUT',
    body: {
      weekly: [
        { weekday: 1, startMinute: 0, endMinute: 1440 },
        { weekday: 2, startMinute: 0, endMinute: 1440 },
      ],
      exceptions: [],
      version: 1,
    },
  });
});

it('shows who verified a credential, and the dates a renewal replaced', async () => {
  const details = {
    typeName: 'CPR',
    reference: 'A1',
    issuedOn: null,
    expiresOn: '2026-01-01',
    verifiedBy: 'Sam Lee',
    verifiedAt: '2025-06-01T12:00:00.000Z',
  };
  answers({
    '/credentials/history': [
      {
        id: 'h',
        credentialId: 'c',
        typeName: 'CPR',
        event: 'changed',
        before: details,
        after: { ...details, expiresOn: '2027-01-01', verifiedBy: null, verifiedAt: null },
        changedAt: '2026-01-02T12:00:00.000Z',
        changedBy: 'Office',
      },
    ],
    '/credentials': [
      { ...details, id: 'c', version: 4, credentialTypeId: 't', status: 'valid', verified: true },
    ],
    '/credential-types': [{ id: 't', name: 'CPR', mandatory: false, version: 1 }],
  });
  api.request.mockResolvedValue({});
  const user = show(<CredentialsTab caregiverId="asha" />, [
    caregivers.credentials.read,
    caregivers.credentials.update,
  ]);
  expect(await screen.findByText(/^Sam Lee · /)).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Remove verification of CPR' }));
  expect(api.request).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/caregivers/asha/credentials/c/verification',
    { method: 'POST', body: { verified: false, version: 4 } },
  );
  await user.click(screen.getByRole('button', { name: 'History' }));
  expect(await screen.findByText('Expires: Jan 1, 2026 → Jan 1, 2027')).toBeDefined();
  expect(screen.getByText(/^Verified: Sam Lee · .* → Not verified$/)).toBeDefined();
  expect(screen.queryByText(/^Number:/)).toBeNull();
});
