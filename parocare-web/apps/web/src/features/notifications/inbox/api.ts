import type { paths } from '@parocare/api';
import { useSession } from '@parocare/auth';
import { Permission } from '@parocare/permissions';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { api } from '../../../lib/api';
import { useCheckedQuery } from '../../records/api';

type Data<T> = T extends { content: { 'application/json': { data: infer D } } } ? D : never;
type Base = '/api/v1/notifications';

export type Notification = Data<paths[Base]['get']['responses'][200]>[number];
export type FollowUp = Data<paths[`${Base}/follow-ups`]['get']['responses'][200]>[number];

const base = '/api/v1/notifications';
const POLL_MS = 30_000;

/** Keys start with the person, so one session never reads another's cache. */
function useKey() {
  const { user } = useSession();
  return ['notifications', user?.id] as const;
}

export function useUnreadCount() {
  const key = useKey();
  const { permissions } = useSession();
  return useQuery({
    queryKey: [...key, 'unread'],
    queryFn: ({ signal }) => api.get<{ unread: number }>(`${base}/unread-count`, { signal }),
    enabled: permissions.includes(Permission.notifications.inbox.read),
    refetchInterval: POLL_MS,
  });
}

/**
 * Notices and follow-ups hold names, addresses, visit times and what the office typed, so they
 * follow the same five-minute rule as a caregiver's own records.
 */
function useCheckedPage<T>(
  list: 'inbox' | 'followUps',
  path: string,
  query: { page: number; pageSize: number },
  enabled: boolean,
) {
  const { user } = useSession();
  const userId = user?.id;
  const { page, pageSize } = query;
  const queryKey = useMemo(
    () => ['notifications', userId, list, page, pageSize],
    [userId, list, page, pageSize],
  );
  return useCheckedQuery({
    queryKey,
    load: (signal) => api.getPage<T>(path, { signal, query: { page, pageSize } }),
    everyMs: POLL_MS,
    enabled,
    keepPrevious: true,
  });
}

export function useInbox(page: number, pageSize: number, enabled: boolean) {
  return useCheckedPage<Notification>('inbox', base, { page, pageSize }, enabled);
}

export function useFollowUps(page: number, pageSize: number) {
  return useCheckedPage<FollowUp>('followUps', `${base}/follow-ups`, { page, pageSize }, true);
}

function useRefreshing<Input>(change: (input: Input) => Promise<unknown>) {
  const key = useKey();
  const client = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
}

export function useMarkRead() {
  return useRefreshing((id: string | 'all') =>
    api.post(id === 'all' ? `${base}/read-all` : `${base}/${id}/read`),
  );
}

export function useFollowUpAction() {
  return useRefreshing(({ id, action }: { id: string; action: 'retry' | 'resolve' }) =>
    api.post(`${base}/follow-ups/${id}/${action}`, action === 'resolve' ? {} : undefined),
  );
}
