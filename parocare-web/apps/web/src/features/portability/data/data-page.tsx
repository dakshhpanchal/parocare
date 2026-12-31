'use client';

import { ApiError } from '@parocare/api';
import { Permission, useCan } from '@parocare/permissions';
import {
  Alert,
  Button,
  DataTable,
  NoAccessState,
  PageHeader,
  SelectField,
  StatusBadge,
  TextField,
  type StatusTone,
} from '@parocare/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ChangeEvent } from 'react';

import { api } from '@/lib/api';

import type { Data } from '../../records/api';
import { downloadCsv, saveFile } from '../../records/download';

type Kind = 'clients' | 'caregivers';
type Report = Data<'/api/v1/imports/clients', 'post'>;
type Row = Report['rows'][number];

/** The columns an import reads. Only `name` is required; the rest may be left out or blank. */
const TEMPLATES: Record<Kind, { columns: string[]; example: string[]; notes: string }> = {
  clients: {
    columns: [
      'name',
      'preferred_name',
      'date_of_birth',
      'status',
      'service_notes',
      'contact_name',
      'contact_relationship',
      'contact_phone',
      'contact_email',
      'contact_can_authorize',
      'address_line1',
      'address_line2',
      'city',
      'province',
      'postal_code',
      'access_notes',
      'service_type',
      'service_frequency',
      'preferences',
      'care_notes',
    ],
    example: [
      'Margaret Chen',
      'Maggie',
      '1942-03-12',
      'active',
      '',
      'David Chen',
      'Son',
      '604-555-0100',
      'david@example.com',
      'yes',
      '1412 Oak Street',
      '',
      'Vancouver',
      'BC',
      'V6H 1C1',
      'Side door',
      'Personal care',
      'Weekdays, mornings',
      'Prefers Cantonese speakers',
      '',
    ],
    notes:
      'Status is inquiry or active (blank means inquiry). Dates are YYYY-MM-DD. An address needs address line1, city and postal code. An active client needs an address and a contact with a phone number or email. Each client gets one primary contact and one home address.',
  },
  caregivers: {
    columns: [
      'name',
      'email',
      'phone',
      'status',
      'skills',
      'service_areas',
      'preferred_weekly_hours',
      'work_preferences',
      'engagement_type',
      'engagement_start',
    ],
    example: [
      'Asha Patel',
      'asha@example.com',
      '604-555-0110',
      'active',
      'Lifting; Dementia care',
      'Vancouver; Burnaby',
      '30',
      'Mornings only',
      'employee',
      '2026-01-05',
    ],
    notes:
      'Status is onboarding, active, on_leave or inactive (blank means onboarding). A phone number is required. Separate skills and service areas with semicolons; each skill has to be in your skill list first. Engagement type is employee or contractor, with its start date. Credentials and availability are added afterwards on each profile.',
  },
};

const ROW_TONES: Record<Row['status'], { label: string; tone: StatusTone }> = {
  ready: { label: 'Ready', tone: 'success' },
  duplicate: { label: 'Possible duplicate', tone: 'warning' },
  error: { label: 'Needs fixing', tone: 'error' },
};

function templateFile(kind: Kind): Blob {
  const { columns, example } = TEMPLATES[kind];
  const quote = (value: string) =>
    /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  const lines = [columns.join(','), example.map(quote).join(',')];
  return new Blob([`${lines.join('\r\n')}\r\n`], { type: 'text/csv' });
}

function message(error: unknown, fallback: string): string {
  return error instanceof ApiError || error instanceof Error ? error.message : fallback;
}

function ImportSection() {
  const canClients = useCan(Permission.clients.records.create);
  const canCaregivers = useCan(Permission.caregivers.profiles.create);
  const kinds = [
    ...(canClients ? [{ value: 'clients', label: 'Clients' }] : []),
    ...(canCaregivers ? [{ value: 'caregivers', label: 'Caregivers' }] : []),
  ];
  const [kind, setKind] = useState<Kind>(canClients ? 'clients' : 'caregivers');
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  if (kinds.length === 0) return null;

  const reset = () => {
    setReport(null);
    setDone(null);
    setError(null);
  };

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    reset();
    const chosen = event.target.files?.[0];
    if (!chosen) {
      setFile(null);
      return;
    }
    if (chosen.size > 1_000_000) {
      setFile(null);
      setError('The file is larger than 1 MB. Split it into smaller files.');
      return;
    }
    setFile({ name: chosen.name, text: await chosen.text() });
  }

  async function send(commit: boolean) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.post<Report>(`/api/v1/imports/${kind}`, { csv: file.text, commit });
      setReport(result);
      if (commit) {
        setDone(result.created);
        await queryClient.invalidateQueries({ queryKey: ['records'] });
      }
    } catch (failure) {
      setError(message(failure, 'The file could not be checked.'));
    } finally {
      setBusy(false);
    }
  }

  const columns = [
    { header: 'Line', cell: (row: Row) => String(row.line) },
    { header: 'Name', cell: (row: Row) => row.label || '—' },
    {
      header: 'Result',
      cell: (row: Row) => (
        <StatusBadge tone={ROW_TONES[row.status].tone}>{ROW_TONES[row.status].label}</StatusBadge>
      ),
    },
    {
      header: 'Details',
      cell: (row: Row) => (row.problems.length > 0 ? row.problems.join('; ') : '—'),
    },
  ];

  return (
    <section aria-labelledby="import-heading" className="flex flex-col gap-4">
      <div>
        <h2 id="import-heading" className="text-lg font-semibold">
          Import from a spreadsheet
        </h2>
        <p className="text-sm text-muted-foreground">
          Save your sheet as CSV with the template’s column names. Parocare checks every row first
          and saves nothing until you confirm. Rows that need fixing or look like duplicates are
          skipped.
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <div className="w-48">
          <SelectField
            label="What to import"
            options={kinds}
            value={kind}
            onChange={(event) => {
              setKind(event.target.value as Kind);
              reset();
            }}
          />
        </div>
        <Button
          variant="outline"
          onClick={() => saveFile(templateFile(kind), `${kind}-template.csv`)}
        >
          Download template
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">{TEMPLATES[kind].notes}</p>
      <div className="max-w-md">
        <TextField
          label="CSV file"
          type="file"
          accept=".csv,text/csv"
          onChange={(event) => void choose(event)}
        />
      </div>
      <div className="flex flex-wrap gap-3">
        <Button disabled={!file} loading={busy && !report} onClick={() => void send(false)}>
          Check file
        </Button>
        {report && done === null && report.problems.length === 0 && report.ready > 0 ? (
          <Button loading={busy} onClick={() => void send(true)}>
            Import {report.ready} ready {report.ready === 1 ? 'row' : 'rows'}
          </Button>
        ) : null}
      </div>
      {error ? <Alert>{error}</Alert> : null}
      {done !== null ? (
        <Alert tone="success">
          Imported {done} {kind}. Skipped rows are listed below; fix them in your sheet and import
          that file again.
        </Alert>
      ) : null}
      {report && report.problems.length > 0 ? (
        <Alert>
          The file cannot be imported: {report.problems.join('. ')}. Use the template’s column
          names.
        </Alert>
      ) : null}
      {report && report.problems.length === 0 ? (
        <>
          <p className="text-sm" role="status">
            {file?.name}: {report.ready} ready, {report.duplicates} possible duplicates,{' '}
            {report.errors} need fixing.
          </p>
          <DataTable
            caption="Rows in the file"
            columns={columns}
            rows={report.rows}
            rowKey={(row) => String(row.line)}
          />
        </>
      ) : null}
    </section>
  );
}

function ExportSection() {
  const canExport = useCan(Permission.reporting.exports.create);
  const canClients = useCan(Permission.clients.records.read);
  const canCaregivers = useCan(Permission.caregivers.profiles.read);
  const canVisits = useCan(Permission.scheduling.visits.read);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  if (!canExport) return null;

  async function download(key: string, path: string, name: string) {
    setBusy(key);
    setError(null);
    try {
      await downloadCsv(path, name);
    } catch (failure) {
      setError(message(failure, 'Could not download the file.'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="export-heading" className="flex flex-col gap-4">
      <div>
        <h2 id="export-heading" className="text-lg font-semibold">
          Export your records
        </h2>
        <p className="text-sm text-muted-foreground">
          Download your agency’s records as CSV. Client and caregiver files use the same columns as
          the import templates. Each export is recorded in the audit log.
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        {canClients ? (
          <Button
            variant="outline"
            loading={busy === 'clients'}
            onClick={() => void download('clients', '/api/v1/exports/clients', 'clients.csv')}
          >
            Export clients
          </Button>
        ) : null}
        {canCaregivers ? (
          <Button
            variant="outline"
            loading={busy === 'caregivers'}
            onClick={() =>
              void download('caregivers', '/api/v1/exports/caregivers', 'caregivers.csv')
            }
          >
            Export caregivers
          </Button>
        ) : null}
      </div>
      {canVisits ? (
        <div className="flex flex-wrap items-end gap-3">
          <TextField
            label="Visits from"
            type="date"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
          />
          <TextField
            label="Visits to"
            type="date"
            value={to}
            onChange={(event) => setTo(event.target.value)}
          />
          <Button
            variant="outline"
            disabled={!from || !to}
            loading={busy === 'visits'}
            onClick={() =>
              void download(
                'visits',
                `/api/v1/exports/visits?from=${from}&to=${to}`,
                `visits-${from}-to-${to}.csv`,
              )
            }
          >
            Export visits
          </Button>
        </div>
      ) : null}
      {error ? <Alert>{error}</Alert> : null}
    </section>
  );
}

export function DataPage() {
  const canImport = useCan(Permission.clients.records.create);
  const canImportCaregivers = useCan(Permission.caregivers.profiles.create);
  const canExport = useCan(Permission.reporting.exports.create);
  if (!canImport && !canImportCaregivers && !canExport) {
    return <NoAccessState title="You don’t have import or export access" />;
  }
  return (
    <div className="flex flex-col gap-10">
      <PageHeader
        title="Import and export"
        description="Bring in clients and caregivers from your existing sheets, and take your records with you."
      />
      <ImportSection />
      <ExportSection />
    </div>
  );
}
