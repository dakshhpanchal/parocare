import { DomainError } from '../errors/domain-error.js';

/** Every value `errorCode` returns matches this, so older free text can be told apart. */
export const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,79}$/;

/** What Node calls a connection problem, whoever was connecting. */
const NETWORK: Readonly<Record<string, string>> = {
  ECONNREFUSED: 'CONNECTION_REFUSED',
  ECONNRESET: 'CONNECTION_CLOSED',
  EPIPE: 'CONNECTION_CLOSED',
  EHOSTUNREACH: 'UNREACHABLE',
  ENETUNREACH: 'UNREACHABLE',
  ENOTFOUND: 'DNS_FAILED',
  EAI_AGAIN: 'DNS_FAILED',
  ETIMEDOUT: 'TIMEOUT',
};

/** Nodemailer's own codes. EENVELOPE and ESOCKET need a closer look; see `mailCode`. */
const MAIL: Readonly<Record<string, string>> = {
  EAUTH: 'LOGIN_REJECTED',
  ENOAUTH: 'LOGIN_REJECTED',
  EMESSAGE: 'MESSAGE_REJECTED',
  ECONNECTION: 'CONNECTION_CLOSED',
  EDNS: 'DNS_FAILED',
  ETLS: 'TLS_FAILED',
  EPROTOCOL: 'UNEXPECTED_REPLY',
};

/** EENVELOPE covers every refusal before the message itself; the SMTP command tells them apart. */
const ENVELOPE: Readonly<Record<string, string>> = {
  'MAIL FROM': 'SENDER_REJECTED',
  'RCPT TO': 'RECIPIENT_REJECTED',
  DATA: 'MESSAGE_REJECTED',
  // Refused by Nodemailer itself, before asking the server.
  API: 'ADDRESS_INVALID',
};

/** The PostgreSQL driver's own codes, for failures the server never answered. */
const DRIVER: Readonly<Record<string, string>> = {
  CONNECT_TIMEOUT: 'TIMEOUT',
  CONNECTION_CLOSED: 'CONNECTION_CLOSED',
  CONNECTION_DESTROYED: 'CONNECTION_CLOSED',
  CONNECTION_ENDED: 'CONNECTION_CLOSED',
};

/** Codes this application gives its own plain errors. */
const OWN: ReadonlySet<string> = new Set(['MAIL_NOT_CONFIGURED']);

/** PostgreSQL's error classes (Appendix A of its manual), then three characters. */
const SQLSTATE =
  /^(?:0[0-389ABFLPZ]|10|2[0-8BDF]|3[489BDF]|4[024]|5[34578]|72|F0|HV|P0|XX)[0-9A-Z]{3}$/;

const TLS_CODE = /^(?:EPROTO$|ERR_TLS_|ERR_SSL_)|CERT|^UNABLE_TO_/;

const UNEXPECTED = 'UNEXPECTED';
/** Causes can be nested in a circle, or made up on each read. */
const MAX_DEPTH = 10;

/**
 * Names a failure without its message, for logs and stored errors. Messages can quote email
 * addresses, query parameters and names, so nothing from them is ever returned. Error fields
 * can come from outside too: each is only looked up in a list, or must have an exact short form.
 *
 * - `APP_…`: a business rule, by its code
 * - `MAIL_…`: the mail server or the way to it, with the SMTP reply number if there was one
 * - `DB_…`: the database, by its SQLSTATE if it answered
 * - `NETWORK_…`: a connection problem that does not say whose
 * - `UNEXPECTED…`: anything else
 */
export function errorCode(error: unknown): string {
  try {
    const code = describe(error);
    return ERROR_CODE_PATTERN.test(code) ? code : UNEXPECTED;
  } catch {
    // A getter or proxy that throws. Reporting a failure must never cause another.
    return UNEXPECTED;
  }
}

function describe(error: unknown): string {
  let current = error;
  let inQuery = false;
  for (let depth = 0; depth < MAX_DEPTH && isObject(current); depth += 1) {
    if (current instanceof DomainError) return `APP_${current.code}`;
    // Drizzle wraps what the database said in an error of its own.
    inQuery ||= 'query' in current && 'params' in current;
    const code = codeOf(current, inQuery);
    if (code) return code;
    current = 'cause' in current ? current.cause : undefined;
  }
  return inQuery ? 'DB_QUERY_FAILED' : `${UNEXPECTED}${kindOf(error)}`;
}

function codeOf(error: object, inQuery: boolean): string | undefined {
  const code = 'code' in error ? error.code : undefined;
  if (typeof code !== 'string') return undefined;
  if (OWN.has(code)) return code;
  // Only Nodemailer names the command that failed.
  if ('command' in error && typeof error.command === 'string') {
    return mailCode(error, code, error.command);
  }
  if (SQLSTATE.test(code)) return `DB_${code}`;
  const driver = lookUp(DRIVER, code);
  if (driver) return `DB_${driver}`;
  const network = lookUp(NETWORK, code);
  if (network) return `${inQuery ? 'DB' : 'NETWORK'}_${network}`;
  const mail = lookUp(MAIL, code);
  return mail && `MAIL_${mail}`;
}

function mailCode(error: object, code: string, command: string): string {
  const reply = 'responseCode' in error ? error.responseCode : undefined;
  // Nodemailer reads every leading digit of the reply, which could be a phone number.
  const suffix =
    typeof reply === 'number' && Number.isInteger(reply) && reply >= 200 && reply <= 599
      ? `_${reply}`
      : '';
  return `MAIL_${mailFailure(error, code, command)}${suffix}`;
}

function mailFailure(error: object, code: string, command: string): string {
  if (code === 'EENVELOPE') return lookUp(ENVELOPE, command) ?? 'ENVELOPE_REJECTED';
  if (code === 'ESOCKET') {
    // Nodemailer keeps the code of the system error here.
    const original = 'originalCode' in error ? error.originalCode : undefined;
    if (typeof original !== 'string') return 'CONNECTION_FAILED';
    if (TLS_CODE.test(original)) return 'TLS_FAILED';
    return lookUp(NETWORK, original) ?? 'CONNECTION_FAILED';
  }
  return lookUp(MAIL, code) ?? lookUp(NETWORK, code) ?? 'FAILED';
}

/** The built-in errors a programming mistake raises. Other class names are not repeated. */
function kindOf(error: unknown): string {
  if (error instanceof TypeError) return '_TYPE_ERROR';
  if (error instanceof RangeError) return '_RANGE_ERROR';
  if (error instanceof ReferenceError) return '_REFERENCE_ERROR';
  if (error instanceof SyntaxError) return '_SYNTAX_ERROR';
  return '';
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

function lookUp(table: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}
