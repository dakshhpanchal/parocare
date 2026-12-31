'use client';

import { Permission, useCan } from '@parocare/permissions';
import { DataTable, NoAccessState, PageHeader, StatusBadge } from '@parocare/ui';
import Link from 'next/link';

import { useRecord } from '../../records/api';
import { hoursText } from '../../records/clock-text';
import { Loaded } from '../../records/query-state';
import { formatDate } from '../../records/values';
import { STATUSES, spanOf, type Period } from './model';

function Periods() {
  const periods = useRecord<Period[]>('/timesheets');
  return (
    <Loaded query={periods}>
      {(rows) => (
        <DataTable
          caption="Pay periods"
          rows={rows}
          rowKey={spanOf}
          columns={[
            {
              header: 'Period',
              cell: (period) => (
                <Link href={`/timesheets/${spanOf(period)}`} className="text-primary underline">
                  {formatDate(period.startsOn)} to {formatDate(period.endsOn)}
                </Link>
              ),
            },
            { header: 'Caregivers', numeric: true, cell: (period) => period.caregivers },
            { header: 'Visits', numeric: true, cell: (period) => period.visits },
            { header: 'Worked', numeric: true, cell: (period) => hoursText(period.actualMinutes) },
            {
              header: 'Payable',
              numeric: true,
              cell: (period) => hoursText(period.payableMinutes),
            },
            {
              header: 'Overtime (estimate)',
              numeric: true,
              cell: (period) => (period.overtimeMinutes ? hoursText(period.overtimeMinutes) : '—'),
            },
            {
              header: 'To review',
              numeric: true,
              cell: (period) => period.needsReview + period.pending || '—',
            },
            {
              header: 'Status',
              cell: (period) => (
                <span className="inline-flex flex-wrap gap-1">
                  <StatusBadge tone={STATUSES[period.status].tone}>
                    {STATUSES[period.status].label}
                  </StatusBadge>
                  {period.travelToReview ? (
                    <StatusBadge tone="warning">Check travel</StatusBadge>
                  ) : null}
                </span>
              ),
            },
          ]}
        />
      )}
    </Loaded>
  );
}

export function TimesheetsPage() {
  const canRead = useCan(Permission.timesheets.periods.read);
  return (
    <>
      <PageHeader
        title="Timesheets"
        description="Hours worked in each pay period. Submit a period once every visit in it has been checked, then an owner or admin approves it."
      />
      <p className="text-muted-foreground">
        Visits counts every visit in the period. To review counts only those that still need a
        decision or have not finished. Payable is worked time plus paid travel between visits.
        Overtime is an estimate for employees under the BC rule (over 8 hours a day or 40 a week);
        your payroll provider decides what is owed. Billable time is on each invoice draft.
      </p>
      {canRead ? <Periods /> : <NoAccessState />}
    </>
  );
}
