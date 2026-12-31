'use client';

import { ApiError } from '@parocare/api';
import { useSession } from '@parocare/auth';
import { Can, Permission, useCan } from '@parocare/permissions';
import {
  Alert,
  Button,
  Dialog,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageHeader,
  TextField,
} from '@parocare/ui';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';

import { isAccessDenied } from '../../../records/access';
import { GrantsEditor } from '../../grants/grants-editor';
import {
  useAccount,
  useAccountAction,
  useRename,
  useRoles,
  type AccountDetail,
} from '../api/accounts';
import { AccountStatus, roleLabel } from './account-status';

function RenameDialog({ account }: { account: AccountDetail }) {
  const rename = useRename(account.id);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(account.name);
  return (
    <Dialog
      title="Edit staff name"
      trigger={<Button variant="outline">Edit name</Button>}
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setName(account.name);
          rename.reset();
        }
        setOpen(next);
      }}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          rename.mutate(
            { name: name.trim(), version: account.version },
            {
              onSuccess: () => {
                setOpen(false);
                toast.success('Staff name updated');
              },
            },
          );
        }}
      >
        <TextField
          label="Full name"
          value={name}
          maxLength={200}
          onChange={(e) => setName(e.target.value)}
        />
        {rename.error ? <Alert>{rename.error.message}</Alert> : null}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            type="submit"
            loading={rename.isPending}
            disabled={!name.trim() || name.trim() === account.name}
          >
            Save name
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Actions({ account }: { account: AccountDetail }) {
  const { user } = useSession();
  const canInvite = useCan(Permission.identity.accounts.invite);
  const action = useAccountAction(account.id);
  const [confirming, setConfirming] = useState(false);
  const run = (name: 'deactivate' | 'reactivate' | 'invitation', done: string) =>
    action.mutate(
      { action: name, version: account.version },
      {
        onSuccess: () => {
          toast.success(done);
          setConfirming(false);
        },
      },
    );

  return (
    <div className="flex max-w-full flex-col items-end gap-2">
      <div className="flex flex-wrap gap-2">
        <Can need={Permission.identity.accounts.update}>
          <RenameDialog key={account.version} account={account} />
        </Can>
        {account.status === 'invited' ? (
          <Can need={Permission.identity.accounts.invite}>
            <Button
              variant="outline"
              loading={action.isPending}
              onClick={() => run('invitation', 'Invitation sent again')}
            >
              Send invitation again
            </Button>
          </Can>
        ) : null}
        <Can need={Permission.identity.accounts.deactivate}>
          {account.status === 'deactivated' ? (
            account.reactivationRequiresInvite && !canInvite ? (
              <p className="text-sm text-muted-foreground">
                Reactivating this account sends an invitation and requires invitation permission.
              </p>
            ) : (
              <Button
                loading={action.isPending}
                onClick={() =>
                  run(
                    'reactivate',
                    account.reactivationRequiresInvite
                      ? 'Invitation queued'
                      : 'Account reactivated',
                  )
                }
              >
                {account.reactivationRequiresInvite ? 'Reactivate and invite' : 'Reactivate'}
              </Button>
            )
          ) : account.id === user?.id || account.lastActiveOwner ? null : (
            <Dialog
              title={`Deactivate ${account.name}?`}
              description="They are signed out at once and cannot sign in until reactivated."
              open={confirming}
              onOpenChange={setConfirming}
              trigger={<Button variant="destructive">Deactivate</Button>}
            >
              {action.error ? <Alert>{action.error.message}</Alert> : null}
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="outline" onClick={() => setConfirming(false)}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  loading={action.isPending}
                  onClick={() => run('deactivate', 'Account deactivated')}
                >
                  Deactivate account
                </Button>
              </div>
            </Dialog>
          )}
        </Can>
      </div>
      {action.error && !confirming ? <Alert>{action.error.message}</Alert> : null}
    </div>
  );
}

function AccountGrants({ account }: { account: AccountDetail }) {
  const roles = useRoles();
  // A failed background refresh must not discard unsaved choices. Lost access still does.
  if (roles.error && (!roles.data || isAccessDenied(roles.error))) {
    return roles.error instanceof ApiError && roles.error.status === 403 ? (
      <NoAccessState />
    ) : (
      <ErrorState message={roles.error.message} onRetry={() => void roles.refetch()} />
    );
  }
  if (!roles.data) return <LoadingState label="Loading roles" />;
  return <GrantsEditor key={account.version} account={account} roles={roles.data} />;
}

function Detail({ id }: { id: string }) {
  const account = useAccount(id);
  const canReadGrants = useCan(Permission.identity.grants.read);
  const error = account.error;

  if (error && (!account.data || isAccessDenied(error))) {
    return error instanceof ApiError && error.status === 403 ? (
      <NoAccessState />
    ) : (
      <ErrorState message={error.message} onRetry={() => void account.refetch()} />
    );
  }
  if (!account.data) {
    return <LoadingState />;
  }
  return (
    <>
      <div className="[overflow-wrap:anywhere]">
        <PageHeader
          title={account.data.name}
          description={`${account.data.email} · ${account.data.roles.map(roleLabel).join(', ')}`}
          action={account.data.ownerProtected ? undefined : <Actions account={account.data} />}
        />
      </div>
      <div>
        <AccountStatus status={account.data.status} />
        {account.data.canLinkCaregiver ? (
          <Can need={Permission.caregivers.profiles.linkAccount}>
            <p className="text-sm text-muted-foreground">
              For caregiver access, check the sign-in account on the active{' '}
              <Link href="/caregivers" className="text-primary underline">
                caregiver profile
              </Link>
              . If needed, choose Link existing account.
            </p>
          </Can>
        ) : null}
        {account.data.ownerProtected ? (
          <p className="text-sm text-muted-foreground">Only an Owner can change this account.</p>
        ) : account.data.lastActiveOwner ? (
          <p className="text-sm text-muted-foreground">
            This agency must keep at least one active Owner.
          </p>
        ) : null}
      </div>
      {canReadGrants ? <AccountGrants account={account.data} /> : null}
    </>
  );
}

export function StaffDetail({ id }: { id: string }) {
  const canRead = useCan(Permission.identity.accounts.read);
  return (
    <>
      <Link href="/staff" className="text-primary underline">
        Back to staff
      </Link>
      {canRead ? <Detail id={id} /> : <NoAccessState />}
    </>
  );
}
