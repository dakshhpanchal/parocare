'use client';

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export type SessionState = {
  token: string | null;
  actorId: string | null;
  tenantId: string | null;
  permissions: readonly string[];
  setSession: (input: {
    token: string;
    actorId: string;
    tenantId: string | null;
    permissions: readonly string[];
  }) => void;
  clearSession: () => void;
};

export type SessionStorageKey = 'parocare.web.session' | 'parocare.admin.session';

const memoryStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

function browserStorage() {
  if (typeof window === 'undefined') {
    return memoryStorage;
  }
  return localStorage;
}

export function createSessionStore(storageKey: SessionStorageKey) {
  return create<SessionState>()(
    persist(
      (set) => ({
        token: null,
        actorId: null,
        tenantId: null,
        permissions: [],
        setSession: ({ token, actorId, tenantId, permissions }) =>
          set({
            token,
            actorId,
            tenantId,
            permissions: [...permissions],
          }),
        clearSession: () =>
          set({
            token: null,
            actorId: null,
            tenantId: null,
            permissions: [],
          }),
      }),
      {
        name: storageKey,
        storage: createJSONStorage(browserStorage),
        partialize: (state) => ({
          token: state.token,
          actorId: state.actorId,
          tenantId: state.tenantId,
          permissions: state.permissions,
        }),
      },
    ),
  );
}

/** Default agency-app session. Admin apps should call createSessionStore with the admin key. */
export const useSessionStore = createSessionStore('parocare.web.session');
