'use client';

import { Permission, useCan } from '@parocare/permissions';
import { NoAccessState, PageHeader } from '@parocare/ui';

import { OwnAvailability } from '../caregivers/profiles/availability-tab';

export function MyAvailability() {
  const allowed = useCan(Permission.selfService.availability.update);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="My availability"
        description="When you can work each week. The office only offers you visits in these hours."
      />
      {allowed ? <OwnAvailability /> : <NoAccessState />}
    </div>
  );
}
