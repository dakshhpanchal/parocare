import type { EmailRequest, NotificationCategory } from '../../../shared/notifications/ports.js';
import type { Delivery } from './delivery.js';

export type Notification = {
  id: string;
  tenantId: string;
  userId: string;
  category: NotificationCategory;
  title: string;
  body: string;
  /** What email says instead of body, which may name a client. */
  emailBody: string | null;
  link: string | null;
  createdAt: Date;
  readAt: Date | null;
};

export type PageQuery = { page: number; pageSize: number };

export interface NotificationRepository {
  insert(notification: Notification): Promise<void>;
  forDelivery(delivery: Delivery): Promise<Notification | null>;
  list(
    owner: { tenantId: string; userId: string },
    query: PageQuery & { unreadOnly: boolean },
  ): Promise<{ items: Notification[]; totalItems: number }>;
  countUnread(owner: { tenantId: string; userId: string }): Promise<number>;
  /** False when the notification is not this person's. */
  markRead(owner: { tenantId: string; userId: string }, id: string, at: Date): Promise<boolean>;
  markAllRead(owner: { tenantId: string; userId: string }, at: Date): Promise<void>;
}

export interface DeliveryRepository {
  insert(delivery: Delivery): Promise<void>;
  save(delivery: Delivery): Promise<void>;
  /** Locks the row until the unit of work ends. */
  findForUpdate(id: string): Promise<Delivery | null>;
  lockPending(request: EmailRequest): Promise<void>;
  /** Includes failed deliveries that staff could otherwise requeue. */
  cancelPending(request: EmailRequest, at: Date): Promise<void>;
  /** A message got through, so earlier failures of its kind no longer need a call. */
  clearFollowUps(userId: string, kind: string, at: Date): Promise<void>;
  listFollowUps(
    tenantId: string,
    query: PageQuery,
  ): Promise<{ items: Delivery[]; totalItems: number }>;
}
