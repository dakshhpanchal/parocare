import type { Logger as PinoSink } from 'pino';

import { serializeError } from './error-serializer.js';
import type { Logger } from './logger.js';

type Sink = Pick<PinoSink, 'info' | 'error'>;

export class PinoLogger implements Logger {
  private readonly sink: Sink;

  /** A Pino logger, or Fastify's. */
  constructor(sink: {
    child(bindings: object, options: { serializers: { err: typeof serializeError } }): Sink;
  }) {
    // On its own, Pino writes an error's message and every field on it.
    this.sink = sink.child({}, { serializers: { err: serializeError } });
  }

  info(message: string, fields: Record<string, unknown> = {}): void {
    this.sink.info(fields, message);
  }

  error(message: string, fields: Record<string, unknown> = {}): void {
    this.sink.error(fields, message);
  }
}
