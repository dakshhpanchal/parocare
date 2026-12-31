'use client';

import { Can, Permission, useCan } from '@parocare/permissions';
import {
  Button,
  DataTable,
  EmptyState,
  NoAccessState,
  PageHeader,
  StatusBadge,
} from '@parocare/ui';
import Link from 'next/link';
import { z } from 'zod';

import { useRecord } from '../../records/api';
import { timeText } from '../../records/clock-text';
import { FormDialog } from '../../records/form-dialog';
import { Loaded } from '../../records/query-state';
import { blankToNull, formatDate, optional, required, requiredDate } from '../../records/values';
import { ApproveTimeOff } from './approve-time-off';
import { TIME_OFF_STATUSES, whoAndWhen, type TimeOff, type TimeOffImpact } from './model';

const daysOf = ({ startsOn, endsOn }: TimeOff) =>
  startsOn === endsOn ? formatDate(startsOn) : `${formatDate(startsOn)} – ${formatDate(endsOn)}`;

const declineSchema = z.object({ reason: required('a reason', 500) });

function Impact({ id }: { id: string }) {
  const impact = useRecord<TimeOffImpact>(`/time-off/${id}/impact`);
  const canCover = useCan(Permission.coverage.suggestions.read);
  if (!impact.data) {
    return impact.error ? <span>Unknown</span> : <span>Checking…</span>;
  }
  const { visits } = impact.data;
  if (visits.length === 0) {
    return <span>None scheduled</span>;
  }
  return (
    <ul className="flex flex-col gap-1">
      {visits.map((visit) => (
        <li key={visit.visitId} className="flex flex-wrap items-center gap-2">
          <span>
            {formatDate(visit.date)} · {timeText(visit.startMinute)} · {visit.clientName}
          </span>
          {canCover ? (
            <Button asChild variant="outline" size="small">
              <Link href={`/coverage/${visit.visitId}`}>Find cover</Link>
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Requests({ path, showName }: { path: string; showName: boolean }) {
  const requests = useRecord<TimeOff[]>(path);

  return (
    <Loaded query={requests}>
      {(items) =>
        items.length === 0 ? (
          <EmptyState title="No time-off requests" />
        ) : (
          <DataTable
            caption="Time-off requests"
            rows={items}
            rowKey={(item) => item.id}
            columns={[
              ...(showName
                ? [
                    {
                      header: 'Caregiver',
                      cell: (item: TimeOff) => (
                        <Link
                          href={`/caregivers/${item.caregiverId}`}
                          className="text-primary underline"
                        >
                          {item.caregiverName}
                        </Link>
                      ),
                    },
                  ]
                : []),
              {
                header: 'Dates',
                cell: daysOf,
              },
              { header: 'Reason', cell: (item) => item.reason ?? '—' },
              { header: 'Affected visits', cell: (item) => <Impact id={item.id} /> },
              {
                header: 'Status',
                cell: (item) => (
                  <div className="flex flex-col items-start gap-1">
                    <StatusBadge tone={TIME_OFF_STATUSES[item.status].tone}>
                      {TIME_OFF_STATUSES[item.status].label}
                    </StatusBadge>
                    {item.status === 'declined' && item.decisionReason ? (
                      <span className="text-xs text-muted-foreground">
                        Declined: {item.decisionReason}
                      </span>
                    ) : null}
                    {item.decidedAt ? (
                      <span className="text-xs text-muted-foreground">
                        {whoAndWhen(item.decidedBy, item.decidedAt)}
                      </span>
                    ) : null}
                  </div>
                ),
              },
              {
                header: 'Actions',
                cell: (item) =>
                  item.status === 'pending' ? (
                    <Can need={Permission.caregivers.timeOff.approve}>
                      <div className="flex gap-2">
                        <ApproveTimeOff request={item} dates={daysOf(item)} />
                        <FormDialog
                          title="Decline time-off request"
                          description={`${item.caregiverName} · ${daysOf(item)}`}
                          trigger={
                            <Button variant="outline" size="small">
                              Decline
                            </Button>
                          }
                          schema={declineSchema}
                          initial={{ reason: '' }}
                          fields={[
                            { name: 'reason', label: 'Reason (required)', type: 'textarea' },
                          ]}
                          write={({ reason }) => ({
                            method: 'POST',
                            path: `/time-off/${item.id}/decision`,
                            body: {
                              decision: 'declined',
                              reason: reason.trim(),
                              version: item.version,
                            },
                          })}
                          done="Time off declined"
                          submit="Decline request"
                        />
                      </div>
                    </Can>
                  ) : null,
              },
            ]}
          />
        )
      }
    </Loaded>
  );
}

const schema = z.object({ startsOn: requiredDate, endsOn: requiredDate, reason: optional(500) });

export function TimeOffTab({ caregiverId }: { caregiverId: string }) {
  return (
    <>
      <Can need={Permission.caregivers.timeOff.create}>
        <div>
          <FormDialog
            title="Record time off"
            trigger={<Button variant="outline">Record time off</Button>}
            schema={schema}
            initial={{ startsOn: '', endsOn: '', reason: '' }}
            fields={[
              { name: 'startsOn', label: 'First day', type: 'date' },
              { name: 'endsOn', label: 'Last day', type: 'date' },
              { name: 'reason', label: 'Reason' },
            ]}
            write={(values) => ({
              method: 'POST',
              path: `/caregivers/${caregiverId}/time-off`,
              body: { ...values, reason: blankToNull(values.reason) },
            })}
            done="Time-off request added"
          />
        </div>
      </Can>
      <Requests path={`/time-off?caregiverId=${caregiverId}`} showName={false} />
    </>
  );
}

export function TimeOffInbox() {
  const canRead = useCan(Permission.caregivers.timeOff.read);
  return (
    <>
      <Link href="/caregivers" className="text-primary underline">
        Back to caregivers
      </Link>
      <PageHeader title="Time-off requests" description="Check affected visits before approving" />
      {canRead ? <Requests path="/time-off?status=pending" showName /> : <NoAccessState />}
    </>
  );
}
