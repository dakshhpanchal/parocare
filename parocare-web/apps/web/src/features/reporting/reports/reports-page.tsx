'use client';

import { Permission, useCan, useCanAll } from '@parocare/permissions';
import {
  Button,
  DataTable,
  EmptyState,
  LoadingState,
  PageHeader,
  Pagination,
  SelectField,
  Tabs,
  TextField,
} from '@parocare/ui';
import { useSearchParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';

import { useRecord, useRecordPage } from '../../records/api';
import { addDays, dayLabel, hoursText } from '../../records/clock-text';
import { downloadCsv } from '../../records/download';
import { moneyText } from '../../records/money';
import { formatDate } from '../../records/values';

type ReportItem = Record<string, unknown>;
type Range = { from: string; to: string };

const REPORTS = [
  { key: 'visit-counts', label: 'Visits by status' },
  { key: 'approved-work-hours', label: 'Approved work hours' },
  { key: 'continuity', label: 'Continuity of care' },
  { key: 'replacement-activity', label: 'Call-offs and replacements' },
  { key: 'credential-status', label: 'Credentials' },
  { key: 'timesheets-drafts', label: 'Timesheets and invoice drafts' },
] as const;
type ReportKey = (typeof REPORTS)[number]['key'];

/** Plain words for stored codes. */
const WORDS: Record<string, string> = {
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
  employee: 'Employee',
  contractor: 'Contractor',
  pending: 'Waiting for an answer',
  accepted: 'Accepted, not confirmed',
  declined: 'Declined',
  expired: 'No answer in time',
  confirmed: 'Confirmed',
  withdrawn: 'Withdrawn',
  submitted: 'Submitted',
  approved: 'Approved',
  draft: 'Draft',
  ready: 'Ready',
  void: 'Void',
  timesheet_period: 'Timesheet',
  invoice_drafts: 'Invoice drafts',
};
const CREDENTIAL_WORDS: Record<string, string> = {
  valid: 'Valid',
  expiring: 'Expiring soon',
  expired: 'Expired',
  notYetValid: 'Not valid yet',
  missing: 'Missing',
};
const word = (value: unknown) => (value ? (WORDS[String(value)] ?? String(value)) : '—');
const text = (value: unknown) => (value === null || value === undefined || value === '' ? '—' : String(value));
const date = (value: unknown) => (typeof value === 'string' && value ? formatDate(value) : '—');

type Column = { header: string; numeric?: boolean; cell: (row: ReportItem) => ReactNode };

/** The same columns as the downloaded file, in the same order. */
const COLUMNS: Record<ReportKey, Column[]> = {
  'visit-counts': [
    { header: 'Status', cell: (row) => word(row.status) },
    { header: 'Visits', numeric: true, cell: (row) => text(row.count) },
  ],
  'approved-work-hours': [
    { header: 'Caregiver', cell: (row) => text(row.caregiverName) },
    { header: 'Engagement', cell: (row) => word(row.engagement) },
    { header: 'Pay period', cell: (row) => `${date(row.startsOn)} to ${date(row.endsOn)}` },
    { header: 'Approved payable hours', numeric: true, cell: (row) => hoursText(Number(row.payableMinutes ?? 0)) },
  ],
  continuity: [
    { header: 'Client', cell: (row) => text(row.clientName) },
    { header: 'Completed visits', numeric: true, cell: (row) => text(row.completedVisits) },
    { header: 'Completed visits with a caregiver', numeric: true, cell: (row) => text(row.assignedCompletedVisits) },
    { header: 'Visits by the most frequent caregiver', numeric: true, cell: (row) => text(row.maxCaregiverVisits) },
    { header: 'Continuity', numeric: true, cell: (row) => `${text(row.continuityRate)}%` },
  ],
  'replacement-activity': [
    { header: 'Visit date', cell: (row) => (typeof row.visitDate === 'string' ? dayLabel(row.visitDate) : '—') },
    { header: 'Called off by', cell: (row) => text(row.callOffCaregiverName) },
    { header: 'Call-off reason', cell: (row) => text(row.callOffReason) },
    { header: 'Offers', cell: (row) => text(row.offerSummary) },
  ],
  'credential-status': [
    { header: 'Caregiver', cell: (row) => text(row.caregiverName) },
    { header: 'Credential', cell: (row) => text(row.credentialTypeName) },
    { header: 'Mandatory', cell: (row) => (row.mandatory ? 'Yes' : 'No') },
    { header: 'Status', cell: (row) => CREDENTIAL_WORDS[String(row.status)] ?? text(row.status) },
    { header: 'Reference', cell: (row) => text(row.reference) },
    { header: 'Issued on', cell: (row) => date(row.issuedOn) },
    { header: 'Expires on', cell: (row) => date(row.expiresOn) },
  ],
  'timesheets-drafts': [
    { header: 'Kind', cell: (row) => word(row.kind) },
    { header: 'Status', cell: (row) => word(row.status) },
    {
      header: 'Dates',
      cell: (row) => (row.startsOn ? `${date(row.startsOn)} to ${date(row.endsOn)}` : '—'),
    },
    { header: 'Drafts', numeric: true, cell: (row) => (row.kind === 'timesheet_period' ? '—' : text(row.draftCount)) },
    {
      header: 'Billable hours',
      numeric: true,
      cell: (row) => (row.kind === 'timesheet_period' ? '—' : hoursText(Number(row.billableMinutes ?? 0))),
    },
    {
      header: 'Total',
      numeric: true,
      cell: (row) => (row.kind === 'timesheet_period' ? '—' : moneyText(Number(row.totalCents ?? 0))),
    },
  ],
};

/** What each report counts, so nobody has to guess why a number is empty. */
const NOTES: Partial<Record<ReportKey, string>> = {
  'approved-work-hours': 'Only pay periods that have been approved are counted. Open and submitted periods are on the Timesheets page.',
  'timesheets-drafts': 'A pay period appears here once it is submitted. Invoice drafts are totalled by status.',
  continuity: 'Of each client’s completed visits, the share done by the caregiver who did the most of them.',
  'credential-status': 'As of today, whatever period is chosen.',
};

/** One row per call-off: several offers for the same visit are summed up, not repeated. */
function byCallOff(rows: ReportItem[]): ReportItem[] {
  const grouped = new Map<string, ReportItem & { statuses: string[] }>();
  for (const row of rows) {
    const key = String(row.callOffId ?? row.visitId);
    const entry = grouped.get(key) ?? { ...row, statuses: [] };
    if (row.offerId) entry.statuses.push(word(row.effectiveOfferStatus ?? row.offerStatus));
    grouped.set(key, entry);
  }
  return [...grouped.values()].map((row) => ({
    ...row,
    offerSummary:
      row.statuses.length === 0
        ? 'No offer sent'
        : `${row.statuses.length} sent: ${[...new Set(row.statuses)].join(', ').toLowerCase()}`,
  }));
}

function today(): string {
  return new Date().toLocaleDateString('en-CA');
}

const PRESETS = [
  { value: 'week', label: 'This week' },
  { value: 'fortnight', label: 'Last 14 days' },
  { value: 'month', label: 'This month' },
  { value: 'lastMonth', label: 'Last month' },
  { value: 'all', label: 'All dates' },
  { value: 'custom', label: 'Choose dates' },
];

function presetRange(preset: string, now: string): Range {
  const weekday = (new Date(`${now}T00:00:00Z`).getUTCDay() + 6) % 7;
  const firstOfMonth = `${now.slice(0, 8)}01`;
  if (preset === 'week') return { from: addDays(now, -weekday), to: addDays(now, 6 - weekday) };
  if (preset === 'fortnight') return { from: addDays(now, -13), to: now };
  if (preset === 'month') return { from: firstOfMonth, to: now };
  if (preset === 'lastMonth') {
    const last = addDays(firstOfMonth, -1);
    return { from: `${last.slice(0, 8)}01`, to: last };
  }
  return { from: '', to: '' };
}

function query(range: Range): string {
  return [range.from ? `from=${range.from}` : '', range.to ? `to=${range.to}` : '']
    .filter(Boolean)
    .join('&');
}

function PeriodPicker({ range, onChange }: { range: Range; onChange: (range: Range) => void }) {
  const [preset, setPreset] = useState('month');
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="w-48">
        <SelectField
          label="Period"
          value={preset}
          options={PRESETS}
          onChange={(event) => {
            setPreset(event.target.value);
            if (event.target.value !== 'custom') onChange(presetRange(event.target.value, today()));
          }}
        />
      </div>
      {preset === 'custom' ? (
        <>
          <div className="w-44">
            <TextField
              label="From"
              type="date"
              value={range.from}
              onChange={(event) => onChange({ ...range, from: event.target.value })}
            />
          </div>
          <div className="w-44">
            <TextField
              label="To"
              type="date"
              value={range.to}
              onChange={(event) => onChange({ ...range, to: event.target.value })}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}

export function ExportButton({ report, range }: { report: ReportKey; range: Range }) {
  const canExport = useCan(Permission.reporting.exports.create);
  const [exportError, setExportError] = useState<string | null>(null);
  if (!canExport) return null;
  const search = query(range);
  return (
    <>
      <Button
        variant="outline"
        onClick={async () => {
          setExportError(null);
          try {
            await downloadCsv(
              `/api/v1/reporting/reports/${report}/export${search ? `?${search}` : ''}`,
              `${report}-${range.from || 'start'}-to-${range.to || 'today'}.csv`,
            );
          } catch (error) {
            setExportError(error instanceof Error ? error.message : 'Could not export the report');
          }
        }}
      >
        Download CSV for this period
      </Button>
      {exportError ? <p role="alert" className="mt-2 text-sm text-destructive">{exportError}</p> : null}
    </>
  );
}

function Report({ report, range }: { report: ReportKey; range: Range }) {
  const [page, setPage] = useState(1);
  const search = query(range);
  const paged = useRecordPage<ReportItem>(
    `/reporting/reports/${report}`,
    {
      page,
      pageSize: 25,
      ...(range.from ? { from: range.from } : {}),
      ...(range.to ? { to: range.to } : {}),
    },
    report !== 'continuity',
  );
  const continuity = useRecord<{
    items: ReportItem[];
    pagination: { page: number; pageSize: number; totalItems: number };
  }>(`/reporting/reports/continuity?page=${page}&pageSize=25${search ? `&${search}` : ''}`, report === 'continuity');
  const result = report === 'continuity' ? continuity : paged;
  if (result.error) return <EmptyState title="Could not load report" message={result.error.message} />;
  if (!result.data) return <LoadingState />;
  const data = report === 'replacement-activity' ? byCallOff(result.data.items) : result.data.items;
  return (
    <>
      {NOTES[report] ? <p className="text-sm text-muted-foreground">{NOTES[report]}</p> : null}
      {data.length === 0 ? (
        <EmptyState title="Nothing in this period" message="Choose a longer period to see more." />
      ) : (
        <>
          <DataTable
            caption={REPORTS.find((item) => item.key === report)?.label ?? report}
            rows={data}
            rowKey={(row: ReportItem) =>
              String(row.callOffId ?? row.id ?? row.clientId ?? `${String(row.kind)}${String(row.status)}${String(row.startsOn)}${String(row.caregiverId)}${String(row.credentialTypeName)}`)
            }
            columns={COLUMNS[report]}
          />
          <Pagination {...result.data.pagination} onPageChange={setPage} />
        </>
      )}
    </>
  );
}

export function ReportsPage() {
  const canRead = useCan(Permission.reporting.dashboard.read);
  // The dashboard links straight to one report, e.g. ?report=credential-status.
  const initial = useSearchParams().get('report');
  const [range, setRange] = useState<Range>(() => presetRange('month', today()));
  const canVisitCounts = useCanAll([Permission.scheduling.visits.read]);
  const canApprovedWorkHours = useCanAll([
    Permission.timesheets.periods.read,
    Permission.timesheets.payables.read,
  ]);
  const canContinuity = useCanAll([
    Permission.scheduling.visits.read,
    Permission.caregivers.profiles.read,
    Permission.clients.records.read,
  ]);
  const canReplacementActivity = useCanAll([
    Permission.coverage.callOffs.read,
    Permission.coverage.offers.read,
  ]);
  const canCredentialStatus = useCanAll([Permission.caregivers.credentials.read]);
  const canTimesheetsDrafts = useCanAll([
    Permission.timesheets.periods.read,
    Permission.billing.drafts.read,
  ]);
  if (!canRead) return <><PageHeader title="Reports" description="Predefined agency reports" /><EmptyState title="No report access" message="Ask an owner or admin for reporting access." /></>;
  const allowed: Record<ReportKey, boolean> = {
    'visit-counts': canVisitCounts,
    'approved-work-hours': canApprovedWorkHours,
    continuity: canContinuity,
    'replacement-activity': canReplacementActivity,
    'credential-status': canCredentialStatus,
    'timesheets-drafts': canTimesheetsDrafts,
  };
  const accessibleReports = REPORTS.filter((report) => allowed[report.key]);
  const invalid = range.from && range.to && range.from > range.to;
  return (
    <>
      <PageHeader title="Reports" description="Six fixed operational reports, for the period you choose" />
      <PeriodPicker range={range} onChange={setRange} />
      {invalid ? <p role="alert" className="text-sm text-destructive">The “From” date is after the “To” date.</p> : null}
      {accessibleReports.length === 0 ? (
        <EmptyState
          title="No reports available"
          message="Your account does not have the source permissions needed to view any reports."
        />
      ) : invalid ? null : (
        <Tabs
          key={initial ?? 'first'}
          label="Report"
          initial={initial}
          tabs={accessibleReports.map((report) => ({
            value: report.key,
            label: report.label,
            content: (
              <>
                <div className="flex justify-end">
                  <ExportButton report={report.key} range={range} />
                </div>
                <Report key={query(range)} report={report.key} range={range} />
              </>
            ),
          }))}
        />
      )}
    </>
  );
}
