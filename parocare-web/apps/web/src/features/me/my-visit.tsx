'use client';

import { Permission, useCan } from '@parocare/permissions';
import {
  Alert,
  Button,
  clockText,
  Details,
  Dialog,
  NoAccessState,
  PageHeader,
  StatusBadge,
  TextAreaField,
} from '@parocare/ui';
import { useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { z } from 'zod';

import { useOwnRecord, useWrite, type Data } from '../records/api';
import { dayLabel, timeRange, wallText } from '../records/clock-text';
import { FormDialog } from '../records/form-dialog';
import { Loaded } from '../records/query-state';
import { required } from '../records/values';
import { VISIT_STATUS } from './my-schedule';

type Visit = Data<'/api/v1/me/visits/{id}'>;

/** More than 15 minutes before the booked end, by this phone's clock. Called on a press only. */
function early(visit: Visit): boolean {
  const end = new Date(`${visit.date}T00:00:00`);
  end.setMinutes(end.getMinutes() + visit.endMinute);
  return end.getTime() - Date.now() > 15 * 60_000;
}

const noteSchema = z.object({ body: required('a note', 5000) });

type Position = { latitude: number; longitude: number; accuracyMeters: number | null };

/** Asks the phone once. Refused, unavailable or slow means none: the press still counts. */
function where(): Promise<Position | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (found) =>
        resolve({
          latitude: found.coords.latitude,
          longitude: found.coords.longitude,
          accuracyMeters: Number.isFinite(found.coords.accuracy) ? found.coords.accuracy : null,
        }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  });
}

function Detail({ id }: { id: string }) {
  const path = `/me/visits/${id}` as const;
  const visit = useOwnRecord<Visit>(path);
  const write = useWrite();
  const canClock = useCan(Permission.selfService.visits.clock);
  const canNote = useCan(Permission.selfService.notes.create);
  const [leaving, setLeaving] = useState(false);
  const [why, setWhy] = useState('');
  const press = async (action: 'clock-in' | 'clock-out', reason?: string) => {
    try {
      const position = visit.data?.askLocation ? await where() : null;
      const body = {
        ...(reason ? { reason } : {}),
        ...(visit.data?.askLocation ? { position } : {}),
      };
      await write.mutateAsync({
        method: 'POST',
        path: `${path}/${action}`,
        ...(Object.keys(body).length > 0 ? { body } : {}),
      });
      toast.success(action === 'clock-in' ? 'Clocked in' : 'Clocked out');
      setLeaving(false);
    } catch {
      // Shown below. Pressing again is safe.
    }
  };
  return (
    <Loaded query={visit}>
      {(data) => {
        const at = (type: 'in' | 'out') => data.clock.find((item) => item.type === type)?.at;
        return (
          <>
            <PageHeader
              title={data.clientName}
              description={`${dayLabel(data.date)} · ${timeRange(data)}`}
            />
            <div>
              <StatusBadge tone={VISIT_STATUS[data.status].tone}>
                {VISIT_STATUS[data.status].label}
              </StatusBadge>
            </div>
            {write.error ? <Alert>{write.error.message}</Alert> : null}
            {canClock && data.askLocation && data.status !== 'completed' ? (
              <p className="text-sm text-muted-foreground">
                Your agency checks that clock presses happen at the client’s address. When you
                press, your phone is asked for its location once. It is not tracked at any other
                time. If you say no, the press still counts and the office will review it.
              </p>
            ) : null}
            {canClock ? (
              <div className="flex flex-col gap-3">
                {at('in') ? <p>Clocked in: {wallText(at('in'))}</p> : null}
                {at('out') ? <p>Clocked out: {wallText(at('out'))}</p> : null}
                {data.canClockIn ? (
                  <Button
                    className="h-14 text-base"
                    loading={write.isPending}
                    onClick={() => void press('clock-in')}
                  >
                    Clock in
                  </Button>
                ) : null}
                {data.canClockOut ? (
                  <Button
                    className="h-14 text-base"
                    loading={write.isPending}
                    onClick={() => (early(data) ? setLeaving(true) : void press('clock-out'))}
                  >
                    Clock out
                  </Button>
                ) : null}
                <Dialog
                  title="Leaving before the visit ends?"
                  description={`This visit is booked until ${clockText(data.endMinute)}. Tell the office why, so they don’t have to call you.`}
                  open={leaving}
                  onOpenChange={setLeaving}
                >
                  <div className="flex flex-col gap-3">
                    <TextAreaField
                      label="Reason"
                      value={why}
                      onChange={(event) => setWhy(event.target.value)}
                      hint="For example: the client asked me to leave early"
                    />
                    <div className="flex justify-end gap-2">
                      <Button variant="outline" onClick={() => setLeaving(false)}>
                        Cancel
                      </Button>
                      <Button
                        loading={write.isPending}
                        onClick={() => void press('clock-out', why.trim() || undefined)}
                      >
                        Clock out
                      </Button>
                    </div>
                  </div>
                </Dialog>
                {data.status === 'scheduled' && !data.canClockIn ? (
                  <p className="text-muted-foreground">
                    You can clock in on the day of the visit, until it ends.
                  </p>
                ) : null}
              </div>
            ) : null}
            {data.allergies ? (
              <p
                role="note"
                className="rounded-md border border-destructive bg-muted p-3 font-medium"
              >
                Allergies: {data.allergies}
              </p>
            ) : null}
            <Details
              items={[
                ['Address', data.address],
                ['Getting in', data.accessNotes],
                ['Service', data.service],
                ['Instructions', data.instructions],
                ['Care plan', data.carePlan],
                ['Medical notes', data.medicalNotes],
              ]}
            />
            <section aria-labelledby="notes" className="flex flex-col gap-2">
              <h2 id="notes" className="text-base font-semibold">
                Notes
              </h2>
              {data.notes.map((note) => (
                <div key={note.id} className="rounded-md border bg-card p-3">
                  <p className="whitespace-pre-wrap break-words">{note.body}</p>
                  <p className="text-xs text-muted-foreground">{wallText(note.at)}</p>
                </div>
              ))}
              {canNote ? (
                <div>
                  <FormDialog
                    title="Add note"
                    trigger={<Button variant="outline">Add note</Button>}
                    schema={noteSchema}
                    initial={{ body: '' }}
                    fields={[{ name: 'body', label: 'Note', type: 'textarea' }]}
                    write={(body) => ({ method: 'POST', path: `${path}/notes`, body })}
                    done="Note added"
                    draft={visit.draft}
                  />
                </div>
              ) : null}
            </section>
          </>
        );
      }}
    </Loaded>
  );
}

export function MyVisit({ id }: { id: string }) {
  const canRead = useCan(Permission.selfService.schedule.read);
  return (
    <>
      <Link href="/my/schedule" className="text-primary underline">
        Back to my schedule
      </Link>
      {canRead ? <Detail key={id} id={id} /> : <NoAccessState />}
    </>
  );
}
