export function hasPermission(permissions: readonly string[], permission: string): boolean {
  return permissions.includes(permission);
}

export function hasAnyPermission(
  permissions: readonly string[],
  required: readonly string[],
): boolean {
  return required.some((permission) => permissions.includes(permission));
}

export function hasAllPermissions(
  permissions: readonly string[],
  required: readonly string[],
): boolean {
  return required.length > 0 && required.every((permission) => permissions.includes(permission));
}
