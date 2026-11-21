import { Permission } from '@parocare/permissions';

/** Re-exports for the scheduling feature module. */
export const VisitsPermissions = Permission.scheduling.visits;
export const SeriesPermissions = Permission.scheduling.series;
export const AssignmentsPermissions = Permission.scheduling.assignments;
export const PublicationPermissions = Permission.scheduling.publication;
