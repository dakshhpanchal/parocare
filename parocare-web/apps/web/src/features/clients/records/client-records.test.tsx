// @vitest-environment jsdom
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ClientDetail } from './client-detail';
import { ContactsTab } from './contacts-tab';
import { newClientBody, newClientSchema, newClientValues } from './forms';
import type { Client } from './model';
import { StatusDialog } from './status-dialog';
import { VisitsTab } from './visits-tab';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const client: Client = {
  id: 'client',
  version: 3,
  name: 'Margaret Chen',
  preferredName: null,
  dateOfBirth: null,
  serviceNotes: null,
  allergies: null,
  medicalNotes: null,
  carePlan: null,
  status: 'active',
  expectedReturnOn: null,
  missing: [],
};

function show(screenful: ReactNode) {
  api.request.mockResolvedValue({});
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'office',
    name: 'Office',
    email: 'office@example.test',
    permissions: [
      ...Object.values(Permission.clients.records),
      ...Object.values(Permission.clients.contacts),
    ],
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>{screenful}</QueryClientProvider>
    </SessionProvider>,
  );
  return userEvent.setup();
}

const sent = () => api.request.mock.calls[0];
const press = (name: string) => screen.getByRole('button', { name });

describe('changing status', () => {
  it('starts empty, lists only allowed statuses, and sends an expected return', async () => {
    api.get.mockResolvedValue([]);
    const user = show(<StatusDialog client={client} />);
    await user.click(press('Change status'));
    const status = screen.getByLabelText<HTMLSelectElement>('New status');
    expect(status.value).toBe('');
    expect([...status.options].map((option) => option.text)).toEqual([
      'Choose a status',
      'On hold',
      'Hospitalized',
      'Discharged',
    ]);
    await user.type(screen.getByLabelText('Reason'), 'Admitted');
    await user.click(press('Confirm status'));
    expect(await screen.findByText('Choose the new status')).toBeTruthy();
    expect(api.request).not.toHaveBeenCalled();

    await user.selectOptions(status, 'hospitalized');
    await user.type(await screen.findByLabelText('Expected return'), '2027-01-10');
    await user.click(press('Confirm status'));
    await waitFor(() => expect(api.request).toHaveBeenCalled());
    expect(sent()?.[1].body).toEqual({
      status: 'hospitalized',
      reason: 'Admitted',
      expectedReturnOn: '2027-01-10',
      version: 3,
    });
  });
});

describe('a client’s page', () => {
  const open = async (record: Client) => {
    api.get.mockImplementation(async (path: string) =>
      path.endsWith('/health-history')
        ? [
            {
              id: 'one',
              field: 'allergies',
              before: 'Penicillin',
              after: 'Latex',
              changedAt: '2026-01-31T14:30:00.000Z',
              changedBy: 'Alex Owner',
            },
          ]
        : record,
    );
    const user = show(<ClientDetail id="client" />);
    await screen.findByRole('heading', { name: 'Margaret Chen' });
    return user;
  };

  it('says what an active client is missing', async () => {
    await open({ ...client, missing: ['address', 'contact'] });
    const text = screen.getByRole('alert').textContent;
    expect(text).toContain('an address');
    expect(text).toContain('a contact with a phone number or email');
  });

  it('shows when a hospitalized client is expected, and who changed health details', async () => {
    const user = await open({ ...client, status: 'hospitalized', expectedReturnOn: '2027-01-10' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/Expected return: 10 Jan 2027/)).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'Health history' }));
    const row = await screen.findByRole('row', { name: /Penicillin/ });
    expect(row.textContent).toContain('Latex');
    expect(row.textContent).toContain('Alex Owner');
  });
});

describe('contacts', () => {
  const person = (id: string, name: string, isPrimary = false) => ({
    id,
    name,
    isPrimary,
    relationship: null,
    phone: null,
    email: null,
    canAuthorize: false,
    authorityNote: null,
    version: 1,
  });

  it('asks who takes over from the primary contact when several could', async () => {
    api.get.mockResolvedValue([person('a', 'David', true), person('b', 'Amy'), person('c', 'Ben')]);
    const user = show(<ContactsTab clientId="client" />);
    await user.click(await screen.findByRole('button', { name: 'Remove David' }));
    const form = within(screen.getByRole('dialog', { name: 'Remove David' }));
    await user.click(form.getByRole('button', { name: 'Remove contact' }));
    expect(await form.findByText('Choose the new primary contact')).toBeTruthy();
    await user.selectOptions(form.getByLabelText('New primary contact'), 'Ben');
    await user.click(form.getByRole('button', { name: 'Remove contact' }));
    await waitFor(() => expect(api.request).toHaveBeenCalled());
    expect(sent()?.[0]).toBe('/api/v1/clients/client/contacts/a?primaryId=c');
  });

  it('can’t untick the primary contact', async () => {
    api.get.mockResolvedValue([person('a', 'David', true), person('b', 'Amy')]);
    const user = show(<ContactsTab clientId="client" />);
    await user.click(await screen.findByRole('button', { name: 'Edit David' }));
    expect(screen.queryByLabelText('Primary contact')).toBeNull();
    await user.click(press('Save'));
    await waitFor(() => expect(sent()?.[1].body).toMatchObject({ isPrimary: true }));
  });
});

it('shows why an upcoming visit has a problem and why one was cancelled', async () => {
  const visit = {
    date: '2027-01-10',
    startMinute: 540,
    endMinute: 600,
    caregiverName: null,
    cancelReason: null,
    problems: [],
  };
  const items = [
    {
      ...visit,
      id: '1',
      status: 'scheduled',
      problems: [{ code: 'clientNotActive', message: 'Client is hospitalized' }],
    },
    { ...visit, id: '2', status: 'cancelled', cancelReason: 'Family away' },
  ];
  api.getPage.mockResolvedValue({ items, pagination: { page: 1, pageSize: 20, totalItems: 2 } });
  show(<VisitsTab clientId="client" />);
  const [, scheduled, cancelled] = await screen.findAllByRole('row');
  expect(scheduled?.textContent).toContain('Client is hospitalized');
  expect(cancelled?.textContent).toContain('Reason: Family away');
});

describe('a new client', () => {
  const care = {
    contactName: 'David Chen',
    contactPhone: '604-555-0100',
    addressLine1: '1412 Oak Street',
    city: 'Vancouver',
    postalCode: 'V6H 1C1',
  };
  const values = (over: object) => ({ ...newClientValues(), name: 'Margaret Chen', ...over });
  const complaints = (over: object) =>
    newClientSchema.safeParse(values(over)).error?.issues.map(({ path }) => path[0]) ?? [];

  it('needs a contact and an address only when active', () => {
    expect(complaints({})).toEqual([]);
    expect(complaints({ status: 'active' })).toEqual([
      'contactName',
      'contactPhone',
      'addressLine1',
      'city',
      'postalCode',
    ]);
    expect(complaints({ status: 'active', ...care })).toEqual([]);
    expect(complaints({ status: 'active', ...care, contactPhone: 'n/a' })).toEqual([
      'contactPhone',
    ]);
  });

  it('sends them with the client', () => {
    expect(newClientBody(values(care))).not.toHaveProperty('contact');
    expect(newClientBody(values({ ...care, status: 'active' }))).toMatchObject({
      status: 'active',
      contact: { name: 'David Chen', phone: '604-555-0100', email: null },
      location: { label: 'Home', province: 'BC', postalCode: 'V6H 1C1', areaId: null },
    });
  });
});
