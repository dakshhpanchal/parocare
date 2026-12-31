import type { Account, AccountStatus } from '../domain/account.js';
import type { RoleKey } from '../domain/roles.js';

export type AccountView = {
  id: string;
  email: string;
  canLinkCaregiver: boolean;
  name: string;
  status: AccountStatus;
  roles: RoleKey[];
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type AccountDetailView = AccountView & {
  extraPermissions: string[];
  effectivePermissions: string[];
  grantableExtras: string[];
  restrictedExtras: string[];
  reactivationRequiresInvite: boolean;
  ownerProtected: boolean;
  lastActiveOwner: boolean;
};

export type AccountMutationView =
  | AccountDetailView
  | Pick<AccountDetailView, 'id' | 'extraPermissions' | 'effectivePermissions' | 'grantableExtras'>;

export function toAccountView(account: Account): AccountView {
  const state = account.snapshot();
  return {
    id: state.id,
    email: state.email,
    canLinkCaregiver: account.canLinkCaregiver,
    name: state.name,
    status: state.status,
    roles: [...state.roles],
    version: state.version,
    createdAt: state.createdAt.toISOString(),
    updatedAt: state.updatedAt.toISOString(),
  };
}
