/**
 * Navigation entries for the agency shell.
 * Each item should gate on the submodule read permission when the shell is built.
 */
export const agencyNav = [
  { href: '/clients', label: 'Clients', permission: 'clients.records.read' },
  { href: '/caregivers', label: 'Caregivers', permission: 'caregivers.profiles.read' },
  { href: '/schedule', label: 'Schedule', permission: 'scheduling.visits.read' },
  { href: '/coverage', label: 'Coverage', permission: 'coverage.callOffs.read' },
  { href: '/visits', label: 'Visits', permission: 'verification.clock.read' },
  { href: '/incidents', label: 'Incidents', permission: 'incidents.records.read' },
  { href: '/timesheets', label: 'Timesheets', permission: 'timesheets.periods.read' },
  { href: '/billing', label: 'Billing', permission: 'billing.drafts.read' },
  { href: '/reports', label: 'Reports', permission: 'reporting.dashboard.read' },
  { href: '/settings', label: 'Settings', permission: 'agency.settings.read' },
] as const;
