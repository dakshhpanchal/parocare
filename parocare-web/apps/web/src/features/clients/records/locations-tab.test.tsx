// @vitest-environment jsdom
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { LocationsTab } from './locations-tab';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const areas = [
  { id: 'west', name: 'West Side', postalPrefixes: ['V6K'], version: 1 },
  { id: 'east', name: 'East Side', postalPrefixes: ['V5L'], version: 1 },
];
const home = {
  id: 'home',
  clientId: 'client',
  label: 'Home',
  addressLine1: '1 Sample Street',
  addressLine2: null,
  city: 'Vancouver',
  province: 'BC',
  postalCode: 'V6K 1A1',
  accessNotes: null,
  isPrimary: true,
  areaId: 'west',
  version: 4,
};

async function open(name: string, place: object = home) {
  api.get.mockImplementation(async (path: string) =>
    path.endsWith('/areas') ? { areas, travel: [] } : [place],
  );
  api.request.mockResolvedValue({});
  const store = createSessionStore();
  store.getState().setSession('session', {
    id: 'office',
    name: 'Office',
    email: 'office@example.test',
    permissions: [
      Permission.agency.settings.read,
      Permission.clients.locations.read,
      Permission.clients.locations.create,
      Permission.clients.locations.update,
    ],
  });
  render(
    <SessionProvider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <LocationsTab clientId="client" />
      </QueryClientProvider>
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await screen.findByRole('button', { name: 'Edit Home' });
  await user.click(screen.getByRole('button', { name }));
  const type = async (label: string, text: string) => {
    await user.clear(screen.getByLabelText(label));
    await user.type(screen.getByLabelText(label), text);
  };
  const save = () => user.click(screen.getByRole('button', { name: 'Save' }));
  const areaNote = () => {
    const ids = screen.getByLabelText('Area').getAttribute('aria-describedby')?.split(' ') ?? [];
    return ids.map((id) => document.getElementById(id)?.textContent).join(' ');
  };
  return { user, type, save, areaNote };
}

const sent = () => api.request.mock.calls[0]?.[1].body;

it('says which area a new address will get, and when one was chosen by hand', async () => {
  const { user, type, save, areaNote } = await open('Add location');
  expect(areaNote()).toContain('Used to suggest caregivers nearby');
  await type('Postal code', 'v6k');
  expect(areaNote()).toBe(
    'Will be West Side, from the postal code V6K, unless you choose another.',
  );
  await user.selectOptions(screen.getByLabelText('Area'), 'East Side');
  expect(areaNote()).toBe('Chosen by hand: V6K is in West Side.');
  await user.selectOptions(screen.getByLabelText('Area'), 'West Side');
  expect(areaNote()).toBe('Matches the postal code: V6K is in West Side.');
  await user.selectOptions(screen.getByLabelText('Area'), 'No area');
  await type('Postal code', 'v3l 1a1');
  expect(areaNote()).toBe('No area lists V3L. Choose one, or travel stays unknown.');

  await type('Label', 'Cabin');
  await type('Street address', '2 Elm');
  await type('City', 'New Westminster');
  await save();
  await waitFor(() => expect(api.request).toHaveBeenCalledOnce());
  // The API works out the area, and does not know this form's tick box.
  expect(sent()).toMatchObject({ areaId: null, postalCode: 'v3l 1a1' });
  expect(sent()).not.toHaveProperty('keepArea');
});

it.each([
  ['V5L 1A1', 'The new postal code is in East Side.'],
  ['V3L 1A1', 'The new postal code isn’t in West Side.'],
])(
  'does not save %s over an area it no longer matches until someone chooses',
  async (code, why) => {
    const { user, type, save, areaNote } = await open('Edit Home');
    expect(screen.queryByLabelText('Keep West Side')).toBeNull();
    await type('Postal code', code);
    expect(screen.getByText(why, { exact: false })).toBeDefined();
    await save();
    await waitFor(() => expect(areaNote()).toContain('Choose the area for the new postal code'));
    expect(api.request).not.toHaveBeenCalled();

    await user.click(screen.getByLabelText('Keep West Side'));
    await save();
    await waitFor(() => expect(api.request).toHaveBeenCalledOnce());
    expect(sent()).toMatchObject({ postalCode: code, areaId: 'west', keepArea: true, version: 4 });
  },
);

it('saves the other area when that is chosen instead', async () => {
  const { user, type, save } = await open('Edit Home');
  await type('Postal code', 'V5L 1A1');
  await user.selectOptions(screen.getByLabelText('Area'), 'East Side');
  expect(screen.queryByLabelText('Keep West Side')).toBeNull();
  await save();
  await waitFor(() => expect(api.request).toHaveBeenCalledOnce());
  expect(sent()).toMatchObject({ areaId: 'east', keepArea: false });
});

it('asks nothing when the area still fits or was picked for a code outside it', async () => {
  const { type, save } = await open('Edit Home', { ...home, postalCode: 'V3L 1A1' });
  await type('Postal code', 'V3M 1A1');
  expect(screen.queryByLabelText('Keep West Side')).toBeNull();
  await save();
  await waitFor(() => expect(api.request).toHaveBeenCalledOnce());
});

it('refuses a wrong postal code, but leaves one saved before the check alone', async () => {
  const { type, save } = await open('Edit Home', { ...home, postalCode: 'V6K' });
  await type('Postal code', 'ABC');
  await save();
  expect(await screen.findByText(/“ABC” isn’t a Canadian postal code/)).toBeDefined();
  await type('Postal code', 'M5V 2T6');
  expect(await screen.findByText(/M5V 2T6 is a postal code in ON/)).toBeDefined();
  expect(api.request).not.toHaveBeenCalled();
  await type('Postal code', 'V6K');
  await type('Access instructions', 'Side door');
  await save();
  await waitFor(() => expect(api.request).toHaveBeenCalledOnce());
  expect(sent()).toMatchObject({ postalCode: 'V6K', accessNotes: 'Side door' });
});
