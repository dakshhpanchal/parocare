'use client';

import { useSessionStore } from '../session-store.js';

export function useSession() {
  const token = useSessionStore((state) => state.token);
  const actorId = useSessionStore((state) => state.actorId);
  const tenantId = useSessionStore((state) => state.tenantId);
  const permissions = useSessionStore((state) => state.permissions);
  const setSession = useSessionStore((state) => state.setSession);
  const clearSession = useSessionStore((state) => state.clearSession);

  return {
    token,
    actorId,
    tenantId,
    permissions,
    isAuthenticated: Boolean(token && actorId),
    setSession,
    clearSession,
  };
}
