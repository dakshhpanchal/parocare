import { ApiError, type paths } from '@parocare/api';
import { useSession } from '@parocare/auth';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';

import { api } from '../../lib/api';
import { isAccessDenied } from './access';
import { createDraft } from './draft';
import { thisMoment, timeLeft, useAway, type Moment } from './freshness';

/** The data a route answers with, taken from the generated API types. */
export type Data<P extends keyof paths, M extends 'get' | 'post' = 'get'> = paths[P][M] extends {
  responses: { 200: { content: { 'application/json': { data: infer D } } } };
}
  ? D
  : never;

export const API = '/api/v1';

/** Keys start with the agency, so one session never reads another's cache. */
function useRoot() {
  const { user } = useSession();
  return ['records', user?.tenantId] as const;
}

export function useRecord<T>(path: string, enabled = true) {
  const root = useRoot();
  return useQuery({
    queryKey: [...root, path],
    queryFn: ({ signal }) => api.get<T>(`${API}${path}`, { signal }),
    enabled,
  });
}

/** What the last check of a sensitive record found. Neither data nor denied: not confirmed. */
type Check<T> = { data: T | undefined; denied: ApiError | null; checkedAt: Moment | null };

const UNCONFIRMED = { data: undefined, denied: null, checkedAt: null };

type Checked<T> = {
  /** Must keep its identity between renders. */
  queryKey: readonly unknown[];
  load: (signal: AbortSignal) => Promise<T>;
  everyMs: number;
  enabled?: boolean;
  /** Shows the page before while the next one loads. */
  keepPrevious?: boolean;
};

/**
 * Sensitive data that the person can lose access to while it is open. It is checked again
 * regularly and kept only while a check is under five minutes old. Hiding the tab drops it too:
 * coming back shows nothing until a new check succeeds.
 */
export function useCheckedQuery<T>({
  queryKey,
  load,
  everyMs,
  enabled = true,
  keepPrevious = false,
}: Checked<T>) {
  const client = useQueryClient();
  const away = useAway();
  const [draft, setDraft] = useState(createDraft);
  const query = useQuery<Check<T>>({
    queryKey,
    // Nothing may load behind a hidden tab: it would be on screen before the check on return.
    enabled: enabled && !away,
    gcTime: 0,
    refetchInterval: everyMs,
    refetchOnWindowFocus: 'always',
    ...(keepPrevious ? { placeholderData: keepPreviousData } : {}),
    queryFn: async ({ signal }): Promise<Check<T>> => {
      // Counted from the start, so a slow answer cannot stretch the five minutes.
      const checkedAt = thisMoment();
      try {
        const data = await load(signal);
        if (timeLeft(checkedAt) <= 0) {
          throw new ApiError('NETWORK_ERROR', 'The server took too long to answer');
        }
        return { data, denied: null, checkedAt };
      } catch (error) {
        // A failed background refetch normally retains the last successful payload.
        // Replace it in the cache on denial, even if the next check fails offline.
        if (isAccessDenied(error)) {
          // A new draft, not a cleared one: a save still running cannot put its text back.
          setDraft(createDraft());
          return { data: undefined, denied: error, checkedAt: null };
        }
        throw error;
      }
    },
  });
  const { refetch } = query;
  const last = query.data;
  const checkedAt = last?.checkedAt;

  /**
   * Takes the record out of the cache, not only off the screen. A denial stays. A page still
   * loading is marked too, so that the page before it is no longer shown meanwhile.
   */
  const forget = useCallback(() => {
    client.setQueryData<Check<T>>(queryKey, (check) => (check?.denied ? check : UNCONFIRMED));
  }, [client, queryKey]);
  const recheck = useCallback(() => {
    forget();
    void refetch();
  }, [forget, refetch]);

  useLayoutEffect(() => {
    if (away) {
      // An answer to a question asked before hiding does not count as the check on return.
      void client.cancelQueries({ queryKey, exact: true });
      forget();
    }
  }, [away, client, queryKey, forget]);

  // Needs no request to run, so it holds offline. Looks every second because a timer set for
  // the full time can stop while a device sleeps; the clocks then tell how long it really was.
  useEffect(() => {
    if (!checkedAt || away) {
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      const remaining = timeLeft(checkedAt);
      if (remaining <= 0) {
        recheck();
      } else {
        timer = setTimeout(look, Math.min(remaining, 1000));
      }
    };
    look();
    return () => clearTimeout(timer);
  }, [checkedAt, away, recheck]);

  const data = away ? undefined : last?.data;
  // Opening a screen offline waits for a connection that may not come, so it says so as well.
  const waiting =
    enabled && !data && !last?.denied && (last !== undefined || query.fetchStatus === 'paused');
  const checking = away || (query.isFetching && !query.error);
  return {
    data,
    error: last?.denied ?? query.error,
    refetch: waiting ? recheck : refetch,
    isFetching: query.isFetching,
    unconfirmed: waiting ? (checking ? ('checking' as const) : ('failed' as const)) : null,
    /** For the screen's form: comes back with the record, and is dropped on denial. */
    draft,
  };
}

/** A caregiver's own record. They can lose their profile or a visit while its details are open. */
export function useOwnRecord<T>(path: `/me/${string}`) {
  const { user } = useSession();
  const tenantId = user?.tenantId;
  const userId = user?.id;
  const queryKey = useMemo(() => ['records', tenantId, userId, path], [tenantId, userId, path]);
  return useCheckedQuery<T>({
    queryKey,
    load: (signal) => api.get<T>(`${API}${path}`, { signal }),
    everyMs: 15_000,
  });
}

export function useRecordPage<T>(
  path: string,
  query: Record<string, string | number>,
  enabled = true,
) {
  const root = useRoot();
  return useQuery({
    queryKey: [...root, path, query],
    queryFn: ({ signal }) => api.getPage<T>(`${API}${path}`, { signal, query }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export type Write = {
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
  /** Lets a create be retried without happening twice. */
  idempotencyKey?: string;
};

/** Writes, then reloads whatever is on screen, since one record shows up in many lists. */
export function useWrite() {
  const root = useRoot();
  const client = useQueryClient();
  return useMutation({
    // A sent note must not stay in memory once its form has closed.
    gcTime: 1000,
    mutationFn: async ({ method, path, body, idempotencyKey }: Write) => {
      const answer = await api.request<unknown>(`${API}${path}`, {
        method,
        body,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      // Clocking in answers with the whole visit: a second copy that nothing reads or hides.
      return path.startsWith('/me/') ? undefined : answer;
    },
    onSettled: () => client.invalidateQueries({ queryKey: root }),
  });
}
