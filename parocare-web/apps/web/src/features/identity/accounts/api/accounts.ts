import { ApiError, type paths } from '@parocare/api';
import { useSession } from '@parocare/auth';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { api, refreshAgencyProfile } from '@/lib/api';

type Data<T> = T extends { content: { 'application/json': { data: infer D } } } ? D : never;
type Accounts = '/api/v1/identity/accounts';

export type Account = Data<paths[Accounts]['get']['responses'][200]>[number];
export type AccountDetail = Data<paths[`${Accounts}/{id}`]['get']['responses'][200]>;
type AccountMutationResult = Data<paths[`${Accounts}/{id}`]['patch']['responses'][200]>;
type InviteResult = Data<paths[Accounts]['post']['responses'][201]>;
export type Role = Data<paths['/api/v1/identity/roles']['get']['responses'][200]>[number];
export type Invite = NonNullable<
  paths[Accounts]['post']['requestBody']
>['content']['application/json'];

const base = '/api/v1/identity/accounts';

/** Keys start with the agency so one session never reads another's cache. */
function useKey() {
  const { user } = useSession();
  return ['identity', user?.tenantId, user?.id] as const;
}

export function useAccounts(input: {
  page: number;
  pageSize: number;
  search: string;
  status: string;
}) {
  const key = useKey();
  return useQuery({
    queryKey: [...key, 'accounts', input],
    queryFn: ({ signal }) =>
      api.getPage<Account>(base, {
        signal,
        query: {
          page: input.page,
          pageSize: input.pageSize,
          q: input.search,
          status: input.status || undefined,
          sort: 'name',
          direction: 'asc',
        },
      }),
    placeholderData: keepPreviousData,
  });
}

export function useAccount(id: string) {
  const key = useKey();
  return useQuery({
    queryKey: [...key, 'account', id],
    queryFn: ({ signal }) => api.get<AccountDetail>(`${base}/${id}`, { signal }),
  });
}

export function useRoles() {
  const key = useKey();
  return useQuery({
    queryKey: [...key, 'roles'],
    queryFn: ({ signal }) => api.get<Role[]>('/api/v1/identity/roles', { signal }),
  });
}

/** Runs a change, then reloads anything it may have affected, whether or not it succeeded. */
function useAccountMutation<Input>(
  change: (input: Input) => Promise<AccountMutationResult | InviteResult>,
  // Runs even if the form that started the change has been rebuilt meanwhile.
  onSuccess?: () => void,
) {
  const key = useKey();
  const client = useQueryClient();
  return useMutation({
    mutationFn: change,
    ...(onSuccess ? { onSuccess } : {}),
    onSettled: async (data, error) => {
      if (error instanceof ApiError && error.code === 'CONFLICT') {
        toast.error('This account changed. Review the latest details and try again.');
      }
      if (data?.id === key[2] || (error instanceof ApiError && error.status === 403)) {
        await refreshAgencyProfile();
      }
      await client.invalidateQueries({ queryKey: key });
    },
  });
}

export function useInvite() {
  return useAccountMutation(({ idempotencyKey, ...body }: Invite & { idempotencyKey: string }) =>
    api.post<InviteResult>(base, body, { idempotencyKey }),
  );
}

type Rename = NonNullable<
  paths[`${Accounts}/{id}`]['patch']['requestBody']
>['content']['application/json'];

export function useRename(id: string) {
  return useAccountMutation((body: Rename) =>
    api.patch<AccountMutationResult>(`${base}/${id}`, body),
  );
}

export function useSaveGrants(id: string) {
  return useAccountMutation(
    (body: { roles: AccountDetail['roles']; extraPermissions: string[]; version: number }) =>
      api.put<AccountMutationResult>(`${base}/${id}/grants`, body),
    () => toast.success('Permissions saved'),
  );
}

export function useAccountAction(id: string) {
  return useAccountMutation(
    (input: { action: 'deactivate' | 'reactivate' | 'invitation'; version: number }) =>
      api.post<AccountMutationResult>(
        `${base}/${id}/${input.action}`,
        input.action === 'invitation' ? undefined : { version: input.version },
      ),
  );
}
