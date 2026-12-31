'use client';

import { Alert, Button, Dialog } from '@parocare/ui';
import { useState } from 'react';
import { toast } from 'sonner';

import { useRecord, useWrite } from '../../records/api';
import { dayLabel } from '../../records/clock-text';
import { Loaded } from '../../records/query-state';
import type { Summary } from './model';

/** Who hears about it from the system, and who only hears if someone phones. */
function Audience({ summary, done }: { summary: Summary; done: boolean }) {
  const { notified, publishedEarlier, unreachable } = summary;
  return (
    <>
      {notified.length > 0 ? (
        <p>
          {done ? 'Being told' : 'Will be told'} by email and in the app: {notified.join(', ')}
        </p>
      ) : (
        <p>No new email or app notifications for this publication.</p>
      )}
      {publishedEarlier.length > 0 ? (
        <p>
          Visits published earlier this week for {publishedEarlier.join(', ')}. No repeat
          notification.
        </p>
      ) : null}
      {unreachable.length > 0 ? (
        <Alert>No working sign-in account, so please phone: {unreachable.join(', ')}</Alert>
      ) : null}
    </>
  );
}

function Body({ date, close }: { date: string; close: () => void }) {
  const summary = useRecord<Summary>(`/schedule/publication?date=${date}`);
  const publish = useWrite();
  const [published, setPublished] = useState<Summary | null>(null);
  if (published) {
    return (
      <div className="flex flex-col gap-3">
        {published.remainingDrafts > 0 ? (
          <Alert>
            The week changed during publication. {published.ready} assigned{' '}
            {published.ready === 1 ? 'visit' : 'visits'} published. {published.remainingDrafts} new{' '}
            {published.remainingDrafts === 1 ? 'draft remains' : 'drafts remain'} unpublished.
            Review the week and publish again.
          </Alert>
        ) : null}
        <Audience summary={published} done />
        <div className="flex justify-end">
          <Button onClick={close}>Done</Button>
        </div>
      </div>
    );
  }
  return (
    <Loaded query={summary}>
      {(data) => (
        <div className="flex flex-col gap-3">
          {publish.error ? <Alert>{publish.error.message}</Alert> : null}
          <ul className="list-disc pl-5">
            <li>
              {data.ready} assigned {data.ready === 1 ? 'visit' : 'visits'} ready
            </li>
            <li>
              {data.open} open {data.open === 1 ? 'shift remains' : 'shifts remain'} in Coverage.
              Publishing does not cover them.
            </li>
            <li>{data.alreadyPublished} already published</li>
            <li>{data.conflicts.length} conflicts remaining</li>
          </ul>
          <Audience summary={data} done={false} />
          {data.conflicts.length > 0 ? (
            <section aria-label="Conflicts" className="rounded-md border bg-muted p-3">
              <p className="font-medium">Resolve these before publishing</p>
              <ul>
                {data.conflicts.map((conflict) => (
                  <li key={conflict.visitId}>
                    {dayLabel(conflict.date)}, {conflict.clientName}: {conflict.message}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={close}>
              Keep drafting
            </Button>
            <Button
              loading={publish.isPending}
              disabled={data.conflicts.length > 0}
              onClick={async () => {
                try {
                  const result = await publish.mutateAsync({
                    method: 'POST',
                    path: '/schedule/publication',
                    body: { date },
                  });
                  if (!(result as Summary).remainingDrafts) toast.success('Week published');
                  setPublished(result as Summary);
                } catch {
                  // Shown above.
                }
              }}
            >
              Publish and notify
            </Button>
          </div>
        </div>
      )}
    </Loaded>
  );
}

export function PublishDialog({ date }: { date: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      title="Publish week"
      open={open}
      onOpenChange={setOpen}
      trigger={<Button>Publish week</Button>}
    >
      <Body date={date} close={() => setOpen(false)} />
    </Dialog>
  );
}
