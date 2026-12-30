// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import {
  activateSupportAccess,
  beginSupportReconnect,
  leaveSupportMode,
  registerSupportTokenRefreshHandler,
} from '../features/support/access-state';
import { fetchFile } from '../features/records/download';
import { api } from './api';
import { sessionStore } from './session';

const user = {
  id: 'staff',
  tenantId: 'agency',
  email: 'user@agency.test',
  name: 'Staff',
  permissions: [],
};
const denied = () =>
  Response.json(
    {
      success: false,
      error: { code: 'UNAUTHENTICATED', message: 'Sign in' },
      meta: { requestId: 'test' },
    },
    { status: 401 },
  );

afterEach(() => {
  leaveSupportMode();
  sessionStore.getState().clearSession();
  vi.unstubAllGlobals();
});

it('does not replay a mutation with the refresh cookie of another tab', async () => {
  sessionStore.getState().setSession('original', user);
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(denied())
    .mockResolvedValueOnce(
      Response.json({
        success: true,
        data: { accessToken: 'other', profile: { ...user, id: 'other' } },
      }),
    );
  vi.stubGlobal('fetch', fetch);

  await expect(api.patch('/staff', { name: 'New' })).rejects.toMatchObject({ status: 401 });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1]?.[0]).toMatch(/\/auth\/refresh$/);
  expect(sessionStore.getState().status).toBe('signedOut');
});

it('accepts an in-flight read when validation confirms the same support grant', async () => {
  sessionStore.getState().setSession('original', user);
  beginSupportReconnect('support');
  const fetch = vi.fn(async () => {
    activateSupportAccess({
      sessionId: 'support',
      tenantId: user.tenantId,
      operatorId: user.id,
      operatorName: user.name,
      agencyName: 'Agency',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    return Response.json({
      success: true,
      data: { name: 'Agency' },
      meta: { requestId: 'test' },
    });
  });
  vi.stubGlobal('fetch', fetch);
  await expect(api.get('/api/v1/agency/settings')).resolves.toEqual({ name: 'Agency' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('rejects a late support refresh after leaving support mode', async () => {
  sessionStore.getState().setSession('original', user);
  activateSupportAccess({
    sessionId: 'support',
    tenantId: user.tenantId,
    operatorId: user.id,
    operatorName: user.name,
    agencyName: 'Agency',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const fetch = vi.fn(async () => denied());
  vi.stubGlobal('fetch', fetch);
  const refresh = vi.fn(async () => {
    leaveSupportMode();
    return true;
  });
  const unregister = registerSupportTokenRefreshHandler(refresh);
  try {
    await expect(api.get('/staff')).rejects.toMatchObject({ status: 401 });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    unregister();
  }
});

it('does not retry a file download after another agency replaces the cookie', async () => {
  sessionStore.getState().setSession('original', user);
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(denied())
    .mockResolvedValueOnce(
      Response.json({
        success: true,
        data: { accessToken: 'other', profile: { ...user, tenantId: 'other' } },
      }),
    );
  vi.stubGlobal('fetch', fetch);
  expect((await fetchFile('/download')).status).toBe(401);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(sessionStore.getState().status).toBe('signedOut');
});

it('does not send a file download again after leaving support mode', async () => {
  sessionStore.getState().setSession('original', user);
  activateSupportAccess({
    sessionId: 'support',
    tenantId: user.tenantId,
    operatorId: user.id,
    operatorName: user.name,
    agencyName: 'Agency',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const fetch = vi.fn(async () => denied());
  vi.stubGlobal('fetch', fetch);
  const unregister = registerSupportTokenRefreshHandler(async () => {
    leaveSupportMode();
    return true;
  });
  try {
    expect((await fetchFile('/download')).status).toBe(401);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    unregister();
  }
});

it('shares one refresh between concurrent writes and sends neither for another principal', async () => {
  sessionStore.getState().setSession('original', user);
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) =>
    String(input).endsWith('/auth/refresh')
      ? Response.json({
          success: true,
          data: { accessToken: 'other', profile: { ...user, tenantId: 'other' } },
        })
      : denied(),
  );
  vi.stubGlobal('fetch', fetch);
  const results = await Promise.allSettled([api.post('/staff', {}), api.post('/visits', {})]);
  expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);
  expect(fetch.mock.calls.map(([input]) => String(input).split('/').at(-1)).sort()).toEqual([
    'refresh',
    'staff',
    'visits',
  ]);
});
