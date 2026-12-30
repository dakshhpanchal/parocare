'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Permission, useCan } from '@parocare/permissions';
import { Alert, Button, Dialog, ErrorState, SelectField, TextField } from '@parocare/ui';
import Link from 'next/link';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';

import { useInvite, useRoles, type Role } from '../api/accounts';

const schema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(200),
  email: z.email('Enter a valid email'),
  role: z.enum(['owner', 'admin', 'scheduler', 'caregiver']),
});
type Values = z.infer<typeof schema>;

function InviteForm({ onDone }: { onDone: () => void }) {
  const roles = useRoles();
  if (roles.error)
    return <ErrorState message={roles.error.message} onRetry={() => void roles.refetch()} />;
  if (!roles.data) return <p role="status">Loading roles…</p>;
  return <InvitationFields roles={roles.data.filter((role) => role.assignable)} onDone={onDone} />;
}

function InvitationFields({ roles, onDone }: { roles: Role[]; onDone: () => void }) {
  const invite = useInvite();
  const canLink = useCan(Permission.caregivers.profiles.linkAccount);
  // One key per form, so sending again after a lost response cannot invite twice.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      role: roles.find((role) => role.key === 'scheduler')?.key ?? roles[0]?.key ?? 'caregiver',
    },
  });
  const { errors } = form.formState;
  const caregiver = useWatch({ control: form.control, name: 'role' }) === 'caregiver';
  const roleField = roles.length ? (
    <SelectField
      label="Role"
      disabled={invite.isPending}
      options={roles.map((role) => ({ value: role.key, label: role.label }))}
      {...form.register('role')}
    />
  ) : (
    <Alert>No roles are available to invite.</Alert>
  );

  // Only the profile invitation creates the account and its link together.
  return (
    <>
      {roleField}
      {caregiver && canLink ? (
        <>
          <p role="status">
            Open or create the caregiver’s profile, then choose <strong>Invite to sign in</strong>.
            If they already have an account, choose <strong>Link existing account</strong>. My
            schedule requires an active profile.
          </p>
          <Button asChild>
            <Link href="/caregivers">Open caregivers</Link>
          </Button>
        </>
      ) : (
        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={form.handleSubmit(({ name, email, role }) =>
            invite.mutate(
              { name, email, roles: [role], extraPermissions: [], idempotencyKey },
              {
                onSuccess: () => {
                  toast.success(`Invitation sent to ${email}`);
                  onDone();
                },
              },
            ),
          )}
        >
          {invite.error ? <Alert>{invite.error.message}</Alert> : null}
          {caregiver ? (
            <p role="status">
              This invitation creates a sign-in account only. Ask an Owner or Admin to link it to
              the active caregiver profile before the caregiver opens My schedule.
            </p>
          ) : null}
          <TextField label="Full name" error={errors.name?.message} {...form.register('name')} />
          <TextField
            label="Email"
            type="email"
            error={errors.email?.message}
            {...form.register('email')}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={onDone}>
              Cancel
            </Button>
            <Button type="submit" loading={invite.isPending} disabled={!roles.length}>
              {caregiver ? 'Invite account only' : 'Send invite'}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}

export function InviteDialog() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      title="Invite staff member"
      description="Sends a secure activation email"
      open={open}
      onOpenChange={setOpen}
      trigger={<Button>Invite staff</Button>}
    >
      <InviteForm onDone={() => setOpen(false)} />
    </Dialog>
  );
}
