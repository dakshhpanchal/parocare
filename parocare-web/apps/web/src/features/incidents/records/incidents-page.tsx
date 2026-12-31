'use client';

import { Can, Permission, useCan } from '@parocare/permissions';
import {
  DataTable,
  EmptyState,
  NoAccessState,
  PageHeader,
  Pagination,
  SelectField,
  StatusBadge,
  Tabs,
  TextField,
} from '@parocare/ui';
import Link from 'next/link';
import { useState } from 'react';

import { useRecordPage } from '../../records/api';
import { Loaded } from '../../records/query-state';
import { ReportIncident } from './incident-form';
import { wallText } from '../../records/clock-text';
import { KIND_SHORT, SEVERITIES, STATUSES, incidentNumber, type Incident } from './model';

type Filters = {
  search: string;
  kind: string;
  severity: string;
  clientId: string;
  caregiverId: string;
};
const NO_FILTERS: Filters = { search: '', kind: '', severity: '', clientId: '', caregiverId: '' };

function FilterBar({
  filters,
  onChange,
}: {
  filters: Filters;
  onChange: (filters: Filters) => void;
}) {
  const clients = useRecordPage<{ id: string; name: string }>('/clients', {
    pageSize: 100,
    direction: 'asc',
  });
  const caregivers = useRecordPage<{ id: string; name: string }>('/caregivers', {
    pageSize: 100,
    direction: 'asc',
  });
  const set = (key: keyof Filters) => (event: { target: { value: string } }) =>
    onChange({ ...filters, [key]: event.target.value });
  const any = (label: string) => ({ value: '', label });
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      <TextField
        label="Search"
        placeholder="Words, INC-12, a name"
        value={filters.search}
        onChange={set('search')}
      />
      <SelectField
        label="Type"
        value={filters.kind}
        onChange={set('kind')}
        options={[
          any('All types'),
          ...Object.entries(KIND_SHORT).map(([value, label]) => ({ value, label })),
        ]}
      />
      <SelectField
        label="Severity"
        value={filters.severity}
        onChange={set('severity')}
        options={[
          any('Any severity'),
          ...Object.entries(SEVERITIES).map(([value, { label }]) => ({ value, label })),
        ]}
      />
      <SelectField
        label="Client"
        value={filters.clientId}
        onChange={set('clientId')}
        options={[
          any('All clients'),
          ...(clients.data?.items ?? []).map((item) => ({ value: item.id, label: item.name })),
        ]}
      />
      <SelectField
        label="Caregiver"
        value={filters.caregiverId}
        onChange={set('caregiverId')}
        options={[
          any('All caregivers'),
          ...(caregivers.data?.items ?? []).map((item) => ({ value: item.id, label: item.name })),
        ]}
      />
    </div>
  );
}

function List({ status }: { status: Incident['status'] }) {
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const chosen = Object.fromEntries(
    Object.entries(filters).filter(([, value]) => value.trim() !== ''),
  );
  const incidents = useRecordPage<Incident>('/incidents', {
    status,
    page,
    pageSize: 25,
    ...chosen,
  });
  const filtered = Object.keys(chosen).length > 0;
  return (
    <>
      <FilterBar
        filters={filters}
        onChange={(next) => {
          setFilters(next);
          setPage(1);
        }}
      />
      return (
      <Loaded query={incidents}>
        {(result) =>
          result.items.length === 0 ? (
            <EmptyState
              title={
                filtered
                  ? 'Nothing matches these filters'
                  : status === 'open'
                    ? 'No open incidents'
                    : 'Nothing resolved yet'
              }
            />
          ) : (
            <>
              <DataTable
                caption={status === 'open' ? 'Open incidents' : 'Resolved incidents'}
                rows={result.items}
                rowKey={(row) => row.id}
                columns={[
                  {
                    header: 'Incident',
                    cell: (row) => (
                      <Link href={`/incidents/${row.id}`} className="text-primary underline">
                        {incidentNumber(row)} · {row.summary}
                      </Link>
                    ),
                  },
                  { header: 'Type', cell: (row) => KIND_SHORT[row.kind] },
                  {
                    header: 'Severity',
                    cell: (row) => (
                      <StatusBadge tone={SEVERITIES[row.severity].tone}>
                        {SEVERITIES[row.severity].label}
                      </StatusBadge>
                    ),
                  },
                  { header: 'Client', cell: (row) => row.clientName ?? '—' },
                  { header: 'Caregiver', cell: (row) => row.caregiverName ?? '—' },
                  { header: 'Owner', cell: (row) => row.ownerName ?? 'Nobody yet' },
                  {
                    header: 'Happened',
                    cell: (row) => wallText(row.occurredAt ?? row.reportedAt),
                  },
                  {
                    header: 'Status',
                    cell: (row) => (
                      <StatusBadge tone={STATUSES[row.status].tone}>
                        {STATUSES[row.status].label}
                      </StatusBadge>
                    ),
                  },
                ]}
              />
              <Pagination {...result.pagination} onPageChange={setPage} />
            </>
          )
        }
      </Loaded>
    </>
  );
}

export function IncidentsPage() {
  const canRead = useCan(Permission.incidents.records.read);
  return (
    <>
      <PageHeader
        title="Incidents"
        description="Record what happened, who follows it up, what was done and how it ended."
        action={
          <Can need={Permission.incidents.records.create}>
            <ReportIncident />
          </Can>
        }
      />
      {canRead ? (
        <Tabs
          label="Incidents"
          tabs={[
            { value: 'open', label: 'Open', content: <List status="open" /> },
            { value: 'resolved', label: 'Resolved', content: <List status="resolved" /> },
          ]}
        />
      ) : (
        <NoAccessState />
      )}
    </>
  );
}
