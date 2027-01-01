import { hasAnyPermission, Permission } from '@parocare/permissions';
import {
  Bell,
  CalendarClock,
  CalendarDays,
  ChartColumn,
  ClipboardCheck,
  ArrowDownUp,
  Clock,
  HandHelping,
  HeartHandshake,
  LayoutDashboard,
  LifeBuoy,
  Plane,
  Receipt,
  ScrollText,
  Settings,
  TriangleAlert,
  UserCog,
  Users,
  type LucideIcon,
} from 'lucide-react';

type Entry = {
  href: string;
  label: string;
  icon: LucideIcon;
  permission: string | readonly string[];
};

/** Some pages expose separate actions, each guarded again by the page and API. */
export function agencyNav(permissions: readonly string[]) {
  return entries.filter(({ permission }) =>
    hasAnyPermission(permissions, typeof permission === 'string' ? [permission] : permission),
  );
}

const entries: readonly Entry[] = [
  {
    href: '/',
    label: 'Dashboard',
    icon: LayoutDashboard,
    permission: Permission.reporting.dashboard.read,
  },
  {
    href: '/my/schedule',
    label: 'My schedule',
    icon: CalendarDays,
    permission: Permission.selfService.schedule.read,
  },
  {
    href: '/my/offers',
    label: 'My offers',
    icon: HandHelping,
    permission: Permission.selfService.offers.respond,
  },
  {
    href: '/my/availability',
    label: 'My availability',
    icon: CalendarClock,
    permission: Permission.selfService.availability.update,
  },
  {
    href: '/my/time-off',
    label: 'My time off',
    icon: Plane,
    permission: Permission.selfService.timeOff.create,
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
    permission: Permission.verification.exceptions.read,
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
  {
    href: '/data',
    label: 'Import & export',
    icon: ArrowDownUp,
    permission: Permission.clients.records.create,
  },
  {
    href: '/staff',
    label: 'Staff',
    icon: UserCog,
    permission: [Permission.identity.accounts.read, Permission.identity.accounts.invite],
  },
  {
    href: '/settings',
    label: 'Settings',
    icon: Settings,
    permission: Permission.agency.settings.read,
  },
  {
    href: '/audit-log',
    label: 'Audit log',
    icon: ScrollText,
    permission: Permission.agency.audit.read,
  },
];
