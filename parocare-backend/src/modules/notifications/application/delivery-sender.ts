import type { CaregiverLookup } from '../../../shared/application/ports.js';
import { Permission } from '../../../shared/auth/permissions.js';
import type { Clock } from '../../../shared/clock/clock.js';
import { errorCode } from '../../../shared/logging/error-code.js';
import { serializeError } from '../../../shared/logging/error-serializer.js';
import type { Logger } from '../../../shared/logging/logger.js';
import type { Mailer } from '../../../shared/mail/mailer.js';
import type {
  ComposedEmail,
  EmailComposer,
  StaffDirectory,
} from '../../../shared/notifications/ports.js';
import type { SlowWork } from '../../../shared/outbox/outbox-worker.js';
import type { UnitOfWork } from '../../../shared/persistence/unit-of-work.js';
import { begin, failedAttempt, isStillOpen, sent, type Delivery } from '../domain/delivery.js';
import type { DeliveryRepository, NotificationRepository } from '../domain/repositories.js';
import { NOTIFICATION_EMAIL, SCHEDULE_CHANGE_EMAIL, type Dispatcher } from './dispatcher.js';

export type ReplyTo = (tenantId: string) => Promise<string | null>;

type OutgoingEmail = ComposedEmail & { replyTo?: string };

/**
 * Sends one queued email and records what happened. A failed send is an outcome, not an
 * error: the delivery keeps its own retry schedule so its state is never rolled back.
 *
 * The delivery is locked while the mail is written and again while the result is recorded, but
 * never while the mail server is working. So whoever cancels a delivery waits only briefly, and
 * finds the link of a mail already on its way stored, ready to be ended.
 */
export class DeliverySender {
  private readonly composers = new Map<string, EmailComposer>();

  constructor(
    private readonly deliveries: DeliveryRepository,
    private readonly notifications: NotificationRepository,
    private readonly dispatcher: Dispatcher,
    private readonly directory: () => StaffDirectory,
    private readonly caregivers: () => CaregiverLookup,
    private readonly mailer: Mailer,
    private readonly replyTo: ReplyTo,
    private readonly webAppUrl: string,
    private readonly clock: Clock,
    private readonly unitOfWork: UnitOfWork,
    private readonly logger: Logger,
  ) {}

  register(kind: string, composer: EmailComposer): void {
    this.composers.set(kind, composer);
  }

  /** All the steps in a row. The outbox worker runs them itself, so a crash loses no mail. */
  async send(deliveryId: string): Promise<void> {
    const deliver = await this.unitOfWork.run(() => this.prepare(deliveryId));
    const record = await deliver?.();
    if (record) {
      await this.unitOfWork.run(record);
    }
  }

  /** Call inside a unit of work. Writes the mail; the returned work sends it. */
  async prepare(deliveryId: string): Promise<SlowWork | undefined> {
    const delivery = await this.deliveries.findForUpdate(deliveryId);
    if (delivery?.status !== 'pending') {
      return undefined;
    }
    const attempt = begin(delivery, this.clock.now());
    try {
      // Nested, so mail that cannot be written leaves nothing behind, such as an unused link.
      const mail = await this.unitOfWork.run(() => this.compose(delivery));
      if (!mail) {
        const { updatedAt } = attempt;
        await this.deliveries.save({
          ...delivery,
          status: 'cancelled',
          updatedAt,
          // A manual retry can encounter a revoked link. Keep the existing call open.
          needsFollowUp: delivery.scheduleWarningSent,
        });
        return undefined;
      }
      await this.deliveries.save(attempt);
      return () => this.deliver(attempt, mail);
    } catch (error) {
      await this.recordFailure(attempt, error);
      return undefined;
    }
  }

  private async deliver(
    attempt: Delivery,
    { discard, ...mail }: OutgoingEmail,
  ): Promise<() => Promise<void>> {
    try {
      await this.mailer.send(mail);
    } catch (error) {
      return async () => {
        const isOpen = await this.lockIfOpen(attempt);
        // It may have arrived all the same, and only the link in the next mail should work.
        await discard?.();
        if (isOpen) {
          await this.recordFailure(attempt, error);
        }
      };
    }
    return async () => {
      if (await this.lockIfOpen(attempt)) {
        const now = this.clock.now();
        await this.deliveries.save(sent(attempt, now));
        // A later schedule message cannot replace a missed commitment.
        if (attempt.kind !== SCHEDULE_CHANGE_EMAIL)
          await this.deliveries.clearFollowUps(attempt.userId, attempt.kind, now);
      }
    };
  }

  /** A delivery cancelled during the send stays as it is, whatever became of the send. */
  private async lockIfOpen(attempt: Delivery): Promise<boolean> {
    const stored = await this.deliveries.findForUpdate(attempt.id);
    return stored !== null && isStillOpen(attempt, stored);
  }

  private async compose(delivery: Delivery): Promise<OutgoingEmail | null> {
    const { tenantId, userId, kind } = delivery;
    const composer =
      kind === NOTIFICATION_EMAIL || kind === SCHEDULE_CHANGE_EMAIL
        ? () => this.composeNotification(delivery)
        : this.composers.get(kind);
    if (!composer) {
      throw new Error(`No composer for ${kind}`);
    }
    const mail = await composer({ tenantId, userId, kind });
    if (!mail) {
      return null;
    }
    const replyTo = await this.replyTo(tenantId);
    return { ...mail, ...(replyTo ? { replyTo } : {}) };
  }

  private async canReceiveSchedule({ tenantId, userId, scheduleCaregiverId }: Delivery) {
    // Lock the profile before the account, as in scheduling. A reused account
    // must still be linked to the original caregiver at the point of dispatch.
    const people = this.caregivers();
    if (!scheduleCaregiverId || !(await people.lock(tenantId, scheduleCaregiverId))) return false;
    const current = await people.findByUser(tenantId, userId);
    return (
      current?.id === scheduleCaregiverId &&
      current.active &&
      this.directory().holds(tenantId, userId, Permission.selfService.schedule.read)
    );
  }

  private async composeNotification(delivery: Delivery) {
    const notification = await this.notifications.forDelivery(delivery);
    if (!notification) return null;
    const directory = this.directory();
    const { tenantId, userId } = delivery;
    if (delivery.kind === SCHEDULE_CHANGE_EMAIL && !(await this.canReceiveSchedule(delivery))) {
      if (!delivery.scheduleWarningSent)
        await this.scheduleWarning(
          delivery,
          'Schedule access could not be verified. Email was not sent.',
        );
      return null;
    }
    const [contact] = await directory.contacts(tenantId, [userId]);
    if (!contact?.isActive) return null;
    const link = notification.link
      ? `\n\n${this.webAppUrl.replace(/\/$/, '')}${notification.link}`
      : '';
    return {
      to: contact.email,
      subject: notification.title,
      text: `${notification.emailBody ?? notification.body}${link}`,
    };
  }

  private async recordFailure(attempt: Delivery, error: unknown): Promise<void> {
    const result = failedAttempt(attempt, errorCode(error), this.clock.now());
    await this.deliveries.save(result.delivery);
    this.logger.error('email delivery failed', {
      deliveryId: attempt.id,
      attempts: result.delivery.attempts,
      final: result.retryInMs === null,
      error: result.delivery.lastError,
      // A mistake in our own code has no useful code, so say where it was thrown.
      ...(result.delivery.lastError?.startsWith('UNEXPECTED')
        ? { failure: serializeError(error) }
        : {}),
    });
    if (result.retryInMs !== null) {
      await this.dispatcher.schedule(attempt.tenantId, attempt.id, result.retryInMs);
      return;
    }
    if (attempt.kind === SCHEDULE_CHANGE_EMAIL) {
      if (!attempt.scheduleWarningSent) {
        await this.scheduleWarning(
          attempt,
          'Email delivery failed after all attempts. Please follow up by phone.',
          true,
        );
        await this.deliveries.save({ ...result.delivery, scheduleWarningSent: true });
      }
      return;
    }
    await this.warnStaff(result.delivery);
  }

  /** Use the original notice, even when the visit has since been reassigned.
   * Its delivery lock serializes retries and the office notice commits with the outcome. */
  private async scheduleWarning(delivery: Delivery, reason: string, permanent = false) {
    const { tenantId, userId } = delivery;
    const directory = this.directory();
    const notice = await this.notifications.forDelivery(delivery);
    const [contact] = await directory.contacts(tenantId, [userId]);
    const coverage = await directory.holders(tenantId, Permission.coverage.offers.create);
    const recipients = permanent
      ? [
          ...coverage,
          ...(await directory.holders(tenantId, Permission.notifications.deliveries.read)),
        ]
      : coverage;
    await this.dispatcher.notify({
      tenantId,
      userIds: recipients,
      category: 'schedule',
      title: `Please phone ${contact?.name ?? 'the caregiver'}`.slice(0, 200),
      // Some recipients may not see clients, so this uses the copy that names none.
      body: `${reason} ${notice?.title ?? 'Schedule change'}. ${notice?.emailBody ?? notice?.body ?? ''}`,
      link: '/schedule',
      email: false,
    });
  }

  /** In the app only: telling people by email that email fails would loop. */
  private async warnStaff(delivery: Delivery): Promise<void> {
    const directory = this.directory();
    const [contact] = await directory.contacts(delivery.tenantId, [delivery.userId]);
    await this.dispatcher.notify({
      tenantId: delivery.tenantId,
      userIds: await directory.holders(delivery.tenantId, Permission.notifications.deliveries.read),
      category: 'delivery',
      title: 'Email could not be delivered',
      body: `${contact?.name ?? 'Someone'} has not received an email. Please phone them.`,
      link: '/notifications',
      email: false,
    });
  }
}
