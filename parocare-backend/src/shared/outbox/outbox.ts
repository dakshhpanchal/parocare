export type DomainEvent = {
  tenantId: string;
  /** module.entity.verb, for example identity.user.created */
  type: string;
  /** Identifiers only. Handlers load current data themselves. */
  payload: Record<string, unknown>;
  occurredAt: Date;
};

export type OutboxEvent = DomainEvent & {
  id: string;
  attempts: number;
};

/** What use cases depend on. */
export interface Outbox {
  publish(event: DomainEvent): Promise<void>;
}

/** What the worker depends on. */
export interface OutboxQueue {
  /** Locks the next due event until the surrounding unit of work ends, skipping locked ones. */
  claimNext(now: Date): Promise<OutboxEvent | null>;
  /** Hides an event while its slow work runs. It comes due again if nobody finishes it. */
  lease(id: string, until: Date): Promise<void>;
  /**
   * Locks an event for recording its slow work, or returns false when another worker has
   * claimed it since this lease was taken.
   */
  holdLease(id: string, until: Date): Promise<boolean>;
  markProcessed(id: string, at: Date): Promise<void>;
  markRetry(id: string, attempts: number, availableAt: Date, error: string): Promise<void>;
  markFailed(id: string, attempts: number, at: Date, error: string): Promise<void>;
}
