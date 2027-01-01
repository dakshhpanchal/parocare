'use client';

import { Can, Permission } from '@parocare/permissions';
import { Alert, Button, clockText, Dialog, TextField } from '@parocare/ui';
import { useState } from 'react';
import { toast } from 'sonner';

import { useWrite } from '../../records/api';
import { hoursText } from '../../records/clock-text';
import { formatDate } from '../../records/values';
import type { PeriodDetail } from './model';

type Review = NonNullable<PeriodDetail['travelReview']>;

const text = (minutes: number | null) => (minutes === null ? '' : String(minutes));

/** Whole minutes up to a limit, or null. */
function minutesOf(value: string, most: number): number | null {
  return /^\d+$/.test(value.trim()) && Number(value) <= most ? Number(value) : null;
}

function Form({
  period,
  review,
  close,
}: {
  period: PeriodDetail;
  review: Review;
  close: () => void;
}) {
  const write = useWrite();
  const [normal, setNormal] = useState(text(review.normalMinutes));
  const [entered, setEntered] = useState<Record<string, string>>(() =>
    Object.fromEntries(review.drives.map((drive) => [drive.visitId, text(drive.verifiedMinutes)])),
  );
  const [problem, setProblem] = useState<string | null>(null);

  async function save() {
    const normalMinutes = minutesOf(normal, 120);
    const drives = review.drives.map(({ visitId }) => ({
      visitId,
      minutes: minutesOf(entered[visitId] ?? '', 600),
    }));
    if (normalMinutes === null || drives.some((drive) => drive.minutes === null)) {
      setProblem(
        'Enter whole minutes everywhere: up to 120 for normal travel and 600 for a drive. Use 0 for a drive that wasn’t paid.',
      );
      return;
    }
    setProblem(null);
    try {
      await write.mutateAsync({
        method: 'POST',
        path: '/timesheets/verify-travel',
        body: {
          startsOn: period.startsOn,
          endsOn: period.endsOn,
          version: period.version,
          normalMinutes,
          drives,
        },
      });
      toast.success('Travel verified');
      close();
    } catch {
      // Shown below.
    }
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {problem ? <Alert>{problem}</Alert> : null}
      {write.error ? <Alert>{write.error.message}</Alert> : null}
      <p>
        Enter what applied when this period was paid. Pay doesn’t change, so each caregiver’s drives
        have to add up to the travel they were paid.
      </p>
      <ul aria-label="Travel paid" className="list-disc pl-5">
        {period.rows.map((row) => (
          <li key={`${row.caregiverId}:${row.engagement ?? 'none'}`}>
            {row.name}
            {row.engagement ? ` (${row.engagement})` : ''}: {row.travelMinutes} min paid
          </li>
        ))}
      </ul>
      <TextField
        label="Normal travel at the time (minutes)"
        inputMode="numeric"
        value={normal}
        onChange={(event) => setNormal(event.target.value)}
        hint="Clients pay only for the part of a drive above this"
      />
      {review.drives.map((drive) => (
        <TextField
          key={drive.visitId}
          label={`${drive.name}, ${formatDate(drive.date)}, to the ${clockText(drive.startMinute)} visit (minutes)`}
          inputMode="numeric"
          value={entered[drive.visitId] ?? ''}
          onChange={(event) => setEntered({ ...entered, [drive.visitId]: event.target.value })}
          hint={
            drive.estimateMinutes === null
              ? 'No drive time is set today'
              : `Today’s settings say ${hoursText(drive.estimateMinutes)}`
          }
        />
      ))}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" loading={write.isPending}>
          Save travel
        </Button>
      </div>
    </form>
  );
}

/** For an approved period whose travel could not be matched with what was paid. */
export function TravelReview({ period }: { period: PeriodDetail }) {
  const [open, setOpen] = useState(false);
  const review = period.travelReview;
  if (!review) {
    return null;
  }
  return (
    <>
      {review.waiting ? (
        <Alert>
          The travel paid in this period can’t be confirmed from today’s settings. Clients are not
          billed for extra travel in it until an owner or admin enters the drives that were paid.
          Pay is not affected.
        </Alert>
      ) : (
        <p className="text-muted-foreground">
          The travel in this period was entered by hand. Correcting it doesn’t change drafts already
          made.
        </p>
      )}
      <Can need={Permission.timesheets.periods.approve}>
        <div>
          <Dialog
            title="Travel paid in this period"
            open={open}
            onOpenChange={setOpen}
            trigger={
              <Button variant="outline">
                {review.waiting ? 'Enter travel' : 'Correct travel'}
              </Button>
            }
          >
            {open ? <Form period={period} review={review} close={() => setOpen(false)} /> : null}
          </Dialog>
        </div>
      </Can>
    </>
  );
}
