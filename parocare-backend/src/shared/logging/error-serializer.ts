import { errorCode } from './error-code.js';

type LoggedError = {
  [key: string]: unknown;
  type: string;
  message: string;
  stack: string;
};

/** Causes can be nested in a circle. */
const MAX_CAUSES = 5;

/** One line of a stack that names a place in the code: `at name (file:line:column)`. */
const FRAME =
  /^\s+at (?:.*\((?:.+:\d+:\d+|<anonymous>|native|index \d+)\)|(?:async )?(?:file:|node:|\/).*:\d+:\d+)$/;

/** Codes and class names can come from outside, so only these exact forms are repeated. */
const CODE = /^(?:[A-Z][A-Z0-9_]{0,63}|[0-9A-Z]{5})$/;
const CLASS_NAME = /^[A-Za-z_$][\w$]{0,63}$/;

/**
 * How errors are logged: what kind, its code and where in the code it was thrown, but never what
 * its message says. Messages quote whatever went wrong: the names in a business rule, the value
 * PostgreSQL refused, the address a mail server rejected, the text that was not JSON. The place in
 * the code is what finds a mistake; `errorCode` stands in for the message.
 *
 * A failed query also keeps its SQL text, which holds placeholders and no values.
 */
export function serializeError(error: unknown): LoggedError {
  try {
    return serialize(error, 0);
  } catch {
    return { type: 'unknown', message: 'An error that could not be read was thrown', stack: '' };
  }
}

function serialize(error: unknown, depth: number): LoggedError {
  // Anything can be thrown, and a value that is not an error may hold anything.
  if (!(error instanceof Error)) {
    return { type: typeof error, message: 'A value that is not an error was thrown', stack: '' };
  }
  const { cause } = error;
  const type: unknown = error.constructor?.name;
  const code = 'code' in error ? error.code : undefined;
  const query = 'query' in error && 'params' in error ? error.query : undefined;
  return {
    type: typeof type === 'string' && CLASS_NAME.test(type) ? type : 'Error',
    message: typeof query === 'string' ? `Failed query: ${query}` : errorCode(error),
    stack: frames(error),
    ...(typeof code === 'string' && CODE.test(code) ? { code } : {}),
    ...(cause instanceof Error && depth < MAX_CAUSES ? { cause: serialize(cause, depth + 1) } : {}),
  };
}

/**
 * The stack without the message above it. The message may have changed since the stack was made,
 * and may have several lines, so only the unbroken run of places at the end is kept.
 */
function frames(error: Error): string {
  const { stack, message } = error;
  if (typeof stack !== 'string') return '';
  const at = typeof message === 'string' ? stack.indexOf(message) : -1;
  const lines = (at < 0 ? stack : stack.slice(at + message.length)).trimEnd().split('\n');
  let first = lines.length;
  while (first > 0 && FRAME.test(lines[first - 1] ?? '')) {
    first -= 1;
  }
  return lines
    .slice(first)
    .map((line) => `\n${line}`)
    .join('');
}
