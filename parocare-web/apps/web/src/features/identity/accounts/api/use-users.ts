import type { paths } from '@parocare/api';
import { useSession } from '@parocare/auth';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { api } from '@/lib/api';

type UsersResponse = paths['/api/v1/users']['get']['responses'][200]['content']['application/json'];

export type User = UsersResponse['data'][number];

export function useUsers(input: { page: number; pageSize: number; search: string }) {
  const { token, tenantId } = useSession();
  return useQuery({
    // The tenant is part of the key so one session never shows another's cache.
    queryKey: ['users', tenantId, input],
    queryFn: ({ signal }) =>
      api.getPage<User>('/api/v1/users', {
        signal,
        query: { page: input.page, pageSize: input.pageSize, q: input.search },
      }),
    enabled: token !== null,
    placeholderData: keepPreviousData,
  });
}
