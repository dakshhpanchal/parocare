'use client';

import { Permission, useCan } from '@parocare/permissions';
import {
  DataTable,
  EmptyState,
  NoAccessState,
  PageHeader,
  Pagination,
  SelectField,
  TextField,
} from '@parocare/ui';
import { useState } from 'react';

import { useRecord, useRecordPage, type Data } from '../../records/api';
import { wallText } from '../../records/clock-text';
import { Loaded } from '../../records/query-state';

type Entry = Data<'/api/v1/agency/audit-log'>[number];
type Kind = Data<'/api/v1/agency/audit-log/kinds'>[number];
type Account = Data<'/api/v1/identity/accounts'>[number];

/** Who did what, and when, across the agency. Values are never shown, only which fields changed. */
export function AuditLogPage() {
  const canRead = useCan(Permission.agency.audit.read);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState({ actorId: '', entityType: '', from: '', to: '' });
  const chosen = Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
  const entries = useRecordPage<Entry>(
    '/agency/audit-log',
    { page, pageSize: 50, ...chosen },
    canRead && !(filters.from && filters.to && filters.from > filters.to),
  );
  const kinds = useRecord<Kind[]>('/agency/audit-log/kinds', canRead);
  const people = useRecordPage<Account>(
    '/identity/accounts',
    { pageSize: 100, sort: 'name' },
    canRead,
  );
  const set = (key: keyof typeof filters) => (event: { target: { value: string } }) => {
    setFilters({ ...filters, [key]: event.target.value });
    setPage(1);
  };
  if (!canRead) return <NoAccessState />;
  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every change made in the agency: who made it, when, and which record. Values are not shown here, only which fields changed."
      />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SelectField
          label="Person"
          value={filters.actorId}
          onChange={set('actorId')}
          options={[
            { value: '', label: 'Everyone' },
            ...(people.data?.items ?? []).map((item) => ({ value: item.id, label: item.name })),
          ]}
        />
        <SelectField
          label="Record"
          value={filters.entityType}
          onChange={set('entityType')}
          options={[{ value: '', label: 'All records' }, ...(kinds.data ?? [])]}
        />
        <TextField label="From" type="date" value={filters.from} onChange={set('from')} />
        <TextField label="To" type="date" value={filters.to} onChange={set('to')} />
      </div>
      {filters.from && filters.to && filters.from > filters.to ? (
        <p role="alert" className="text-sm text-destructive">
          The “From” date is after the “To” date.
        </p>
      ) : (
        <Loaded query={entries}>
          {(result) =>
            result.items.length === 0 ? (
              <EmptyState title="Nothing recorded for these filters" />
            ) : (
              <>
                <DataTable
                  caption="Audit log"
                  rows={result.items}
                  rowKey={(row) => row.id}
                  columns={[
                    { header: 'When', cell: (row) => wallText(row.at) },
                    { header: 'Who', cell: (row) => row.actorName },
                    { header: 'What', cell: (row) => `${row.action} · ${row.what}` },
                    {
                      header: 'Fields changed',
                      cell: (row) => (row.fields.length > 0 ? row.fields.join(', ') : '—'),
                    },
                  ]}
                />
                <Pagination {...result.pagination} onPageChange={setPage} />
              </>
            )
          }
        </Loaded>
      )}
    </>
  );
}
