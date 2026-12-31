export const DELIVERY_STATUSES = ['pending', 'sent', 'failed', 'cancelled'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

const MINUTE = 60_000;
/** Waits between attempts. The first send plus these makes five attempts. */
export const RETRY_DELAYS_MS = [MINUTE, 5 * MINUTE, 30 * MINUTE, 120 * MINUTE] as const;

export type Delivery = {
  id: string;
  tenantId: string;
  userId: string;
  kind: string;
  notificationId: string | null;
  scheduleCaregiverId: string | null;
  scheduleWarningSent: boolean;
  status: DeliveryStatus;
  attempts: number;
  lastError: string | null;
  /** Email could not reach the person, so someone should phone them. */
  needsFollowUp: boolean;
  followedUpAt: Date | null;
  followedUpBy: string | null;
  followUpNote: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export function newDelivery(
  input: Pick<
    Delivery,
    'id' | 'tenantId' | 'userId' | 'kind' | 'notificationId' | 'scheduleCaregiverId'
  >,
  now: Date,
): Delivery {
  return {
    ...input,
    scheduleWarningSent: false,
    status: 'pending',
    attempts: 0,
    lastError: null,
    needsFollowUp: false,
    followedUpAt: null,
    followedUpBy: null,
    followUpNote: null,
    createdAt: now,
    updatedAt: now,
  };
}

/** Counted before sending, so that a crash while sending uses up an attempt too. */
export function begin(delivery: Delivery, now: Date): Delivery {
  return { ...delivery, attempts: delivery.attempts + 1, updatedAt: now };
}

/** False once an attempt was cancelled, recorded or replaced by another one. */
export function isStillOpen(attempt: Delivery, stored: Delivery): boolean {
  return (
    stored.status === 'pending' &&
    stored.attempts === attempt.attempts &&
    stored.updatedAt.getTime() === attempt.updatedAt.getTime()
  );
}

export function sent(attempt: Delivery, now: Date): Delivery {
  return { ...attempt, status: 'sent', lastError: null, updatedAt: now };
}

/** Records a failure and says how long to wait, or flags it once attempts run out. */
export function failedAttempt(
  attempt: Delivery,
  error: string,
  now: Date,
): { delivery: Delivery; retryInMs: number | null } {
  const retryInMs = RETRY_DELAYS_MS[attempt.attempts - 1] ?? null;
  return {
    retryInMs,
    delivery: {
      ...attempt,
      lastError: error.slice(0, 500),
      status: retryInMs === null ? 'failed' : 'pending',
      needsFollowUp: retryInMs === null,
      updatedAt: now,
    },
  };
}
