import type { Clock } from '../clock/clock.js';
import { errorCode } from '../logging/error-code.js';
import { serializeError } from '../logging/error-serializer.js';
import type { Logger } from '../logging/logger.js';
import type { UnitOfWork } from '../persistence/unit-of-work.js';
import type { OutboxEvent, OutboxQueue } from './outbox.js';

/**
 * Waits on another service, such as a mail server, with no transaction open, so it holds no
 * locks. It returns how to record the result, which runs in one transaction with marking the
 * event done. It must end well within `SLOW_WORK_LEASE_MS`.
 */
export type SlowWork = () => Promise<() => Promise<void>>;

/**
 * Delivery is at least once, so handlers must be safe to repeat. A handler runs in a
 * transaction and must not wait on another service there: it returns that part as slow work,
 * which starts once the handler's own writes are committed.
 */
export type OutboxHandler = (event: OutboxEvent) => Promise<SlowWork | void>;

export type OutboxHandlers = ReadonlyMap<string, readonly OutboxHandler[]>;

export type OutboxWorkerOptions = {
  maxAttempts: number;
  baseDelayMs: number;
  batchSize: number;
};

export const DEFAULT_OUTBOX_OPTIONS: OutboxWorkerOptions = {
  maxAttempts: 8,
  baseDelayMs: 5_000,
  batchSize: 50,
};

/** After a crash during slow work, the event comes due again this long after it was claimed. */
export const SLOW_WORK_LEASE_MS = 120_000;

type Claimed = { event: OutboxEvent; slowWork: SlowWork | null; leasedUntil: Date };

export class OutboxWorker {
  private stopping = false;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;

  constructor(
    private readonly queue: OutboxQueue,
    private readonly handlers: OutboxHandlers,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly options: OutboxWorkerOptions = DEFAULT_OUTBOX_OPTIONS,
  ) {}

  /** Handles one due event. Returns false when nothing is due. */
  async processNext(): Promise<boolean> {
    const claimed = await this.unitOfWork.run(() => this.claim());
    if (claimed?.slowWork) {
      await this.finish(claimed, await this.outcomeOf(claimed.slowWork));
    }
    return claimed !== null;
  }

  async drain(): Promise<number> {
    let handled = 0;
    while (!this.stopping && handled < this.options.batchSize && (await this.processNext())) {
      handled += 1;
    }
    return handled;
  }

  start(intervalMs: number): void {
    if (this.timer) {
      return;
    }
    this.stopping = false;
    this.timer = setInterval(() => {
      if (this.running) {
        return;
      }
      this.running = this.drain()
        .catch((error: unknown) => {
          this.logger.error('outbox drain failed', { error: errorCode(error) });
        })
        .finally(() => {
          this.running = null;
        });
    }, intervalMs);
  }

  /** Stops polling and waits for the event in progress. The rest of its batch stays queued. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.running;
  }

  private async claim(): Promise<Claimed | null> {
    const now = this.clock.now();
    const event = await this.queue.claimNext(now);
    if (!event) {
      return null;
    }
    const leasedUntil = new Date(now.getTime() + SLOW_WORK_LEASE_MS);
    try {
      // Nested unit of work: a failing handler undoes its own writes only.
      const slowWork = await this.unitOfWork.run(() => this.handle(event));
      if (slowWork) {
        await this.queue.lease(event.id, leasedUntil);
      } else {
        await this.queue.markProcessed(event.id, this.clock.now());
      }
      return { event, slowWork, leasedUntil };
    } catch (error) {
      await this.recordFailure(event, error);
      return { event, slowWork: null, leasedUntil };
    }
  }

  private async handle(event: OutboxEvent): Promise<SlowWork | null> {
    let slowWork: SlowWork | null = null;
    for (const handler of this.handlers.get(event.type) ?? []) {
      const work = await handler(event);
      if (work && slowWork) {
        // The lease covers one wait, not several in a row.
        throw new Error('An event can have only one handler with slow work');
      }
      slowWork = work ?? slowWork;
    }
    return slowWork;
  }

  /** How to record slow work, where failed work is recorded by failing. */
  private async outcomeOf(slowWork: SlowWork): Promise<() => Promise<void>> {
    try {
      return await slowWork();
    } catch (error) {
      return () => Promise.reject(error);
    }
  }

  private finish({ event, leasedUntil }: Claimed, record: () => Promise<void>): Promise<void> {
    return this.unitOfWork.run(async () => {
      // Too late: another worker has started over, and its result is the one that counts.
      if (!(await this.queue.holdLease(event.id, leasedUntil))) {
        return;
      }
      try {
        await this.unitOfWork.run(record);
        await this.queue.markProcessed(event.id, this.clock.now());
      } catch (error) {
        await this.recordFailure(event, error);
      }
    });
  }

  private async recordFailure(event: OutboxEvent, error: unknown): Promise<void> {
    const attempts = event.attempts + 1;
    const message = errorCode(error);
    const now = this.clock.now();
    const fields = {
      eventId: event.id,
      type: event.type,
      attempts,
      error: message,
      // A mistake in our own code has no useful code, so say where it was thrown.
      ...(message.startsWith('UNEXPECTED') ? { failure: serializeError(error) } : {}),
    };
    if (attempts >= this.options.maxAttempts) {
      await this.queue.markFailed(event.id, attempts, now, message);
      this.logger.error('outbox event failed permanently', fields);
      return;
    }
    const delay = this.options.baseDelayMs * 2 ** (attempts - 1);
    await this.queue.markRetry(event.id, attempts, new Date(now.getTime() + delay), message);
    this.logger.info('outbox event will be retried', fields);
  }
}
