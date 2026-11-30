'use client';

import { ApiError } from '@parocare/api';
import { useSession } from '@parocare/auth';
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageHeader,
  Pagination,
  StatusBadge,
  TextField,
} from '@parocare/ui';
import { useState, type FormEvent } from 'react';

import { useUsers } from '@/features/identity/accounts/api/use-users';

import { readDevToken } from './dev-token';

const PAGE_SIZE = 10;

function formValue(event: FormEvent<HTMLFormElement>, name: string): string {
  event.preventDefault();
  return String(new FormData(event.currentTarget).get(name) ?? '').trim();
}

function DevSignIn() {
  const { setSession } = useSession();
  const [error, setError] = useState<string>();
  return (
    <form
      className="flex max-w-xl flex-col items-start gap-3"
      onSubmit={(event) => {
        const session = readDevToken(formValue(event, 'token'));
        if (session) {
          setSession(session);
        } else {
          setError('This is not a Parocare access token');
        }
      }}
    >
      <TextField
        label="Development token"
        name="token"
        autoComplete="off"
        hint="Create one with npm run token:dev in parocare-backend"
        error={error}
        required
      />
      <Button type="submit">Use token</Button>
    </form>
  );
}

function UserList() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const users = useUsers({ page, pageSize: PAGE_SIZE, search });

  if (users.isPending) {
    return <LoadingState label="Loading users" />;
  }
  if (users.isError) {
    return users.error instanceof ApiError && users.error.status === 403 ? (
      <NoAccessState />
    ) : (
      <ErrorState message={users.error.message} onRetry={() => void users.refetch()} />
    );
  }
  return (
    <>
      <form
        role="search"
        className="flex items-end gap-2"
        onSubmit={(event) => {
          setSearch(formValue(event, 'q'));
          setPage(1);
        }}
      >
        <TextField label="Search users" name="q" type="search" defaultValue={search} />
        <Button type="submit" variant="outline">
          Search
        </Button>
      </form>
      {users.data.items.length === 0 ? (
        <EmptyState title="No users found" />
      ) : (
        <DataTable
          caption="Users"
          rows={users.data.items}
          rowKey={(user) => user.id}
          columns={[
            { header: 'Name', cell: (user) => user.name },
            { header: 'Email', cell: (user) => user.email },
            {
              header: 'Status',
              cell: (user) => (
                <StatusBadge tone={user.isActive ? 'success' : 'neutral'}>
                  {user.isActive ? 'Active' : 'Inactive'}
                </StatusBadge>
              ),
            },
          ]}
        />
      )}
      <Pagination {...users.data.pagination} onPageChange={setPage} />
    </>
  );
}

export function Preview() {
  const { isAuthenticated } = useSession();
  return (
    <>
      <PageHeader title="Development preview" description="Shell, components and API client" />
      {isAuthenticated ? <UserList /> : <DevSignIn />}
    </>
  );
}
