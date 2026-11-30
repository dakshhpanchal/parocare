'use client';

import { useSession } from '@parocare/auth';
import { AppShell, Button } from '@parocare/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

import { adminNav } from './nav';

export function Shell({ children }: { children: ReactNode }) {
  const { permissions, isAuthenticated, clearSession } = useSession();
  const items = adminNav.filter((item) => permissions.includes(item.permission));
  return (
    <AppShell
      product="Parocare Admin"
      items={items}
      currentPath={usePathname()}
      link={Link}
      headerEnd={
        isAuthenticated ? (
          <Button variant="ghost" size="small" onClick={clearSession}>
            Sign out
          </Button>
        ) : null
      }
    >
      {children}
    </AppShell>
  );
}
