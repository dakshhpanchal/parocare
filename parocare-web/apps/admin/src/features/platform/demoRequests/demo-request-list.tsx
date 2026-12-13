'use client';

import { ApiError } from '@parocare/api';
import { PlatformPermission, useCan } from '@parocare/permissions/platform';
import {
  Alert,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageHeader,
  Pagination,
  StatusBadge,
} from '@parocare/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { demoRequestsApi, type DemoRequest, type DemoRequestStatus } from './api';

const STATUSES: { value: DemoRequestStatus; label: string }[] = [
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'closed', label: 'Closed' },
];

const tone = { new: 'info', contacted: 'success', closed: 'neutral' } as const;

/** Demo and contact requests sent from the public website. */
export function DemoRequestList() {
  const canRead = useCan(PlatformPermission.demoRequests.read);
  const canUpdate = useCan(PlatformPermission.demoRequests.update);
  const [status, setStatus] = useState<DemoRequestStatus | ''>('new');
  const [page, setPage] = useState(1);
  const queryClient = useQueryClient();
  const result = useQuery({
    queryKey: ['platform-demo-requests', page, status],
    queryFn: () => demoRequestsApi.list({ page, limit: 20, ...(status ? { status } : {}) }),
    enabled: canRead,
  });
  const change = useMutation({
    mutationFn: (input: { request: DemoRequest; status: DemoRequestStatus }) =>
      demoRequestsApi.setStatus(input.request.id, input.status, input.request.version),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['platform-demo-requests'] }),
  });

  if (!canRead) return <NoAccessState title="You don’t have access to demo requests" />;

  const columns = [
    {
      header: 'Received',
      cell: (item: DemoRequest) => new Date(item.createdAt).toLocaleString(),
    },
    {
      header: 'Agency',
      cell: (item: DemoRequest) => (
        <div>
          <p className="font-medium">{item.organization}</p>
          <p className="text-xs text-muted-foreground">
            {item.caregiverCount ? `${item.caregiverCount} caregivers` : 'Size not given'}
          </p>
        </div>
      ),
    },
    {
      header: 'Contact',
      cell: (item: DemoRequest) => (
        <div>
          <p>{item.name}</p>
          <a className="text-xs text-primary underline" href={`mailto:${item.email}`}>
            {item.email}
          </a>
          {item.phone ? <p className="text-xs text-muted-foreground">{item.phone}</p> : null}
        </div>
      ),
    },
    {
      header: 'Message',
      cell: (item: DemoRequest) => (
        <p className="max-w-sm text-sm whitespace-pre-wrap">{item.message ?? '—'}</p>
      ),
    },
    {
      header: 'Status',
      cell: (item: DemoRequest) =>
        canUpdate ? (
          <select
            aria-label={`Status of the request from ${item.organization}`}
            className="h-9 rounded-md border border-border-strong bg-card px-2 text-sm"
            value={item.status}
            disabled={change.isPending}
            onChange={(event) =>
              change.mutate({ request: item, status: event.target.value as DemoRequestStatus })
            }
          >
            {STATUSES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : (
          <StatusBadge tone={tone[item.status]}>{item.status}</StatusBadge>
        ),
    },
  ];

  const errorMessage =
    result.error instanceof ApiError ? result.error.message : 'Could not load demo requests.';
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Demo requests"
        description="Requests sent from the public website. Contact each agency, then mark the request."
      />
      <div className="flex flex-col gap-1">
        <label htmlFor="demo-status" className="text-sm font-medium">
          Status
        </label>
        <select
          id="demo-status"
          className="h-10 w-48 rounded-md border border-border-strong bg-card px-3 text-sm"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value as DemoRequestStatus | '');
            setPage(1);
          }}
        >
          <option value="">All</option>
          {STATUSES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      {change.isError ? (
        <Alert>
          {change.error instanceof ApiError
            ? change.error.message
            : 'The status could not be changed.'}
        </Alert>
      ) : null}
      {result.isPending ? <LoadingState label="Loading demo requests" /> : null}
      {result.isError ? (
        <ErrorState message={errorMessage} onRetry={() => void result.refetch()} />
      ) : null}
      {result.isSuccess && result.data.items.length === 0 ? (
        <EmptyState title="No demo requests" message="Requests from the website appear here." />
      ) : null}
      {result.isSuccess && result.data.items.length > 0 ? (
        <>
          <DataTable
            caption="Demo requests"
            columns={columns}
            rows={result.data.items}
            rowKey={(item) => item.id}
          />
          <Pagination
            page={page}
            pageSize={result.data.pagination.pageSize}
            totalItems={result.data.pagination.totalItems}
            onPageChange={setPage}
          />
        </>
      ) : null}
    </div>
  );
}
