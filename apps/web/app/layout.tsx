import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import '@parocare/ui/globals.css';

export const metadata: Metadata = {
  title: 'Parocare',
  description: 'Agency product for Parocare',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
