import { api } from '@/lib/api';
import type { paths } from '@parocare/api';

type JsonResponse<T> = T extends { content: { 'application/json': infer Json } } ? Json : never;

export type DemoRequest = JsonResponse<
  paths['/api/platform/v1/demo-requests']['get']['responses'][200]
>['data'][number];
export type DemoRequestStatus = DemoRequest['status'];

export const demoRequestsApi = {
  list(query: { page: number; limit: number; status?: DemoRequestStatus }) {
    return api.getPage<DemoRequest>('/api/platform/v1/demo-requests', {
      query: {
        page: query.page,
        limit: query.limit,
        ...(query.status ? { status: query.status } : {}),
      },
    });
  },
  setStatus(id: string, status: DemoRequestStatus, expectedVersion: number) {
    return api.post<DemoRequest>(`/api/platform/v1/demo-requests/${id}/status`, {
      status,
      expectedVersion,
    });
  },
};
