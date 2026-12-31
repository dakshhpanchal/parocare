/** Travel paid in an approved period beside what its drives add up to. */
export type PaidTravel = {
  caregiverId: string;
  engagement: 'employee' | 'contractor';
  paidMinutes: number;
  calculatedMinutes: number;
};

export interface PaidTravelLookup {
  /** The drive into each worked visit, estimated from the areas and drive times of now. */
  drives(periodId: string): Promise<Array<{ visitId: string; minutes: number | null }>>;
  /** For each caregiver and engagement, using the drives stored with the period. */
  compare(periodId: string): Promise<PaidTravel[]>;
}
