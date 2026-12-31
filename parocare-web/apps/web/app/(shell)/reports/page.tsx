import { Suspense } from 'react';

import { ReportsPage } from '@/features/reporting/reports/reports-page';

export default function Page() {
  return (
    <Suspense>
      <ReportsPage />
    </Suspense>
  );
}
