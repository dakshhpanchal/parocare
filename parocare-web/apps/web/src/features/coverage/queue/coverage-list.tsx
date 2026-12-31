'use client';

import { Permission, useCan } from '@parocare/permissions';
import {
  DataTable,
  EmptyState,
  NoAccessState,
  PageHeader,
  StatusBadge,
  type StatusTone,
} from '@parocare/ui';
import Link from 'next/link';

import { useRecord, type Data } from '../../records/api';
import { Searched } from '../../records/searched';
import { dayLabel, timeRange } from '../../records/clock-text';
import { Loaded } from '../../records/query-state';

type Item = Data<'/api/v1/coverage'>[number];

const statuses: Record<Item['status'], { label: string; tone: StatusTone }> = {
  uncovered: { label: 'Uncovered', tone: 'warning' },
  offered: { label: 'Offers waiting', tone: 'info' },
  accepted: { label: 'Accepted, confirm', tone: 'success' },
  escalated: { label: 'Escalated', tone: 'error' },
  problem: { label: 'Problem', tone: 'error' },
};

function Queue() {
  const queue = useRecord<Item[]>('/coverage');
  return (
    <Loaded query={queue}>
      {(items) =>
        items.length === 0 ? (
          <EmptyState title="Everything is covered" message="For the next four weeks." />
        ) : (
          <Searched
            rows={items}
            label="Search by client"
            text={({ visit }) => [visit.clientName, visit.caregiverName ?? null]}
          >
            {(found) => (
              <DataTable
                caption="Visits needing cover"
                rows={found}
                rowKey={(item) => item.visit.id}
                columns={[
                  {
                    header: 'Priority',
                    cell: (item) =>
                      item.priority === 'EP0' ? (
                        <StatusBadge tone="error">EP0 · never miss</StatusBadge>
                      ) : (
                        'EP1'
                      ),
                  },
                  {
                    header: 'Visit',
                    cell: ({ visit }) => (
                      <Link
                        href={`/coverage/${visit.id}`}
                        className="font-medium text-primary underline"
                      >
                        {dayLabel(visit.date)} · {timeRange(visit)} · {visit.clientName}
                      </Link>
                    ),
                  },
                  { header: 'Reason', cell: (item) => item.reason },
                  {
                    header: 'Offers',
                    cell: (item) =>
                      `${item.pendingOffers} waiting${
                        item.acceptedOffers ? `, ${item.acceptedOffers} accepted` : ''
                      }`,
                  },
                  {
                    header: 'Finding cover',
                    // While someone is still assigned there is nothing to find yet.
                    cell: ({ visit, owner }) =>
                      visit.caregiverId || visit.ended
                        ? ''
                        : (owner?.name ??
                          (visit.published ? (
                            <StatusBadge tone="error">Owner needed</StatusBadge>
                          ) : (
                            'Nobody yet'
                          ))),
                  },
                  {
                    header: 'Status',
                    cell: (item) =>
                      item.visit.ended ? (
                        <StatusBadge>Ended</StatusBadge>
                      ) : (
                        <StatusBadge tone={statuses[item.status].tone}>
                          {statuses[item.status].label}
                        </StatusBadge>
                      ),
                  },
                ]}
              />
            )}
          </Searched>
        )
      }
    </Loaded>
  );
}

export function CoverageList() {
  const canRead = useCan(Permission.coverage.callOffs.read);
  return (
    <>
      <PageHeader
        title="Coverage"
        description="Open visits, call-offs and offers. An unanswered offer is never cover."
      />
      {canRead ? <Queue /> : <NoAccessState />}
    </>
  );
}
