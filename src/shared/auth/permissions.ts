export const Permission = {
  UsersCreate: 'users.create',
  UsersRead: 'users.read',
  UsersUpdate: 'users.update',
  UsersDelete: 'users.delete',
} as const;

export function hasPermission(permissions: readonly string[], permission: string): boolean {
  return permissions.includes(permission);
}
