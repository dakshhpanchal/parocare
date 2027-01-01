import { AGENCY_PERMISSIONS, Permission as P } from '../../../shared/auth/permissions.js';

export const ROLE_KEYS = ['owner', 'admin', 'scheduler', 'caregiver'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export type Role = {
  key: RoleKey;
  label: string;
  permissions: readonly string[];
};

const selfService: readonly string[] = [
  P.selfService.schedule.read,
  P.selfService.offers.respond,
  P.selfService.visits.clock,
  P.selfService.notes.create,
  P.selfService.timeOff.create,
  P.selfService.availability.update,
];

const office = AGENCY_PERMISSIONS.filter((permission) => !selfService.includes(permission));

function moduleOf(permission: string): string {
  return permission.slice(0, permission.indexOf('.'));
}

const schedulerModules = [
  'clients',
  'caregivers',
  'scheduling',
  'coverage',
  'verification',
  'incidents',
  'reporting',
  'notifications',
];

// These actions are available only through the Owner/Admin role bundles.
// Legacy extras stay stored, but cannot confer these capabilities.
const restricted: readonly string[] = [
  P.scheduling.assignments.override,
  P.timesheets.periods.approve,
  P.caregivers.profiles.linkAccount,
  P.agency.audit.read,
];

export function canBeExtra(permission: string): boolean {
  return AGENCY_PERMISSIONS.includes(permission) && !restricted.includes(permission);
}

const scheduler: readonly string[] = [
  ...office.filter(
    (permission) => schedulerModules.includes(moduleOf(permission)) && canBeExtra(permission),
  ),
  P.timesheets.periods.read,
  P.timesheets.periods.submit,
  P.timesheets.payables.read,
  P.billing.agreements.read,
  ...Object.values(P.billing.drafts),
  P.agency.settings.read,
];

export const ROLES: Readonly<Record<RoleKey, Role>> = {
  owner: { key: 'owner', label: 'Owner', permissions: office },
  admin: { key: 'admin', label: 'Admin', permissions: office },
  scheduler: { key: 'scheduler', label: 'Scheduler', permissions: scheduler },
  caregiver: {
    key: 'caregiver',
    label: 'Caregiver',
    permissions: [...selfService, ...Object.values(P.notifications.inbox)],
  },
};

/** Everything the roles give, plus the person's own extras. */
export function effectivePermissions(
  roles: readonly RoleKey[],
  extras: readonly string[],
): string[] {
  return [
    ...new Set([...roles.flatMap((key) => ROLES[key].permissions), ...extras.filter(canBeExtra)]),
  ].sort();
}
