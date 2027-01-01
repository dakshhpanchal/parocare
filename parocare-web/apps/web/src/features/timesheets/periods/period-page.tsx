'use client';

import { Can, Permission, useCan } from '@parocare/permissions';
import {
  Alert,
  Button,
  clockText,
  DataTable,
  Details,
  Dialog,
  EmptyState,
  NoAccessState,
  PageHeader,
  StatusBadge,
} from '@parocare/ui';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';

import { useRecord, useWrite } from '../../records/api';
import { dayLabel, hoursText, timeRange, wallText } from '../../records/clock-text';
import { downloadCsv } from '../../records/download';
import { moneyText } from '../../records/money';
import { Loaded } from '../../records/query-state';
import { formatDate } from '../../records/values';
import { STATUSES, type PeriodDetail } from './model';
import { TravelReview } from './travel-review';

type Row = PeriodDetail['rows'][number];

const LISTED = 5;

/** The drives nobody can estimate, by caregiver and the visit driven to. */
function UnknownDrives({ drives }: { drives: PeriodDetail['unknownDrives'] }) {
  const more = drives.length - LISTED;
  return (
    <ul aria-label="Drives with no time" className="list-disc pl-5">
      {drives.slice(0, LISTED).map((drive) => (
        <li key={drive.visitId}>
          {drive.name}, {formatDate(drive.date)}, to the {clockText(drive.startMinute)} visit
        </li>
      ))}
      {more > 0 ? <li>and {more} more</li> : null}
    </ul>
  );
}

const drivesText = (count: number) => (count === 1 ? '1 drive' : `${count} drives`);

function Actions({ period, unresolved }: { period: PeriodDetail; unresolved: number }) {
  const write = useWrite();
  const [asking, setAsking] = useState(false);
  const unknown = period.unknownDrives;
  const span = { startsOn: period.startsOn, endsOn: period.endsOn };
  const act = async (step: 'submit' | 'approve' | 'reopen', done: string) => {
    try {
      await write.mutateAsync({
        method: 'POST',
        path: `/timesheets/${step}`,
        body: step === 'submit' ? span : { ...span, version: period.version },
      });
      toast.success(done);
    } catch {
      // Shown below.
    }
    setAsking(false);
  };
  return (
    <div className="flex flex-col gap-2">
      {write.error ? <Alert>{write.error.message}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        {period.status === 'open' ? (
          <Can need={Permission.timesheets.periods.submit}>
            <Button
              loading={write.isPending}
              disabled={unresolved > 0}
              onClick={() =>
                unknown.length > 0 ? setAsking(true) : void act('submit', 'Period submitted')
              }
            >
              Submit period
            </Button>
            <Dialog
              title={`${drivesText(unknown.length)} will not be paid`}
              open={asking}
              onOpenChange={setAsking}
            >
              <p>
                No drive time is known between these visits, so they add no travel pay. To pay them,
                cancel and check that both addresses have an area, and that Settings has a drive
                time between those areas.
              </p>
              <UnknownDrives drives={unknown} />
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setAsking(false)}>
                  Cancel
                </Button>
                <Button
                  loading={write.isPending}
                  onClick={() => void act('submit', 'Period submitted')}
                >
                  Submit without them
                </Button>
              </div>
            </Dialog>
          </Can>
        ) : null}
        {period.status === 'submitted' ? (
          <Can need={Permission.timesheets.periods.approve}>
            <Button
              loading={write.isPending}
              onClick={() => void act('approve', 'Period approved')}
            >
              Approve
            </Button>
            <Button
              variant="outline"
              loading={write.isPending}
              onClick={() => void act('reopen', 'Period reopened')}
            >
              Reopen
            </Button>
          </Can>
        ) : null}
      </div>
    </div>
  );
}

function Body({ startsOn, endsOn }: { startsOn: string; endsOn: string }) {
  const detail = useRecord<PeriodDetail>(
    `/timesheets/period?startsOn=${startsOn}&endsOn=${endsOn}`,
  );
  const canPay = useCan(Permission.timesheets.payables.read);
  return (
    <Loaded query={detail}>
      {(period) => {
        const sum = (pick: (row: Row) => number) =>
          period.rows.reduce((total, row) => total + pick(row), 0);
        const unresolved = sum((row) => row.needsReview + row.pending);
        return (
          <>
            <PageHeader
              title={`${formatDate(period.startsOn)} to ${formatDate(period.endsOn)}`}
              action={<Actions period={period} unresolved={unresolved} />}
            />
            <div>
              <StatusBadge tone={STATUSES[period.status].tone}>
                {STATUSES[period.status].label}
              </StatusBadge>
            </div>
            {period.toDecide.length > 0 && period.status === 'open' ? (
              <>
                <Alert>
                  {period.toDecide.length === 1
                    ? '1 visit still needs'
                    : `${period.toDecide.length} visits still need`}{' '}
                  a decision or completion on the{' '}
                  <Link href="/visits" className="underline">
                    Visits page
                  </Link>{' '}
                  before this period can be submitted.
                </Alert>
                <DataTable
                  caption="Visits stopping this period"
                  rows={period.toDecide}
                  rowKey={(item) => item.visitId}
                  columns={[
                    {
                      header: 'Visit',
                      cell: (item) =>
                        `${dayLabel(item.date)} · ${timeRange(item)} · ${item.clientName}`,
                    },
                    { header: 'Caregiver', cell: (item) => item.caregiverName ?? 'Nobody' },
                    {
                      header: 'Why',
                      cell: (item) =>
                        item.state === 'pending' ? 'Not finished yet' : 'Needs a decision',
                    },
                  ]}
                />
              </>
            ) : null}
            <div>
              <Button
                variant="outline"
                size="small"
                onClick={() =>
                  void downloadCsv(
                    `/api/v1/timesheets/period/export?startsOn=${period.startsOn}&endsOn=${period.endsOn}`,
                    `timesheet-${period.startsOn}-to-${period.endsOn}.csv`,
                  ).catch(() => toast.error('The file could not be downloaded. Try again.'))
                }
              >
                Download for payroll (CSV)
              </Button>
            </div>
            {period.status === 'submitted' && period.unknownDrives.length > 0 ? (
              <>
                <Alert>
                  {drivesText(period.unknownDrives.length)} will not be paid: no drive time was
                  known when this period was submitted. To change that, an owner or admin can reopen
                  the period, set the drive time and submit it again.
                </Alert>
                <UnknownDrives drives={period.unknownDrives} />
              </>
            ) : null}
            <TravelReview period={period} />
            <Details
              items={[
                ['Employee hours', hoursText(sum((row) => row.employeePayableMinutes))],
                ['Contractor hours', hoursText(sum((row) => row.contractorPayableMinutes))],
                ['Travel between visits', hoursText(sum((row) => row.travelMinutes))],
                ['Submitted', wallText(period.submittedAt) || '—'],
                ['Approved', wallText(period.approvedAt) || '—'],
              ]}
            />
            {period.rows.length === 0 ? (
              <EmptyState title="No visits in this period" />
            ) : (
              <DataTable
                caption="Hours per caregiver"
                rows={period.rows}
                rowKey={(row) => `${row.caregiverId}:${row.engagement ?? 'none'}`}
                columns={[
                  { header: 'Caregiver', cell: (row) => row.name },
                  {
                    header: 'Engagement',
                    cell: (row) =>
                      row.engagement === 'contractor'
                        ? 'Contractor'
                        : row.engagement === 'employee'
                          ? 'Employee'
                          : '—',
                  },
                  { header: 'Visits', numeric: true, cell: (row) => row.visits },
                  {
                    header: 'Scheduled',
                    numeric: true,
                    cell: (row) => hoursText(row.scheduledMinutes),
                  },
                  { header: 'Worked', numeric: true, cell: (row) => hoursText(row.actualMinutes) },
                  {
                    header: 'Employee payable',
                    numeric: true,
                    cell: (row) => hoursText(row.employeePayableMinutes),
                  },
                  {
                    header: 'Contractor payable',
                    numeric: true,
                    cell: (row) => hoursText(row.contractorPayableMinutes),
                  },
                  {
                    header: 'Travel (paid)',
                    numeric: true,
                    cell: (row) => hoursText(row.travelMinutes),
                  },
                  {
                    header: 'Overtime (estimate)',
                    numeric: true,
                    cell: (row) => (row.overtimeMinutes ? hoursText(row.overtimeMinutes) : '—'),
                  },
                  ...(canPay
                    ? [
                        {
                          header: 'Rate',
                          numeric: true,
                          cell: (row: Row) =>
                            row.payRateCents === null
                              ? 'Not set'
                              : `${moneyText(row.payRateCents)}/h`,
                        },
                        {
                          header: 'Pay',
                          numeric: true,
                          cell: (row: Row) => moneyText(row.payCents),
                        },
                      ]
                    : []),
                ]}
              />
            )}
            <p className="text-muted-foreground">
              Employee and contractor hours are shown separately. Parocare doesn’t run payroll, so
              send these figures to your payroll provider.
            </p>
          </>
        );
      }}
    </Loaded>
  );
}

export function PeriodPage({ span }: { span: string }) {
  const canRead = useCan(Permission.timesheets.periods.read);
  const [startsOn = '', endsOn = ''] = span.split('_');
  return (
    <>
      <Link href="/timesheets" className="text-primary underline">
        Back to timesheets
      </Link>
      {canRead ? <Body startsOn={startsOn} endsOn={endsOn} /> : <NoAccessState />}
    </>
  );
}
