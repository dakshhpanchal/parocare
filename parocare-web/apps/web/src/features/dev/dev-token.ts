/**
 * Reads the claims of a development token. This is not verification: the API checks the
 * signature on every request. Sign-in replaces this in the identity subphase.
 */
export function readDevToken(token: string) {
  try {
    const payload = (token.split('.')[1] ?? '').replaceAll('-', '+').replaceAll('_', '/');
    const claims: unknown = JSON.parse(atob(payload));
    if (typeof claims !== 'object' || claims === null) {
      return null;
    }
    const { sub, tenantId, permissions } = claims as Record<string, unknown>;
    if (
      typeof sub !== 'string' ||
      typeof tenantId !== 'string' ||
      !Array.isArray(permissions) ||
      !permissions.every((item) => typeof item === 'string')
    ) {
      return null;
    }
    return { token, actorId: sub, tenantId, permissions };
  } catch {
    return null;
  }
}
