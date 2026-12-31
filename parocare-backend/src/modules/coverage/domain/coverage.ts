import type { RecordMeta } from '../../../shared/persistence/record-store.js';

export const OFFER_STATUSES = [
  'pending',
  'accepted',
  'declined',
  'expired',
  'confirmed',
  'withdrawn',
] as const;

export type CallOff = RecordMeta & {
  visitId: string;
  caregiverId: string;
  reason: string;
  /** When the caregiver got in touch. Unknown for older ones; `createdAt` is when it was entered. */
  receivedAt: Date | null;
  /** The date the visit had. Null when that cannot be told any more. */
  visitDate: string | null;
  /** Set when it turned out to be a mistake. The call-off itself is never changed or removed. */
  correctedAt: Date | null;
  correctedBy: string | null;
  correctionReason: string | null;
};

export type Offer = RecordMeta & {
  visitId: string;
  caregiverId: string;
  message: string | null;
  deadlineAt: Date;
  status: (typeof OFFER_STATUSES)[number];
  respondedAt: Date | null;
  closedReason: string | null;
  /** When a confirmed offer stopped holding: a call-off, or the contractor was taken off. */
  endedAt: Date | null;
};

/** Pending past its deadline counts as expired even before the timer has run. */
export function effectiveStatus(
  offer: Pick<Offer, 'status' | 'deadlineAt'>,
  now: Date,
): Offer['status'] {
  return offer.status === 'pending' && offer.deadlineAt <= now ? 'expired' : offer.status;
}

export function isLive(offer: Offer, now: Date): boolean {
  const status = effectiveStatus(offer, now);
  return status === 'pending' || status === 'accepted';
}
