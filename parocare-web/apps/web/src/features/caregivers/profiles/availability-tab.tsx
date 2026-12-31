'use client';

import { Permission, useCan } from '@parocare/permissions';
import { Alert, Button, CheckboxField, SelectField, TextField } from '@parocare/ui';
import { useState } from 'react';
import { toast } from 'sonner';

import { useOwnRecord, useRecord, useWrite } from '../../records/api';
import { useMounted, type Draft } from '../../records/draft';
import { Loaded } from '../../records/query-state';
import type { Availability } from './model';
import {
  ALL_DAY,
  endsAtMidnight,
  exceptionName,
  fromRows,
  problemsIn,
  toRows,
  WEEKDAYS,
  weeklyName,
  WORKING_DAY,
} from './time';

/** Rows keep a key of their own so removing one does not move another's input. */
function keyed<T>(rows: readonly T[]) {
  return rows.map((row) => ({ ...row, key: crypto.randomUUID() }));
}

function editable(saved: Availability) {
  const rows = toRows(saved);
  return { weekly: keyed(rows.weekly), exceptions: keyed(rows.exceptions) };
}

type Rows = ReturnType<typeof editable>;
type WeeklyRow = Rows['weekly'][number];
type ExceptionRow = Rows['exceptions'][number];
type TimesOf = Pick<WeeklyRow, 'allDay' | 'start' | 'end'>;

function Times({ row, onChange }: { row: TimesOf; onChange: (patch: Partial<TimesOf>) => void }) {
  return (
    <>
      {row.allDay ? null : (
        <>
          <TextField
            label="From"
            type="time"
            value={row.start}
            onChange={(event) => onChange({ start: event.target.value })}
          />
          <TextField
            label="Until"
            type="time"
            value={row.end}
            {...(endsAtMidnight(row) ? { hint: 'Midnight, at the end of the day' } : {})}
            onChange={(event) => onChange({ end: event.target.value })}
          />
        </>
      )}
      <CheckboxField
        label="All day"
        checked={row.allDay}
        onChange={(event) => onChange(event.target.checked ? ALL_DAY : WORKING_DAY)}
      />
    </>
  );
}

/** Edits made to one saved version. They come back only if that is still what is saved. */
function draftOf(draft: Draft | undefined, saved: Availability): Rows | undefined {
  const kept = draft?.read() as { saved: string; rows: Rows } | undefined;
  return kept?.saved === JSON.stringify(saved) ? kept.rows : undefined;
}

function Editor({
  path,
  saved,
  permission,
  draft,
}: {
  path: string;
  saved: Availability;
  permission: string;
  draft?: Draft;
}) {
  const canUpdate = useCan(permission);
  const write = useWrite();
  const mounted = useMounted();
  const [rows, setRows] = useState(() => draftOf(draft, saved) ?? editable(saved));
  const { weekly, exceptions } = rows;
  const edit = (patch: Partial<Rows>) => {
    const next = { ...rows, ...patch };
    setRows(next);
    draft?.write({ saved: JSON.stringify(saved), rows: next });
  };
  const setWeekly = (next: Rows['weekly']) => edit({ weekly: next });
  const setExceptions = (next: Rows['exceptions']) => edit({ exceptions: next });
  const [problems, setProblems] = useState<string[]>([]);

  const change = <T extends { key: string }>(rows: T[], key: string, patch: Partial<T>) =>
    rows.map((row) => (row.key === key ? { ...row, ...patch } : row));

  async function save() {
    const body = fromRows(weekly, exceptions);
    setProblems(problemsIn(weekly, exceptions));
    if (!body) {
      return;
    }
    try {
      await write.mutateAsync({
        method: 'PUT',
        path,
        body: { ...body, version: saved.version },
      });
      draft?.clear();
      toast.success('Availability saved');
    } catch (error) {
      // Shown below, unless the form was hidden while it was sending.
      if (draft && !mounted.current) {
        toast.error(`Not saved. ${(error as Error).message}`);
      }
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {problems.length > 0 ? (
        <Alert>
          {problems.map((problem) => (
            <span key={problem} className="block">
              {problem}
            </span>
          ))}
        </Alert>
      ) : null}
      {write.error ? <Alert>{write.error.message}</Alert> : null}
      <fieldset disabled={!canUpdate} className="flex flex-col gap-3 rounded-lg border bg-card p-4">
        <legend className="px-1 font-semibold">Weekly pattern</legend>
        {weekly.length === 0 ? (
          <p className="text-muted-foreground">No weekly availability recorded</p>
        ) : null}
        {weekly.map((row, index) => (
          <div
            key={row.key}
            role="group"
            aria-label={weeklyName(row, index)}
            className="flex flex-wrap items-start gap-3"
          >
            <SelectField
              label="Day"
              value={row.weekday}
              options={WEEKDAYS.map((label, value) => ({ value: String(value), label }))}
              onChange={(event) =>
                setWeekly(change(weekly, row.key, { weekday: Number(event.target.value) }))
              }
            />
            <Times
              row={row}
              onChange={(patch) => setWeekly(change<WeeklyRow>(weekly, row.key, patch))}
            />
            <Button
              variant="ghost"
              size="small"
              aria-label={`Remove day ${index + 1}`}
              onClick={() => setWeekly(weekly.filter((item) => item.key !== row.key))}
            >
              Remove
            </Button>
          </div>
        ))}
        <div>
          <Button
            variant="outline"
            size="small"
            onClick={() => setWeekly([...weekly, ...keyed([{ weekday: 1, ...WORKING_DAY }])])}
          >
            Add day
          </Button>
        </div>
      </fieldset>
      <fieldset disabled={!canUpdate} className="flex flex-col gap-3 rounded-lg border bg-card p-4">
        <legend className="px-1 font-semibold">Dated exceptions</legend>
        {exceptions.length === 0 ? <p className="text-muted-foreground">None</p> : null}
        {exceptions.map((row, index) => (
          <div
            key={row.key}
            role="group"
            aria-label={exceptionName(row, index)}
            className="flex flex-wrap items-start gap-3"
          >
            <TextField
              label="Date"
              type="date"
              value={row.date}
              onChange={(event) =>
                setExceptions(change(exceptions, row.key, { date: event.target.value }))
              }
            />
            <Times
              row={row}
              onChange={(patch) => setExceptions(change<ExceptionRow>(exceptions, row.key, patch))}
            />
            <CheckboxField
              label="Available"
              checked={row.available}
              onChange={(event) =>
                setExceptions(change(exceptions, row.key, { available: event.target.checked }))
              }
            />
            <Button
              variant="ghost"
              size="small"
              aria-label={`Remove exception ${index + 1}`}
              onClick={() => setExceptions(exceptions.filter((item) => item.key !== row.key))}
            >
              Remove
            </Button>
          </div>
        ))}
        <div>
          <Button
            variant="outline"
            size="small"
            onClick={() =>
              setExceptions([...exceptions, ...keyed([{ date: '', available: false, ...ALL_DAY }])])
            }
          >
            Add exception
          </Button>
        </div>
      </fieldset>
      {canUpdate ? (
        <div>
          <Button type="submit" loading={write.isPending}>
            Save availability
          </Button>
        </div>
      ) : null}
    </form>
  );
}

export function AvailabilityTab({ caregiverId }: { caregiverId: string }) {
  const path = `/caregivers/${caregiverId}/availability`;
  const availability = useRecord<Availability>(path);
  return (
    <Loaded query={availability}>
      {(saved) => (
        <Editor
          key={saved.version}
          path={path}
          saved={saved}
          permission={Permission.caregivers.availability.update}
        />
      )}
    </Loaded>
  );
}

/** The caregiver's own availability, in the caregiver app. */
export function OwnAvailability() {
  const path = '/me/availability';
  const availability = useOwnRecord<Availability>(path);
  return (
    <Loaded query={availability}>
      {(saved) => (
        <Editor
          key={JSON.stringify(saved)}
          path={path}
          saved={saved}
          permission={Permission.selfService.availability.update}
          draft={availability.draft}
        />
      )}
    </Loaded>
  );
}
