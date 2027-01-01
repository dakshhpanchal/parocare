/** How modules tell people things without knowing how it is delivered. */

export type NotificationCategory = 'staff' | 'schedule' | 'coverage' | 'verification' | 'delivery';

export type NotificationRequest = {
  tenantId: string;
  userIds: readonly string[];
  category: NotificationCategory;
  title: string;
  body: string;
  /** Sent by email instead of body. Give it whenever body names a client. */
  emailBody?: string;
  /** A path in the agency app, for example /staff. */
  link?: string;
  /** Also send it by email. */
  email: boolean;
  /** Keep a phone obligation if the scheduled change cannot be dispatched. */
  scheduleChangeFor?: string;
};

export interface Notifier {
  /** Call inside the unit of work that caused the news. */
  notify(request: NotificationRequest): Promise<void>;
}

export type EmailRequest = {
  tenantId: string;
  userId: string;
  /** Selects the composer that writes the message at send time. */
  kind: string;
};

export interface EmailDispatch {
  /** Queues a tracked email. It replaces any unsent one of the same kind for the person. */
  requestEmail(request: EmailRequest): Promise<void>;
  /**
   * Takes turns with the sender before locking resources used to compose this mail. Neither
   * this nor `cancelEmail` ever waits for the mail server.
   */
  lockEmail(request: EmailRequest): Promise<void>;
  /**
   * Invalidates queued sends and manual retries. Mail already on its way still arrives, but
   * nothing is sent again, and any one-time link it carries is stored for the caller to end.
   */
  cancelEmail(request: EmailRequest): Promise<void>;
}

export type ComposedEmail = {
  to: string;
  subject: string;
  text: string;
  /** Ends the one-time link in this message, for when sending it failed. */
  discard?: () => Promise<void>;
};

/**
 * Writes a message just before sending, so one-time links are never stored readably. Its
 * writes are committed before the message goes out. Returns null if the message no longer
 * applies.
 */
export type EmailComposer = (request: EmailRequest) => Promise<ComposedEmail | null>;

export type StaffContact = {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
};

export interface StaffDirectory {
  contacts(tenantId: string, ids: readonly string[]): Promise<StaffContact[]>;
  /** Active people holding a permission. */
  holders(tenantId: string, permission: string): Promise<string[]>;
  /** Whether this person is active and holds a permission. It stays so until the work ends. */
  holds(tenantId: string, id: string, permission: string): Promise<boolean>;
}
