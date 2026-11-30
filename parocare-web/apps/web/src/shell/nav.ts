import { Permission } from '@parocare/permissions';
import {
  Bell,
  CalendarDays,
  ChartColumn,
  ClipboardCheck,
  Clock,
  HeartHandshake,
  LayoutDashboard,
  LifeBuoy,
  Receipt,
  Settings,
  TriangleAlert,
  UserCog,
  Users,
  type LucideIcon,
} from 'lucide-react';

type Entry = { href: string; label: string; icon: LucideIcon; permission: string };

/** Navigation entries for the agency shell. Each shows only with its read permission. */
export const agencyNav: readonly Entry[] = [
  {
    href: '/',
    label: 'Dashboard',
    icon: LayoutDashboard,
    permission: Permission.reporting.dashboard.read,
  },
  {
    href: '/schedule',
    label: 'Schedule',
    icon: CalendarDays,
    permission: Permission.scheduling.visits.read,
  },
  {
    href: '/coverage',
    label: 'Coverage',
    icon: LifeBuoy,
    permission: Permission.coverage.callOffs.read,
  },
  { href: '/clients', label: 'Clients', icon: Users, permission: Permission.clients.records.read },
  {
    href: '/caregivers',
    label: 'Caregivers',
    icon: HeartHandshake,
    permission: Permission.caregivers.profiles.read,
  },
  {
    href: '/visits',
    label: 'Visits',
    icon: ClipboardCheck,
    permission: Permission.verification.clock.read,
  },
  {
    href: '/timesheets',
    label: 'Timesheets',
    icon: Clock,
    permission: Permission.timesheets.periods.read,
  },
  { href: '/billing', label: 'Billing', icon: Receipt, permission: Permission.billing.drafts.read },
  {
    href: '/incidents',
    label: 'Incidents',
    icon: TriangleAlert,
    permission: Permission.incidents.records.read,
  },
  {
    href: '/reports',
    label: 'Reports',
    icon: ChartColumn,
    permission: Permission.reporting.dashboard.read,
  },
  {
    href: '/notifications',
    label: 'Notifications',
    icon: Bell,
    permission: Permission.notifications.inbox.read,
  },
  { href: '/staff', label: 'Staff', icon: UserCog, permission: Permission.identity.accounts.read },
  {
    href: '/settings',
    label: 'Settings',
    icon: Settings,
    permission: Permission.agency.settings.read,
  },
];
