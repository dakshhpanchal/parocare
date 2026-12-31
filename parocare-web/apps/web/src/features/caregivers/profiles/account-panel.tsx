'use client';

import { ApiError, type paths } from '@parocare/api';
import { Permission, useCan } from '@parocare/permissions';
import { Alert, Button, Dialog, Pagination, SelectField, TextField } from '@parocare/ui';
import { useState } from 'react';
import { toast } from 'sonner';

import { useRecord, useRecordPage, useWrite, type Data } from '../../records/api';
import { Loaded } from '../../records/query-state';
import type { Caregiver } from './model';

type Account = Data<'/api/v1/identity/accounts'>[number];
type Invitation =
  paths['/api/v1/caregivers/{id}/invitation']['post']['requestBody']['content']['application/json'];

function LinkAccount({ caregiver }: { caregiver: Caregiver }) {
  const [search, setSearch] = useState(caregiver.email?.slice(0, 100) ?? '');
  const [page, setPage] = useState(1);
  const [userId, setUserId] = useState('');
  const accounts = useRecordPage<Account>('/identity/accounts', {
    q: search.trim(),
    page,
    pageSize: 20,
    sort: 'name',
    direction: 'asc',
  });
  const write = useWrite();
  const choices = accounts.data?.items.filter((account) => account.canLinkCaregiver) ?? [];
  const ready =
    !accounts.isPlaceholderData &&
    !accounts.isError &&
    choices.some((account) => account.id === userId);

  const link = async () => {
    try {
      await write.mutateAsync({
        method: 'PUT',
        path: `/caregivers/${caregiver.id}/account`,
        body: { userId, version: caregiver.version },
      });
      toast.success('Account linked');
    } catch {
      // Keep the selection and show the API error in the dialog.
    }
  };

  return (
    <>
      <TextField
        label="Search staff by name or email"
        type="search"
        maxLength={100}
        value={search}
        onChange={(event) => {
          setSearch(event.target.value);
          setPage(1);
          setUserId('');
        }}
      />
      <Loaded query={accounts}>
        {({ pagination }) => (
          <>
            {choices.length ? (
              <SelectField
                label="Account"
                value={userId}
                disabled={accounts.isPlaceholderData}
                onChange={(event) => setUserId(event.target.value)}
                options={[
                  { value: '', label: 'Choose a caregiver account' },
                  ...choices.map((account) => ({
                    value: account.id,
                    label: `${account.name} (${account.email})`,
                  })),
                ]}
              />
            ) : (
              <p role="status">No caregiver accounts on this page. Try another name or email.</p>
            )}
            {pagination.totalItems > pagination.pageSize ? (
              <Pagination
                {...pagination}
                onPageChange={(next) => {
                  setUserId('');
                  setPage(next);
                }}
              />
            ) : null}
          </>
        )}
      </Loaded>
      {write.error ? <Alert>{write.error.message}</Alert> : null}
      <Button disabled={!ready} loading={write.isPending} onClick={() => void link()}>
        Link account
      </Button>
    </>
  );
}

/** The account a caregiver signs in with. Only those who manage accounts see this. */
export function AccountPanel({ caregiver }: { caregiver: Caregiver }) {
  const canInvite = useCan(Permission.identity.accounts.invite);
  const linked = useRecord<Account>(`/identity/accounts/${caregiver.userId}`, !!caregiver.userId);
  const write = useWrite();
  const path = `/caregivers/${caregiver.id}`;
  const run = async (done: string, request: Parameters<typeof write.mutateAsync>[0]) => {
    try {
      await write.mutateAsync(request);
      toast.success(done);
    } catch {
      // Shown below.
    }
  };

  return (
    <section
      aria-label="Sign-in account"
      className="flex flex-col gap-3 rounded-lg border bg-card p-4"
    >
      <h2 className="font-semibold">Sign-in account</h2>
      {caregiver.status !== 'active' ? (
        <p role="status">My schedule is unavailable until the caregiver profile is active.</p>
      ) : null}
      {write.error ? (
        <Alert>
          {write.error instanceof ApiError && write.error.code === 'CONFLICT'
            ? 'This profile changed. Check the email address and account before trying again.'
            : write.error.message}
        </Alert>
      ) : null}
      {caregiver.userId ? (
        <>
          <Loaded query={linked}>
            {(account) => (
              <p className="break-words">
                {account.email} · {account.status}
              </p>
            )}
          </Loaded>
          <div>
            <Button
              variant="outline"
              loading={write.isPending}
              onClick={() =>
                void run('Account unlinked', {
                  method: 'PUT',
                  path: `${path}/account`,
                  body: { userId: null, version: caregiver.version },
                })
              }
            >
              Unlink account
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-muted-foreground">
            Invite this caregiver to create and link a sign-in account. If they were already invited
            through Staff, link their existing account instead.
          </p>
          {canInvite ? (
            <p className="break-words">
              {caregiver.email
                ? `Invitation recipient: ${caregiver.email}`
                : 'Add an email address to the profile before inviting this caregiver.'}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {canInvite ? (
              <Button
                loading={write.isPending}
                disabled={!caregiver.email}
                onClick={() =>
                  void run('Invitation sent', {
                    method: 'POST',
                    path: `${path}/invitation`,
                    body: { version: caregiver.version } satisfies Invitation,
                  })
                }
              >
                Invite to sign in
              </Button>
            ) : null}
            {caregiver.email ? null : (
              <p>A caregiver who signs in needs an email address on the profile.</p>
            )}
            <Dialog
              title="Link an existing account"
              description={`Confirm the account that should have access to ${caregiver.name}’s records.`}
              trigger={
                <Button variant="outline" disabled={!caregiver.email}>
                  Link existing account
                </Button>
              }
            >
              <LinkAccount caregiver={caregiver} />
            </Dialog>
          </div>
        </>
      )}
    </section>
  );
}
