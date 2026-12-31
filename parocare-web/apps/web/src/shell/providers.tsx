'use client';

import { ApiError } from '@parocare/api';
import { SessionProvider } from '@parocare/auth';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Toaster } from 'sonner';

import {
  SupportAccessProvider,
  supportAccessExistsInSessionStorage,
} from '@/features/support/support-access-provider';
import { refreshAgencyProfile } from '@/lib/api';
import { auth, sessionStore } from '@/lib/session';

/** A 4xx answer will not change on retry. */
function shouldRetry(failures: number, error: Error): boolean {
  const rejected = error instanceof ApiError && error.status !== null && error.status < 500;
  return !rejected && failures < 2;
}

function restoreAgencySession() {
  if (supportAccessExistsInSessionStorage()) return Promise.resolve(false);
  return auth.restore();
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: shouldRetry } } }),
  );
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden && !supportAccessExistsInSessionStorage()) void refreshAgencyProfile();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, 30_000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  // Cached data belongs to one person; drop it when that person changes.
  useEffect(
    () =>
      sessionStore.subscribe((state, previous) => {
        if (
          previous.user &&
          (state.user?.id !== previous.user.id ||
            state.user?.tenantId !== previous.user.tenantId ||
            state.user?.roles?.join() !== previous.user.roles?.join() ||
            state.permissions.join() !== previous.permissions.join())
        ) {
          queryClient.clear();
        }
      }),
    [queryClient],
  );
  return (
    <SessionProvider store={sessionStore} restore={restoreAgencySession}>
      <QueryClientProvider client={queryClient}>
        <SupportAccessProvider>{children}</SupportAccessProvider>
        <Toaster position="bottom-right" />
      </QueryClientProvider>
    </SessionProvider>
  );
}
