'use client';

import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { useStore } from 'zustand';

import type { SessionState, SessionStore } from './session-store';

const SessionContext = createContext<SessionStore | null>(null);

/** Each app passes its own store, so shared components read the right session. */
export function SessionProvider({ store, children }: { store: SessionStore; children: ReactNode }) {
  // Storage is read after mounting so the first client render matches the server's.
  useEffect(() => {
    void store.persist.rehydrate();
  }, [store]);
  return <SessionContext.Provider value={store}>{children}</SessionContext.Provider>;
}

export function useSessionStoreApi(): SessionStore {
  const store = useContext(SessionContext);
  if (!store) {
    throw new Error('SessionProvider is missing');
  }
  return store;
}

export function useSessionStore<T>(selector: (state: SessionState) => T): T {
  return useStore(useSessionStoreApi(), selector);
}

/** False until the stored session has been read. Wait for it before redirecting. */
export function useSessionHydrated(): boolean {
  const store = useSessionStoreApi();
  return useSyncExternalStore(
    (onChange) => store.persist.onFinishHydration(onChange),
    () => store.persist.hasHydrated(),
    () => false,
  );
}
