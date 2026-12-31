import type { PasswordHasher } from '../src/shared/auth/password-hasher.js';
import type { Clock } from '../src/shared/clock/clock.js';
import type { Logger } from '../src/shared/logging/logger.js';
import type { Mail, Mailer } from '../src/shared/mail/mailer.js';

export class FakeClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return this.current;
  }

  set(instant: Date): void {
    this.current = instant;
  }

  advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

export class FakeHasher implements PasswordHasher {
  async hash(plain: string): Promise<string> {
    return `hashed:${plain}`;
  }

  async verify(plain: string, hash: string): Promise<boolean> {
    return hash === `hashed:${plain}`;
  }
}

export class NoopLogger implements Logger {
  info(): void {}

  error(): void {}
}

export class RecordingLogger implements Logger {
  readonly entries: Array<{
    level: 'info' | 'error';
    message: string;
    fields?: Record<string, unknown>;
  }> = [];

  info(message: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'info', message, ...(fields ? { fields } : {}) });
  }

  error(message: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'error', message, ...(fields ? { fields } : {}) });
  }
}

/** A message the mail server has received but not yet answered for. */
export type HeldSend = { started: Promise<void>; confirm(): void; fail(): void };

export class CapturingMailer implements Mailer {
  readonly sent: Mail[] = [];
  failing = false;
  private hold: { start(): void; answer: Promise<void> } | null = null;

  async send(mail: Mail): Promise<void> {
    if (this.failing) {
      throw new Error('mail provider unavailable');
    }
    this.sent.push(mail);
    const { hold } = this;
    this.hold = null;
    hold?.start();
    await hold?.answer;
  }

  /** Keeps the next message waiting, as a slow server does, until the test answers for it. */
  holdNext(): HeldSend {
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let confirm!: () => void;
    let fail!: () => void;
    const answer = new Promise<void>((resolve, reject) => {
      confirm = resolve;
      fail = () => reject(new Error('mail provider unavailable'));
    });
    this.hold = { start, answer };
    return { started, confirm, fail };
  }

  /** The one-time token in the latest message to an address. */
  tokenFor(address: string): string {
    const mail = this.sent.filter((item) => item.to === address).at(-1);
    const token = mail?.text.match(/#token=([\w-]+)/)?.[1];
    if (!token) {
      throw new Error(`No link was mailed to ${address}`);
    }
    return token;
  }
}
