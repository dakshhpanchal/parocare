import { createApiClient } from '@parocare/api';

import { API_BASE_URL } from './config';
import { auth, sessionStore } from './session';
import {
  getSupportAccessState,
  getSupportSessionHeaders,
  requestSupportTokenRefresh,
} from '../features/support/access-state';

export function getRequestScope(): string | null {
  const { user } = sessionStore.getState();
  if (!user) return null;
  const supportId = getSupportSessionHeaders()['x-support-session-id'];
  // A validation request and a page read can overlap during support reconnect.
  // Confirming the same support grant does not change the request principal.
  return JSON.stringify([
    user.id,
    user.tenantId,
    supportId ? 'support' : getSupportAccessState().status,
    supportId,
  ]);
}

export const api = createApiClient({
  getRequestScope,
  baseUrl: API_BASE_URL,
  getToken: () => sessionStore.getState().token,
  getHeaders: getSupportSessionHeaders,
  onUnauthorized: () =>
    getSupportSessionHeaders()['x-support-session-id']
      ? requestSupportTokenRefresh()
      : auth.restoreForRequest(),
});

type Profile =
  import('@parocare/api').paths['/api/v1/me']['get']['responses'][200]['content']['application/json']['data'];

let profileRequest = 0;

/** Ignore late replies after sign-out, a new session, or a more recent refresh. */
export async function refreshAgencyProfile() {
  const { user, token } = sessionStore.getState();
  if (!user || !token || getSupportSessionHeaders()['x-support-session-id']) return;
  const request = ++profileRequest;
  try {
    const profile = await api.get<Profile>('/api/v1/me');
    if (
      request !== profileRequest ||
      sessionStore.getState().token !== token ||
      profile.id !== user.id ||
      profile.tenantId !== user.tenantId
    )
      return;
    if (
      profile.name !== user.name ||
      profile.agencyName !== user.agencyName ||
      profile.permissions.join() !== user.permissions.join() ||
      profile.roles.join() !== user.roles?.join()
    ) {
      sessionStore.getState().setSession(token, profile);
    }
  } catch {
    // The API client handles unauthorized sessions. Retry transient failures on the next check.
  }
}
