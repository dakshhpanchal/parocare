import { Permission } from '@parocare/permissions';

/** Import uses the create permissions of the records it creates; export uses reporting.exports. */
export const PortabilityPermissions = {
  importClients: Permission.clients.records.create,
  importCaregivers: Permission.caregivers.profiles.create,
  export: Permission.reporting.exports.create,
};
