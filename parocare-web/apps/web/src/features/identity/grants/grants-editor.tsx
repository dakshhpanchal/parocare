'use client';

import { listAgencyPermissions, Permission, useCan } from '@parocare/permissions';
import { Alert, Button, CheckboxField, TextField } from '@parocare/ui';
import { useState } from 'react';

import { useSaveGrants, type AccountDetail, type Role } from '../accounts/api/accounts';
import { moduleLabel, permissionLabel } from './labels';

const modules = new Map<string, string[]>();
for (const permission of listAgencyPermissions()) {
  const module = permission.slice(0, permission.indexOf('.'));
  modules.set(module, [...(modules.get(module) ?? []), permission]);
}

function toggle<T>(list: readonly T[], item: T, on: boolean): T[] {
  return on ? [...list, item] : list.filter((value) => value !== item);
}

/** Remount with a new key when the account version changes, to reset the choices. */
export function GrantsEditor({ account, roles }: { account: AccountDetail; roles: Role[] }) {
  const canUpdate = useCan(Permission.identity.grants.update) && !account.ownerProtected;
  const [search, setSearch] = useState('');
  const save = useSaveGrants(account.id);
  const [selected, setSelected] = useState(account.roles);
  const [extras, setExtras] = useState(account.extraPermissions);

  const chosen = roles.filter((role) => selected.includes(role.key));
  const query = search.trim().toLowerCase();
  const visible = [...modules]
    .map(([module, permissions]) => ({
      module,
      permissions: permissions.filter((p) =>
        [moduleLabel(module), permissionLabel(p), p].join(' ').toLowerCase().includes(query),
      ),
    }))
    .filter((group) => group.permissions.length);
  const changed =
    selected.length !== account.roles.length ||
    selected.some((r) => !account.roles.includes(r)) ||
    extras.length !== account.extraPermissions.length ||
    extras.some((p) => !account.extraPermissions.includes(p));

  return (
    <section aria-label="Roles and permissions" className="flex flex-col gap-6">
      <fieldset
        className="min-w-0 rounded-lg border bg-card p-4"
        disabled={!canUpdate || save.isPending}
      >
        <legend className="px-1 text-base font-semibold">Roles</legend>
        <div className="flex flex-wrap gap-6">
          {roles.map((role) => (
            <CheckboxField
              key={role.key}
              label={role.label}
              disabled={
                (role.key === 'owner' && account.lastActiveOwner) ||
                (!account.roles.includes(role.key) && !role.assignable)
              }
              checked={selected.includes(role.key)}
              onChange={(event) => setSelected(toggle(selected, role.key, event.target.checked))}
            />
          ))}
        </div>
        {!selected.length ? <p role="alert">Choose at least one role.</p> : null}
      </fieldset>
      <div className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Effective access</h2>
        <p className="text-sm text-muted-foreground">
          Permissions come from all selected roles and individual additions.
        </p>
        <TextField
          label="Search permissions"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {!visible.length ? <p role="status">No permissions match your search.</p> : null}
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {visible.map(({ module, permissions }) => (
          <fieldset
            key={module}
            className="min-w-0 rounded-lg border bg-card p-4"
            disabled={!canUpdate || save.isPending}
          >
            <legend className="px-1 font-semibold">{moduleLabel(module)}</legend>
            {permissions.map((permission) => {
              const extra = extras.includes(permission);
              const savedExtra = account.extraPermissions.includes(permission);
              const roleOnly = account.restrictedExtras.includes(permission);
              const sources = chosen
                .filter((r) => r.permissions.includes(permission))
                .map((r) => r.label);
              const inherited = sources.length > 0;
              // An editor's delegation limits do not invalidate an existing direct grant.
              const hints = [];
              if (inherited) hints.push('From role · ' + sources.join(', '));
              if (extra) hints.push(roleOnly ? 'Inactive direct grant' : 'Additional');
              if (roleOnly && !inherited) hints.push('Restricted to Owners and Admins');
              return (
                <div key={permission}>
                  <CheckboxField
                    label={permissionLabel(permission)}
                    hint={hints.join(' · ')}
                    checked={inherited || (extra && !roleOnly)}
                    disabled={
                      inherited ||
                      roleOnly ||
                      (!savedExtra && !account.grantableExtras.includes(permission))
                    }
                    onChange={(event) =>
                      setExtras(toggle(extras, permission, event.target.checked))
                    }
                  />
                  {canUpdate && (inherited || roleOnly) && (savedExtra || extra) ? (
                    <Button
                      size="small"
                      variant="outline"
                      aria-label={`${extra ? 'Remove' : 'Restore'} direct grant for ${permissionLabel(permission)}`}
                      onClick={() => setExtras(toggle(extras, permission, !extra))}
                    >
                      {extra ? 'Remove direct grant' : 'Restore direct grant'}
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </fieldset>
        ))}
      </div>
      {canUpdate ? (
        <div className="flex flex-col items-start gap-3">
          {save.error ? <Alert>{save.error.message}</Alert> : null}
          <Button
            loading={save.isPending}
            disabled={selected.length === 0 || !changed}
            onClick={() =>
              save.mutate({ roles: selected, extraPermissions: extras, version: account.version })
            }
          >
            Save permissions
          </Button>
        </div>
      ) : null}
    </section>
  );
}
