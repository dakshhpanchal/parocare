// @vitest-environment jsdom
import { ApiError } from '@parocare/api';
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { FormDialog } from './form-dialog';

const api = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), getPage: vi.fn() }));
vi.mock('../../lib/api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

async function open() {
  render(
    <SessionProvider store={createSessionStore()}>
      <QueryClientProvider client={new QueryClient()}>
        <FormDialog
          title="New client"
          trigger={<button>New client</button>}
          schema={z.object({ name: z.string(), notes: z.string() })}
          initial={{ name: '', notes: '' }}
          fields={[
            { name: 'name', label: 'Name' },
            { name: 'notes', label: 'Notes', type: 'textarea', hint: 'Shown on each visit' },
          ]}
          write={(body) => ({ method: 'POST', path: '/clients', body })}
          confirm={{ code: 'POSSIBLE_DUPLICATE', submit: 'Add anyway', body: { sure: true } }}
          done="Added"
          submit="Add"
        />
      </QueryClientProvider>
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'New client' }));
  return user;
}

const sent = () => api.request.mock.calls.map(([, options]) => options.body);
const press = (name: string) => screen.getByRole('button', { name });

it('shows the hint of a large text box and links it', async () => {
  await open();
  const hint = document.getElementById(
    screen.getByLabelText('Notes').getAttribute('aria-describedby') ?? '',
  );
  expect(hint?.textContent).toBe('Shown on each visit');
});

it('goes on only after a second, clearly named press', async () => {
  const user = await open();
  api.request.mockRejectedValueOnce(new ApiError('POSSIBLE_DUPLICATE', 'Already there', 'r', 409));
  await user.type(screen.getByLabelText('Name'), 'Ann');
  await user.click(press('Add'));
  expect((await screen.findByRole('alert')).textContent).toBe('Already there');
  api.request.mockResolvedValueOnce({});
  await user.click(press('Add anyway'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(sent()).toEqual([
    { name: 'Ann', notes: '' },
    { name: 'Ann', notes: '', sure: true },
  ]);
});

it('asks again once something else is typed', async () => {
  const user = await open();
  api.request.mockRejectedValue(new ApiError('POSSIBLE_DUPLICATE', 'Already there', 'r', 409));
  await user.click(press('Add'));
  await screen.findByRole('button', { name: 'Add anyway' });
  await user.type(screen.getByLabelText('Name'), 'B');
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  await user.click(press('Add'));
  expect(sent().at(-1)).toEqual({ name: 'B', notes: '' });
});

it('offers no way past any other refusal', async () => {
  const user = await open();
  api.request.mockRejectedValueOnce(new ApiError('CONFLICT', 'Changed by someone', 'r', 409));
  await user.click(press('Add'));
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: 'Add anyway' })).toBeNull();
});
