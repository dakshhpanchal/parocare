'use client';

import { DataTable, EmptyState, Pagination, StatusBadge } from '@parocare/ui';
import { useState } from 'react';

import { useRecordPage, type Data } from '../../records/api';
import { dayLabel, timeRange } from '../../records/clock-text';
import { Loaded } from '../../records/query-state';

type Visit = Data<'/api/v1/clients/{id}/visits'>[number];

const labels: Record<Visit['status'], string> = {
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

/** An upcoming visit with a problem says so; a cancelled one says why. */
function Status({ visit }: { visit: Visit }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <span>{labels[visit.status]}</span>
      {visit.problems.map((problem) => (
        <StatusBadge key={`${problem.code}${problem.message}`} tone="error">
          {problem.message}
        </StatusBadge>
      ))}
      {visit.status === 'cancelled' && visit.cancelReason ? (
        <span className="text-xs text-muted-foreground">Reason: {visit.cancelReason}</span>
      ) : null}
    </div>
  );
}

export function VisitsTab({ clientId }: { clientId: string }) {
  const [page, setPage] = useState(1);
  const visits = useRecordPage<Visit>(`/clients/${clientId}/visits`, { page, pageSize: 20 });
  return (
    <Loaded query={visits}>
      {({ items, pagination }) =>
        items.length === 0 ? (
          <EmptyState title="No visits yet" />
        ) : (
          <>
            <DataTable
              caption="Visits"
              rows={items}
              rowKey={(visit) => visit.id}
              columns={[
                {
                  header: 'Date',
                  cell: (visit) => `${dayLabel(visit.date)} ${visit.date.slice(0, 4)}`,
                },
                { header: 'Time', cell: timeRange },
                { header: 'Caregiver', cell: (visit) => visit.caregiverName ?? 'Open' },
                { header: 'Status', cell: (visit) => <Status visit={visit} /> },
              ]}
            />
            <Pagination {...pagination} onPageChange={setPage} />
          </>
        )
      }
    </Loaded>
  );
}
