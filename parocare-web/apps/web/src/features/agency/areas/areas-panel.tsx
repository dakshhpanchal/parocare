'use client';

import { Can, Permission, useCan } from '@parocare/permissions';
import { Alert, Button, DataTable, Dialog, EmptyState, TextField } from '@parocare/ui';
import { useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';

import { useRecord, useWrite, type Data } from '../../records/api';
import { FormDialog } from '../../records/form-dialog';
import { Loaded } from '../../records/query-state';
import { required } from '../../records/values';
import { useAreas, type Area, type AreaList } from './model';

const areaSchema = z.object({ name: required('a name', 100), postalPrefixes: z.string().max(400) });
const areaFields = [
  { name: 'name', label: 'Area name', hint: 'For example Kitsilano, or North Shore' },
  {
    name: 'postalPrefixes',
    label: 'Postal prefixes',
    hint: 'First three characters of postal codes, separated by commas, like V6K, V6J. New addresses with these get this area.',
  },
];

/** "v6k, V6J" becomes ["v6k", "V6J"]; the server checks and tidies them. */
function prefixList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

type Missing = Data<'/api/v1/agency/travel/missing'>['pairs'][number];

/** Area pairs that visits use but have no drive time, with a box to set it. */
function MissingTravel() {
  const canEdit = useCan(Permission.agency.settings.update);
  const missing = useRecord<{ pairs: Missing[] }>('/agency/travel/missing');
  const write = useWrite();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const pairs = missing.data?.pairs ?? [];
  if (pairs.length === 0) {
    return null;
  }
  async function save(pair: Missing, text: string) {
    const minutes = Number(text);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 600) {
      toast.error('Use whole minutes from 0 to 600.');
      return;
    }
    try {
      await write.mutateAsync({
        method: 'PUT',
        path: '/agency/travel',
        body: { fromAreaId: pair.firstAreaId, toAreaId: pair.secondAreaId, minutes },
      });
      toast.success('Travel time saved');
      void missing.refetch();
    } catch {
      // Shown below.
    }
  }
  return (
    <section
      aria-label="Missing travel times"
      className="flex flex-col gap-2 rounded-md border border-warning bg-muted p-3"
    >
      <h3 className="font-medium">Missing travel times</h3>
      <p className="text-muted-foreground">
        Visits in the next 4 weeks drive between these areas, but no time is set. Travel pay and
        schedule checks need it.
      </p>
      {write.error ? <Alert>{write.error.message}</Alert> : null}
      <ul className="flex flex-col gap-2">
        {pairs.map((pair) => {
          const key = `${pair.firstAreaId}${pair.secondAreaId}`;
          const label = `${pair.firstAreaName} and ${pair.secondAreaName}`;
          return (
            <li key={key} className="flex flex-wrap items-end gap-2">
              <span className="min-w-48">
                {label}{' '}
                <span className="text-muted-foreground">
                  — used by {pair.uses} {pair.uses === 1 ? 'drive' : 'drives'}
                </span>
              </span>
              {canEdit ? (
                <>
                  <TextField
                    label="Minutes"
                    aria-label={`Missing minutes between ${label}`}
                    inputMode="numeric"
                    value={drafts[key] ?? ''}
                    onChange={(event) => setDrafts({ ...drafts, [key]: event.target.value })}
                  />
                  <Button
                    size="small"
                    variant="outline"
                    disabled={!drafts[key]}
                    onClick={() => void save(pair, drafts[key] ?? '')}
                  >
                    Save
                  </Button>
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** One box per pair of areas: the usual drive between them, in minutes. */
function TravelTimes({ list }: { list: AreaList }) {
  const canEdit = useCan(Permission.agency.settings.update);
  const write = useWrite();
  const pairs = list.areas.flatMap((from, index) =>
    list.areas.slice(index + 1).map((to) => ({ from, to })),
  );
  const minutesFor = (a: Area, b: Area) =>
    list.travel.find(
      (item) =>
        (item.firstAreaId === a.id && item.secondAreaId === b.id) ||
        (item.firstAreaId === b.id && item.secondAreaId === a.id),
    )?.minutes;
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  async function save(from: Area, to: Area, text: string) {
    const minutes = text.trim() === '' ? null : Number(text);
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 600)) {
      toast.error('Use whole minutes from 0 to 600, or leave it blank.');
      return;
    }
    try {
      await write.mutateAsync({
        method: 'PUT',
        path: '/agency/travel',
        body: { fromAreaId: from.id, toAreaId: to.id, minutes },
      });
      toast.success('Travel time saved');
    } catch {
      // Shown below.
    }
  }

  if (pairs.length === 0) {
    return (
      <p className="text-muted-foreground">Add a second area to set travel times between areas.</p>
    );
  }
  return (
    <>
      {write.error ? <Alert>{write.error.message}</Alert> : null}
      <DataTable
        caption="Usual drive between areas"
        rows={pairs}
        rowKey={({ from, to }) => `${from.id}${to.id}`}
        columns={[
          { header: 'Between', cell: ({ from, to }) => `${from.name} and ${to.name}` },
          {
            header: 'Minutes',
            cell: ({ from, to }) => {
              const key = `${from.id}${to.id}`;
              const stored = minutesFor(from, to);
              const value = drafts[key] ?? (stored === undefined ? '' : String(stored));
              return canEdit ? (
                <TextField
                  label="Minutes"
                  aria-label={`Minutes between ${from.name} and ${to.name}`}
                  inputMode="numeric"
                  value={value}
                  placeholder="Not set"
                  onChange={(event) => setDrafts({ ...drafts, [key]: event.target.value })}
                  onBlur={() => {
                    if (value !== (stored === undefined ? '' : String(stored))) {
                      void save(from, to, value);
                    }
                  }}
                />
              ) : (
                (stored ?? 'Not set')
              );
            },
          },
        ]}
      />
    </>
  );
}

type Impact = {
  addresses: number;
  caregivers: number;
  driveTimes: number;
  upcomingVisits: number;
  unsettledVisits: number;
  token: string;
};

/** What removing the area touches, counted by the server, before anyone confirms it. */
function RemoveArea({ area }: { area: Area }) {
  const [open, setOpen] = useState(false);
  const impact = useRecord<Impact>(`/agency/areas/${area.id}/impact`, open);
  const write = useWrite();
  const found = impact.data;
  return (
    <Dialog
      title={`Remove ${area.name}?`}
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant="ghost" size="small" aria-label={`Remove ${area.name}`}>
          Remove
        </Button>
      }
    >
      {impact.error ? <Alert>{impact.error.message}</Alert> : null}
      {write.error ? <Alert>{write.error.message}</Alert> : null}
      {found ? (
        <ul aria-label="What this affects" className="list-disc pl-5">
          <li>Addresses that will have no area: {found.addresses}</li>
          <li>Caregivers who lose it as a usual area: {found.caregivers}</li>
          <li>Drive times removed: {found.driveTimes}</li>
          <li>Upcoming visits left without a drive estimate: {found.upcomingVisits}</li>
          <li>Worked visits whose travel pay may change: {found.unsettledVisits}</li>
        </ul>
      ) : null}
      <p className="text-muted-foreground">
        Approved pay periods and existing invoice drafts keep their amounts. So do submitted pay
        periods, apart from any visits counted above. Adding an area with the same name later does
        not bring these back.
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button
          disabled={!found || impact.isFetching}
          loading={write.isPending}
          onClick={async () => {
            if (!found) {
              return;
            }
            const path = `/agency/areas/${area.id}?confirmed=${encodeURIComponent(found.token)}`;
            try {
              // Awaited: the refreshed list takes this dialog away, and a `mutate` callback with it.
              await write.mutateAsync({ method: 'DELETE', path });
              toast.success('Area removed');
              setOpen(false);
            } catch {
              // Shown above.
            }
          }}
        >
          Remove area
        </Button>
      </div>
    </Dialog>
  );
}

function AreaActions({ area }: { area: Area }) {
  return (
    <Can need={Permission.agency.settings.update}>
      <div className="flex gap-2">
        <FormDialog
          title="Edit area"
          trigger={
            <Button variant="outline" size="small" aria-label={`Edit ${area.name}`}>
              Edit
            </Button>
          }
          schema={areaSchema}
          fields={areaFields}
          initial={{ name: area.name, postalPrefixes: area.postalPrefixes.join(', ') }}
          write={(values) => ({
            method: 'PATCH',
            path: `/agency/areas/${area.id}`,
            body: {
              name: values.name,
              postalPrefixes: prefixList(values.postalPrefixes),
              version: area.version,
            },
          })}
          done="Area saved"
        />
        <RemoveArea area={area} />
      </div>
    </Can>
  );
}

/** Settings section for areas: nearby places grouped so caregivers mostly cover their own. */
export function AreasPanel() {
  const areas = useAreas();
  return (
    <section
      aria-label="Areas"
      className="flex max-w-xl flex-col gap-3 rounded-lg border bg-card p-4"
    >
      <div>
        <h2 className="font-medium">Areas</h2>
        <p className="text-muted-foreground">
          Group nearby neighbourhoods into areas. Each client address and caregiver gets an area, so
          suggestions show who is close and roughly how long the drive is.
        </p>
      </div>
      <Can need={Permission.agency.settings.update}>
        <div>
          <FormDialog
            title="Add area"
            trigger={<Button variant="outline">Add area</Button>}
            schema={areaSchema}
            fields={areaFields}
            initial={{ name: '', postalPrefixes: '' }}
            write={(values) => ({
              method: 'POST',
              path: '/agency/areas',
              body: { name: values.name, postalPrefixes: prefixList(values.postalPrefixes) },
            })}
            done="Area added"
          />
        </div>
      </Can>
      <Loaded query={areas}>
        {(list) =>
          list.areas.length === 0 ? (
            <EmptyState title="No areas yet" message="Add your first area to get started." />
          ) : (
            <>
              <DataTable
                caption="Areas"
                rows={list.areas}
                rowKey={(area) => area.id}
                columns={[
                  { header: 'Name', cell: (area) => area.name },
                  {
                    header: 'Postal prefixes',
                    cell: (area) => area.postalPrefixes.join(', ') || '—',
                  },
                  { header: 'Actions', cell: (area) => <AreaActions area={area} /> },
                ]}
              />
              <MissingTravel />
              <TravelTimes list={list} />
            </>
          )
        }
      </Loaded>
    </section>
  );
}
