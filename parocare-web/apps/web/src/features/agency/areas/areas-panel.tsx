'use client';

import { Can, Permission, useCan } from '@parocare/permissions';
import { Alert, Button, DataTable, EmptyState, TextField } from '@parocare/ui';
import { useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';

import { useWrite } from '../../records/api';
import { FormDialog } from '../../records/form-dialog';
import { Loaded } from '../../records/query-state';
import { required } from '../../records/values';
import { useAreas, type Area, type AreaList } from './model';

const nameSchema = z.object({ name: required('a name', 100) });
const nameFields = [
  { name: 'name', label: 'Area name', hint: 'For example Kitsilano, or North Shore' },
];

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

function AreaActions({ area }: { area: Area }) {
  const write = useWrite();
  return (
    <Can need={Permission.agency.settings.update}>
      <div className="flex gap-2">
        <FormDialog
          title="Rename area"
          trigger={
            <Button variant="outline" size="small" aria-label={`Rename ${area.name}`}>
              Rename
            </Button>
          }
          schema={nameSchema}
          fields={nameFields}
          initial={{ name: area.name }}
          write={(values) => ({
            method: 'PATCH',
            path: `/agency/areas/${area.id}`,
            body: { name: values.name, version: area.version },
          })}
          done="Area renamed"
        />
        <Button
          variant="ghost"
          size="small"
          aria-label={`Remove ${area.name}`}
          onClick={() => {
            if (
              window.confirm(
                `Remove ${area.name}? Addresses and caregivers in it will have no area.`,
              )
            ) {
              void write
                .mutateAsync({ method: 'DELETE', path: `/agency/areas/${area.id}` })
                .then(() => toast.success('Area removed'))
                .catch(() => toast.error('Couldn’t remove the area. Try again.'));
            }
          }}
        >
          Remove
        </Button>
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
            schema={nameSchema}
            fields={nameFields}
            initial={{ name: '' }}
            write={(values) => ({ method: 'POST', path: '/agency/areas', body: values })}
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
                  { header: 'Actions', cell: (area) => <AreaActions area={area} /> },
                ]}
              />
              <TravelTimes list={list} />
            </>
          )
        }
      </Loaded>
    </section>
  );
}
