import { Socket } from 'node:net';

import { createTransport } from 'nodemailer';

import { MAIL_DEADLINE_MS, type Mail, type Mailer } from './mailer.js';

export type SmtpSettings = {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
};

/** For finding the server, connecting, the greeting, and each silence after that. */
const TIMEOUT_MS = 10_000;

export class SmtpMailer implements Mailer {
  constructor(
    private readonly settings: SmtpSettings,
    private readonly deadlineMs = MAIL_DEADLINE_MS,
  ) {}

  async send(mail: Mail): Promise<void> {
    const { settings } = this;
    // Our own socket, so that a send past its deadline can be cut off rather than left running.
    const socket = new Socket();
    const transport = createTransport({
      host: settings.host,
      port: settings.port,
      // Port 465 starts encrypted; other ports must upgrade before signing in.
      secure: settings.port === 465,
      requireTLS: true,
      auth: { user: settings.user, pass: settings.password },
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: TIMEOUT_MS,
      socket,
    });
    // The timeouts above restart with every byte, so a server that drips could last for ever.
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        socket.destroy();
        // Named as Nodemailer names its own timeouts, so that `errorCode` treats it the same.
        const code = { code: 'ETIMEDOUT', command: 'CONN' };
        reject(Object.assign(new Error('The mail deadline passed'), code));
      }, this.deadlineMs);
    });
    try {
      await Promise.race([transport.sendMail({ from: settings.from, ...mail }), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }
}
