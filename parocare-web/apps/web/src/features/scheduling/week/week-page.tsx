'use client';

import { Can, Permission, useCan } from '@parocare/permissions';
import {
  Button,
  cn,
  Dialog,
  EmptyState,
  NoAccessState,
  PageHeader,
  SelectField,
  TextField,
} from '@parocare/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { useRecord, useWrite } from '../../records/api';
import { addDays, dayLabel, timeRange } from '../../records/clock-text';
import { Loaded } from '../../records/query-state';
import { blankToNull } from '../../records/values';
import {
  hasWarnings,
  rowsFor,
  searchVisits,
  TONE_LABELS,
  toneOf,
  type Tone,
  type View,
  type Visit,
  type Week,
} from './model';
import { PublishDialog } from './publish-dialog';
import { VisitDrawer } from './visit-drawer';
import { draftOf, emptyDraft, VisitForm, type VisitDraft } from './visit-form';

const edges: Record<Tone, string> = {
  assigned: 'border-l-primary',
  open: 'border-l-warning',
  problem: 'border-l-destructive',
  done: 'border-l-success',
  cancelled: 'border-l-border-strong opacity-60',
};

function VisitBlock({ visit, view, onOpen }: { visit: Visit; view: View; onOpen: () => void }) {
  const tone = toneOf(visit);
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'flex w-full flex-col items-start rounded-sm border border-l-4 bg-card p-2 text-left text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
        edges[tone],
      )}
    >
      <span className="font-semibold">{timeRange(visit)}</span>
      <span>{view === 'caregiver' ? visit.clientName : (visit.caregiverName ?? 'Open shift')}</span>
      <span className="text-muted-foreground">
        {TONE_LABELS[tone]}
        {visit.status === 'scheduled' && !visit.published ? ' · Draft' : ''}
      </span>
      {hasWarnings(visit) ? <span className="font-medium text-warning">⚠ Check travel</span> : null}
    </button>
  );
}

type Editing = { draft: VisitDraft; visit: Visit | null };

type Span = 'week' | 'day';

function Grid({
  week,
  view,
  days,
  search,
}: {
  week: Week;
  view: View;
  days: string[];
  search: string;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const write = useWrite();
  const canCreate = useCan(Permission.scheduling.visits.create);
  const rows = rowsFor(view, searchVisits(week.visits, search)).filter((row) =>
    row.visits.some((item) => days.includes(item.date)),
  );
  const visit = week.visits.find((item) => item.id === selected);

  async function makeOpen(target: Visit) {
    try {
      await write.mutateAsync({
        method: 'PUT',
        path: `/schedule/visits/${target.id}`,
        body: {
          locationId: target.locationId,
          startMinute: target.startMinute,
          endMinute: target.endMinute,
          service: blankToNull(target.service ?? ''),
          instructions: blankToNull(target.instructions ?? ''),
          date: target.date,
          caregiverId: null,
          scope: 'this',
          overrideReason: null,
          version: target.version,
        },
      });
      toast.success('The visit is open');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not change the visit');
    }
  }

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {canCreate ? (
          <Button
            variant="outline"
            onClick={() =>
              setEditing({
                draft: emptyDraft(week.weekStart < week.today ? week.today : week.weekStart),
                visit: null,
              })
            }
          >
            New visit
          </Button>
        ) : null}
        <Can need={Permission.scheduling.publication.publish}>
          <PublishDialog date={week.weekStart} />
        </Can>
      </div>
      {rows.length === 0 ? (
        <EmptyState
          title={search ? 'No visits match your search' : 'No visits to show'}
          {...(search ? { message: 'Try a client, caregiver or service name.' } : {})}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table
            className={cn(
              'w-full table-fixed border-collapse text-left',
              days.length > 1 && 'min-w-4xl',
            )}
          >
            <caption className="sr-only">
              {days.length > 1 ? 'Weekly schedule' : 'Daily schedule'}
            </caption>
            <thead>
              <tr className="border-b bg-muted">
                <th scope="col" className="w-36 p-2 text-xs font-semibold">
                  {view === 'caregiver' ? 'Caregiver' : 'Client'}
                </th>
                {days.map((date) => (
                  <th
                    key={date}
                    scope="col"
                    aria-current={date === week.today ? 'date' : undefined}
                    className={cn(
                      'p-2 text-xs font-semibold',
                      date === week.today && 'text-primary-hover underline',
                    )}
                  >
                    {dayLabel(date)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} className="border-b align-top last:border-0">
                  <th scope="row" className="p-2 font-medium break-words">
                    {row.label}
                  </th>
                  {days.map((date) => (
                    <td key={date} className="p-1">
                      <div className="flex flex-col gap-1">
                        {row.visits
                          .filter((item) => item.date === date)
                          .map((item) => (
                            <VisitBlock
                              key={item.id}
                              visit={item}
                              view={view}
                              onOpen={() => setSelected(item.id)}
                            />
                          ))}
                      </div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {visit && !editing ? (
        <VisitDrawer
          visit={visit}
          today={week.today}
          onClose={() => setSelected(null)}
          onEdit={(target) => setEditing({ draft: draftOf(target), visit: target })}
          onDuplicate={(target) =>
            setEditing({
              draft: {
                ...draftOf(target),
                caregiverId: '',
                date: target.date < week.today ? week.today : target.date,
              },
              visit: null,
            })
          }
          onOpenShift={(target) => void makeOpen(target)}
        />
      ) : null}
      {editing ? (
        <Dialog
          title={editing.visit ? 'Edit visit' : 'New visit'}
          description="Constraints are checked when you save."
          open
          onOpenChange={(open) => {
            if (!open) {
              setEditing(null);
            }
          }}
        >
          <VisitForm
            initial={editing.draft}
            visit={editing.visit}
            onDone={() => {
              setEditing(null);
              setSelected(null);
            }}
          />
        </Dialog>
      ) : null}
    </>
  );
}

function Schedule() {
  // The date the schedule is centred on; null is today.
  const [focus, setFocus] = useState<string | null>(null);
  const [span, setSpan] = useState<Span>('week');
  const [view, setView] = useState<View>('client');
  const [search, setSearch] = useState('');
  const week = useRecord<Week>(`/schedule/week${focus ? `?date=${focus}` : ''}`);
  return (
    <Loaded query={week}>
      {(data) => {
        const day = focus && focus >= data.weekStart && focus <= addDays(data.weekStart, 6)
          ? focus
          : data.today >= data.weekStart && data.today <= addDays(data.weekStart, 6)
            ? data.today
            : data.weekStart;
        const days =
          span === 'week'
            ? Array.from({ length: 7 }, (_, index) => addDays(data.weekStart, index))
            : [day];
        const step = span === 'week' ? 7 : 1;
        const from = span === 'week' ? data.weekStart : day;
        const unit = span === 'week' ? 'week' : 'day';
        return (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <Button
                variant="outline"
                size="icon"
                aria-label={`Previous ${unit}`}
                onClick={() => setFocus(addDays(from, -step))}
              >
                <ChevronLeft aria-hidden className="size-4" />
              </Button>
              <Button variant="outline" size="small" onClick={() => setFocus(null)}>
                {span === 'week' ? 'This week' : 'Today'}
              </Button>
              <Button
                variant="outline"
                size="icon"
                aria-label={`Next ${unit}`}
                onClick={() => setFocus(addDays(from, step))}
              >
                <ChevronRight aria-hidden className="size-4" />
              </Button>
              <p className="font-medium" aria-live="polite">
                {span === 'week'
                  ? `${dayLabel(data.weekStart)} – ${dayLabel(addDays(data.weekStart, 6))}`
                  : dayLabel(day)}
              </p>
              <SelectField
                label="Show"
                value={span}
                onChange={(event) => {
                  const next = event.target.value as Span;
                  setSpan(next);
                  if (next === 'day') setFocus(day);
                }}
                options={[
                  { value: 'week', label: 'Week' },
                  { value: 'day', label: 'Day' },
                ]}
              />
              <SelectField
                label="View"
                value={view}
                onChange={(event) => setView(event.target.value as View)}
                options={[
                  { value: 'client', label: 'Clients' },
                  { value: 'caregiver', label: 'Caregivers' },
                  { value: 'open', label: 'Open shifts' },
                  { value: 'problems', label: 'Problems' },
                ]}
              />
              <div className="w-64">
                <TextField
                  label="Search"
                  type="search"
                  placeholder="Client, caregiver or service"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
            </div>
            <Grid week={data} view={view} days={days} search={search} />
          </>
        );
      }}
    </Loaded>
  );
}

export function WeekPage() {
  const canRead = useCan(Permission.scheduling.visits.read);
  return (
    <>
      <PageHeader
        title="Schedule"
        description="See the week or a single day, create visits, assign caregivers and publish the week. Click a visit to open it."
      />
      {canRead ? <Schedule /> : <NoAccessState />}
    </>
  );
}
