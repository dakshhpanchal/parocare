import { ValidationError } from '../../../shared/errors/domain-error.js';
import type { RecordMeta } from '../../../shared/persistence/record-store.js';

/** A group of nearby places, such as a neighbourhood or a few villages. */
export type Area = RecordMeta & {
  name: string;
  /** First three characters of postal codes in the area, like V6K. */
  postalPrefixes: string[];
};

const PREFIX = /^[A-Z]\d[A-Z]$/;

/** The prefix of a Canadian postal code, or null for anything else. */
export function prefixOf(postalCode: string): string | null {
  const prefix = postalCode.replace(/\s+/g, '').toUpperCase().slice(0, 3);
  return PREFIX.test(prefix) ? prefix : null;
}

/** Upper-cased, without spaces or repeats, sorted. Refuses anything not like V6K. */
export function normalizePrefixes(input: readonly string[]): string[] {
  const prefixes = new Set<string>();
  for (const raw of input) {
    const prefix = raw.replace(/\s+/g, '').toUpperCase();
    if (!prefix) {
      continue;
    }
    if (!PREFIX.test(prefix)) {
      throw new ValidationError(
        `“${raw.trim()}” isn’t a postal prefix. Use the first three characters, like V6K.`,
      );
    }
    prefixes.add(prefix);
  }
  return [...prefixes].sort();
}

/** The usual drive between two areas. The smaller id is always first. */
export type AreaTravel = RecordMeta & {
  firstAreaId: string;
  secondAreaId: string;
  minutes: number;
};

export const MAX_TRAVEL_MINUTES = 600;

export function orderedPair(a: string, b: string): { firstAreaId: string; secondAreaId: string } {
  return a < b ? { firstAreaId: a, secondAreaId: b } : { firstAreaId: b, secondAreaId: a };
}
