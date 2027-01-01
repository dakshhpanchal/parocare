'use client';

import { Permission, useCan } from '@parocare/permissions';
import { Alert, Button, EmptyState, NoAccessState, PageHeader, StatusBadge } from '@parocare/ui';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { useOwnRecord, useWrite, type Data } from '../records/api';
import { dayLabel, timeRange } from '../records/clock-text';
import { Loaded } from '../records/query-state';

type Offer = Data<'/api/v1/me/offers'>[number];

const labels = {
  pending: { label: 'Waiting for you', tone: 'warning' },
  accepted: { label: 'Accepted, not confirmed yet', tone: 'info' },
  declined: { label: 'Declined', tone: 'neutral' },
  expired: { label: 'Too late to answer', tone: 'neutral' },
  confirmed: { label: 'Confirmed, on your schedule', tone: 'success' },
  withdrawn: { label: 'No longer needed', tone: 'neutral' },
  ended: { label: 'No longer yours', tone: 'neutral' },
} as const;

const labelOf = (offer: Offer) => labels[offer.ended ? 'ended' : offer.status];

function Offers() {
  const offers = useOwnRecord<Offer[]>('/me/offers');
  const write = useWrite();
  // A second tap before the page re-renders must not send a second answer.
  const sending = useRef(new Set<string>());
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const answer = async (id: string, action: 'accept' | 'decline') => {
    if (sending.current.has(id)) return;
    sending.current.add(id);
    try {
      await write.mutateAsync({ method: 'POST', path: `/me/offers/${id}/${action}` });
      setAnswered((current) => new Set(current).add(id));
      toast.success(action === 'accept' ? 'Accepted. The office will confirm.' : 'Offer declined');
    } catch {
      // Shown below.
    } finally {
      sending.current.delete(id);
    }
  };
  return (
    <>
      {offers.data && write.error ? <Alert>{write.error.message}</Alert> : null}
      <Loaded query={offers}>
        {(items) =>
          items.length === 0 ? (
            <EmptyState title="No offers" />
          ) : (
            <ul className="flex flex-col gap-3">
              {items.map((offer) => (
                <li key={offer.id} className="flex flex-col gap-2 rounded-lg border bg-card p-4">
                  <span className="font-semibold">
                    {dayLabel(offer.date)} · {timeRange(offer)}
                  </span>
                  <div>
                    <StatusBadge tone={labelOf(offer).tone}>{labelOf(offer).label}</StatusBadge>
                  </div>
                  <p>{[offer.service, offer.city].filter(Boolean).join(' · ')}</p>
                  {offer.message ? <p className="break-words">{offer.message}</p> : null}
                  {offer.status === 'pending' && !answered.has(offer.id) ? (
                    <>
                      <p className="text-muted-foreground">Answer by {offer.deadlineText}</p>
                      <div className="flex gap-2">
                        <Button
                          loading={write.isPending}
                          onClick={() => void answer(offer.id, 'accept')}
                        >
                          Accept
                        </Button>
                        <Button
                          variant="outline"
                          disabled={write.isPending}
                          onClick={() => void answer(offer.id, 'decline')}
                        >
                          Decline
                        </Button>
                      </div>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
    </>
  );
}

export function MyOffers() {
  const canRespond = useCan(Permission.selfService.offers.respond);
  return (
    <>
      <PageHeader
        title="My offers"
        description="Accepting is not final until the office confirms"
      />
      {canRespond ? <Offers /> : <NoAccessState />}
    </>
  );
}
