'use client';

import { Permission, useCan } from '@parocare/permissions';
import {
  Button,
  DataTable,
  EmptyState,
  NoAccessState,
  PageHeader,
  SelectField,
  StatusBadge,
  Tabs,
  TextField,
} from '@parocare/ui';
import { useState } from 'react';
import { toast } from 'sonner';

import { useRecord, useWrite } from '../../records/api';
import { dayLabel, durationText, timeRange } from '../../records/clock-text';
import { Loaded } from '../../records/query-state';
import { ACTIONS, type Checked } from './model';
import { ReviewDialog } from './review-dialog';

const ISSUES = [
  { value: '', label: 'Every issue' },
  { value: 'missed', label: 'No clock-in' },
  { value: 'missingClockOut', label: 'No clock-out' },
  { value: 'lateStart', label: 'Late start' },
  { value: 'earlyStart', label: 'Clocked in early' },
  { value: 'earlyFinish', label: 'Left early' },
  { value: 'short', label: 'Shorter than scheduled' },
  { value: 'long', label: 'Longer than scheduled' },
  { value: 'notCovered', label: 'Nobody assigned' },
];

/** Both clock times are there, so the visit can be accepted as clocked without a form. */
const acceptable = (row: Checked) =>
  row.outcome.state === 'needsReview' &&
  row.outcome.actualMinutes !== null &&
  row.visit.caregiverId !== null;

function Queue({ state }: { state: 'open' | 'reviewed' }) {
  const items = useRecord<Checked[]>(`/verification/exceptions?state=${state}`);
  const canReview = useCan(Permission.verification.exceptions.review);
  const write = useWrite();
  const [search, setSearch] = useState('');
  const [issue, setIssue] = useState('');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);

  async function acceptChosen(rows: readonly Checked[]) {
    setBusy(true);
    let done = 0;
    const failed: string[] = [];
    for (const row of rows.filter((item) => chosen.has(item.visit.id))) {
      try {
        await write.mutateAsync({
          method: 'POST',
          path: `/verification/visits/${row.visit.id}/review`,
          body: { action: 'accepted', reason: 'Accepted as clocked', version: row.visit.version },
        });
        done += 1;
      } catch {
        failed.push(`${dayLabel(row.visit.date)} ${row.visit.clientName}`);
      }
    }
    setBusy(false);
    setChosen(new Set());
    if (done > 0) toast.success(`${done} ${done === 1 ? 'visit' : 'visits'} accepted as clocked`);
    if (failed.length > 0) toast.error(`Not accepted, open them one by one: ${failed.join(', ')}`);
  }

  return (
    <Loaded query={items}>
      {(all) => {
        const needle = search.trim().toLowerCase();
        const rows = all.filter(
          ({ visit, outcome }) =>
            (!needle ||
              visit.clientName.toLowerCase().includes(needle) ||
              (visit.caregiverName ?? '').toLowerCase().includes(needle)) &&
            (!issue || outcome.exceptions.some((item) => item.code === issue)),
        );
        const selectable = rows.filter(acceptable);
        const picked = selectable.filter((row) => chosen.has(row.visit.id));
        const toggle = (id: string, on: boolean) =>
          setChosen((current) => {
            const next = new Set(current);
            if (on) next.add(id);
            else next.delete(id);
            return next;
          });
        return all.length === 0 ? (
          <EmptyState
            title={state === 'open' ? 'Nothing to review' : 'No decisions yet'}
            message="Covers the last two months."
          />
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-64">
                <TextField
                  label="Client or caregiver"
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
              <div className="w-56">
                <SelectField
                  label="Issue"
                  value={issue}
                  onChange={(event) => setIssue(event.target.value)}
                  options={ISSUES}
                />
              </div>
              {state === 'open' && canReview && selectable.length > 0 ? (
                <Button
                  variant="outline"
                  disabled={picked.length === 0}
                  loading={busy}
                  onClick={() => void acceptChosen(picked)}
                >
                  Accept {picked.length || ''} as clocked
                </Button>
              ) : null}
            </div>
            <p className="text-muted-foreground">
              {rows.length} of {all.length} {all.length === 1 ? 'visit' : 'visits'} shown.
              {state === 'open'
                ? ' Only visits with something to check are here; visits that ran as scheduled are not.'
                : ''}
            </p>
            <DataTable
              caption={state === 'open' ? 'Visits to review' : 'Reviewed visits'}
              rows={rows}
              rowKey={(row) => row.visit.id}
              columns={[
                ...(state === 'open' && canReview
                  ? [
                      {
                        header: 'Pick',
                        cell: (row: Checked) =>
                          acceptable(row) ? (
                            <input
                              type="checkbox"
                              className="size-4 accent-primary"
                              aria-label={`Pick ${dayLabel(row.visit.date)} ${row.visit.clientName}`}
                              checked={chosen.has(row.visit.id)}
                              onChange={(event) => toggle(row.visit.id, event.target.checked)}
                            />
                          ) : null,
                      },
                    ]
                  : []),
                {
                  header: 'Visit',
                  cell: ({ visit }) =>
                    `${dayLabel(visit.date)} · ${visit.clientName} / ${visit.caregiverName ?? 'nobody'}`,
                },
                {
                  header: 'Issue',
                  cell: ({ outcome }) =>
                    outcome.exceptions.map((item) => item.message).join('. ') || '—',
                },
                { header: 'Scheduled', cell: ({ visit }) => timeRange(visit) },
                {
                  header: 'Actual',
                  numeric: true,
                  cell: ({ outcome }) =>
                    outcome.actualMinutes === null ? '—' : durationText(outcome.actualMinutes),
                },
                {
                  header: 'Status',
                  cell: ({ outcome }) =>
                    outcome.review && outcome.state === 'reviewed' ? (
                      <StatusBadge tone="success">{ACTIONS[outcome.review.action]}</StatusBadge>
                    ) : (
                      <StatusBadge tone="warning">Needs review</StatusBadge>
                    ),
                },
                ...(canReview
                  ? [
                      {
                        header: 'Actions',
                        cell: ({ visit }: Checked) => (
                          <ReviewDialog
                            visitId={visit.id}
                            label={`${dayLabel(visit.date)} ${visit.clientName}`}
                          />
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        );
      }}
    </Loaded>
  );
}

export function VisitsPage() {
  const canRead = useCan(Permission.verification.exceptions.read);
  return (
    <>
      <PageHeader
        title="Visit verification"
        description="Late starts, early finishes, missed visits and missing clock-outs. Corrections keep the original record."
      />
      {canRead ? (
        <Tabs
          label="Verification"
          tabs={[
            { value: 'open', label: 'To review', content: <Queue state="open" /> },
            { value: 'reviewed', label: 'Reviewed', content: <Queue state="reviewed" /> },
          ]}
        />
      ) : (
        <NoAccessState />
      )}
    </>
  );
}
