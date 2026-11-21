import { Permission } from '@parocare/permissions';

/** Re-exports for the clients feature module. */
export const RecordsPermissions = Permission.clients.records;
export const ContactsPermissions = Permission.clients.contacts;
export const RequirementsPermissions = Permission.clients.requirements;
export const LocationsPermissions = Permission.clients.locations;
