import { createApiClient } from '@parocare/api';
import { createAuthClient } from '@parocare/auth';

import { API_BASE_URL } from './config';
import { sessionStore } from './session';

export const authClient = createAuthClient({
  baseUrl: API_BASE_URL,
  basePath: '/api/platform/v1/auth',
  store: sessionStore,
  refreshTimeoutMs: 5_000,
});

export const api = createApiClient({
  baseUrl: API_BASE_URL,
  getRequestScope: () => sessionStore.getState().user?.id ?? null,
  getToken: () => sessionStore.getState().token,
  credentials: 'include',
  onUnauthorized: () => authClient.restoreForRequest(),
});
