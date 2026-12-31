export type Mail = {
  to: string;
  subject: string;
  /** Plain text. May hold a one-time link, so it must never reach production logs. */
  text: string;
  replyTo?: string;
};

/**
 * The longest one send may take in all. It must stay well below `SLOW_WORK_LEASE_MS`, or a
 * second worker could start the same delivery while the first still waits.
 */
export const MAIL_DEADLINE_MS = 30_000;

export interface Mailer {
  /** Settles within `MAIL_DEADLINE_MS`. */
  send(mail: Mail): Promise<void>;
}
