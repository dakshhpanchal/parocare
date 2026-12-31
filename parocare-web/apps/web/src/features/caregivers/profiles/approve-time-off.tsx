'use client';

import { Alert, Button, Dialog } from '@parocare/ui';
import { useState } from 'react';
import { toast } from 'sonner';

import { useRecord, useWrite } from '../../records/api';
import { timeText } from '../../records/clock-text';
import { formatDate } from '../../records/values';
import { type TimeOff, type TimeOffImpact } from './model';

function Confirm({ request, close }: { request: TimeOff; close: () => void }) {
  const impact = useRecord<TimeOffImpact>(`/time-off/${request.id}/impact`);
  const decide = useWrite();
  // Only an answer that is complete and current can be confirmed. After a refused approval the
  // list loads again, so what is confirmed next is what is on screen.
  const known = impact.data && !impact.error && !impact.isFetching ? impact.data : null;
  const approve = async (token: string) => {
    try {
      await decide.mutateAsync({
        method: 'POST',
        path: `/time-off/${request.id}/decision`,
        body: { decision: 'approved', confirmed: token, version: request.version },
      });
      toast.success('Time off approved');
      close();
    } catch {
      // Shown below.
    }
  };

  return (
    <>
      {decide.error ? <Alert>{decide.error.message}</Alert> : null}
      <section aria-label="Affected visits" className="rounded-md border bg-muted p-3">
        {known ? (
          known.visits.length === 0 ? (
            <p>No visits are scheduled on these days.</p>
          ) : (
            <>
              <p className="font-medium">
                {known.visits.length === 1
                  ? '1 visit will need cover'
                  : `${known.visits.length} visits will need cover`}
              </p>
              <ul>
                {known.visits.map((visit) => (
                  <li key={visit.visitId}>
                    {formatDate(visit.date)} · {timeText(visit.startMinute)} · {visit.clientName}
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground">
                The caregiver stays on these visits, and each is flagged until you change it.
              </p>
            </>
          )
        ) : impact.error && !impact.isFetching ? (
          <>
            <Alert>
              The affected visits could not be checked, so this can’t be approved yet.{' '}
              {impact.error.message}
            </Alert>
            <Button variant="outline" size="small" onClick={() => void impact.refetch()}>
              Check again
            </Button>
          </>
        ) : (
          <p role="status">Checking which visits this affects…</p>
        )}
      </section>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={!known}
          loading={decide.isPending}
          onClick={() => known && void approve(known.token)}
        >
          Approve time off
        </Button>
      </div>
    </>
  );
}

/** Approving shows the visits it leaves without cover, and approves exactly those. */
export function ApproveTimeOff({ request, dates }: { request: TimeOff; dates: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      title="Approve time off"
      description={`${request.caregiverName} · ${dates}`}
      trigger={<Button size="small">Approve</Button>}
      open={open}
      onOpenChange={setOpen}
    >
      <Confirm request={request} close={() => setOpen(false)} />
    </Dialog>
  );
}
