import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';

import '@parocare/ui/globals.css';

import { Providers } from '@/shell/providers';

export const metadata: Metadata = {
  title: 'Parocare Admin',
  description: 'Parocare platform admin portal',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Pages are rendered per request, so that their scripts carry the nonce from proxy.ts.
  await connection();
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
