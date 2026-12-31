import type { RecordMeta } from '../../../shared/persistence/record-store.js';

export const ROUNDING_METHODS = ['up', 'nearest', 'down'] as const;
export type RoundingMethod = (typeof ROUNDING_METHODS)[number];

export type Agreement = RecordMeta & {
  clientId: string;
  /** Bill what was worked, or what was scheduled. */
  basis: 'actual' | 'scheduled';
  /** Per hour. Blank until agreed: hours are still drafted, without amounts. */
  rateCents: number | null;
  minimumMinutes: number | null;
  /** Round each visit to a multiple of this. */
  roundingMinutes: number | null;
  /** Which way to round, as the signed agreement says. */
  roundingMethod: RoundingMethod;
  taxBasisPoints: number | null;
  startsOn: string;
  endsOn: string | null;
  notes: string | null;
};

export type Draft = RecordMeta & {
  number: number;
  clientId: string;
  startsOn: string;
  endsOn: string;
  status: 'draft' | 'ready' | 'void';
  billableMinutes: number;
  subtotalCents: number | null;
  taxCents: number | null;
  totalCents: number | null;
  voidReason: string | null;
};

export type DraftLine = RecordMeta & {
  draftId: string;
  visitId: string;
  date: string;
  actualMinutes: number | null;
  billedMinutes: number;
  /** Travel above normal, billed because the client was told beforehand. */
  travelMinutes: number;
  rateCents: number | null;
  amountCents: number | null;
  live: boolean;
};

/** Minutes to bill for one visit under an agreement. */
export function billedMinutes(
  agreement: Pick<Agreement, 'minimumMinutes' | 'roundingMinutes'> & {
    roundingMethod?: RoundingMethod;
  },
  minutes: number,
): number {
  if (minutes <= 0) {
    return 0;
  }
  const step = agreement.roundingMinutes;
  const round = { up: Math.ceil, nearest: Math.round, down: Math.floor }[
    agreement.roundingMethod ?? 'up'
  ];
  // Rounding down never takes a visit that happened to nothing.
  const rounded = step ? Math.max(round(minutes / step) * step, step) : minutes;
  return Math.max(rounded, agreement.minimumMinutes ?? 0);
}
