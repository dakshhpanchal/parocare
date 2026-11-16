import type { Logger as PinoSink } from 'pino';

import type { Logger } from './logger.js';

export class PinoLogger implements Logger {
  constructor(private readonly sink: Pick<PinoSink, 'info' | 'error'>) {}

  info(message: string, fields: Record<string, unknown> = {}): void {
    this.sink.info(fields, message);
  }

  error(message: string, fields: Record<string, unknown> = {}): void {
    this.sink.error(fields, message);
  }
}
