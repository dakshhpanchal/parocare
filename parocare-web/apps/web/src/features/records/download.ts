import {
  getSupportSessionHeaders,
  requestSupportTokenRefresh,
} from '@/features/support/access-state';
import { API_BASE_URL } from '@/lib/config';
import { auth, sessionStore } from '@/lib/session';

/** A GET that answers with a file, not JSON. Renews the session once if it has expired. */
export async function fetchFile(path: string): Promise<Response> {
  const send = () => {
    const token = sessionStore.getState().token;
    return fetch(`${API_BASE_URL}${path}`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...getSupportSessionHeaders(),
      },
      credentials: 'include',
    });
  };
  const response = await send();
  if (response.status !== 401) return response;
  const refreshed = getSupportSessionHeaders()['x-support-session-id']
    ? await requestSupportTokenRefresh()
    : await auth.restoreForRequest();
  return refreshed ? send() : response;
}

/** Hands a file to the browser to save. */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Fetches a CSV from the API and saves it. Throws a readable message on failure. */
export async function downloadCsv(path: string, name: string): Promise<void> {
  const response = await fetchFile(path);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new Error(body?.error?.message ?? 'Could not download the file');
  }
  saveFile(await response.blob(), name);
}
