import { Permission } from '@parocare/permissions';

/** Re-exports for the caregivers feature module. */
export const ProfilesPermissions = Permission.caregivers.profiles;
export const EngagementsPermissions = Permission.caregivers.engagements;
export const CredentialsPermissions = Permission.caregivers.credentials;
export const AvailabilityPermissions = Permission.caregivers.availability;
export const TimeOffPermissions = Permission.caregivers.timeOff;
