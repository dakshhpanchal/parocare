import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import '@parocare/ui/globals.css';

export const metadata: Metadata = {
  title: 'Parocare: scheduling and visit software for BC home-care agencies',
  description:
    'Scheduling, replacements, verified visits, timesheets and client invoice drafts for private-pay home-care agencies in British Columbia.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
