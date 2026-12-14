import type { RecordMeta } from '../../../shared/persistence/record-store.js';

/** A group of nearby places, such as a neighbourhood or a few villages. */
export type Area = RecordMeta & { name: string };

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
