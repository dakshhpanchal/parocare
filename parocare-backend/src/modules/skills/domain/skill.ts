import type { RecordMeta } from '../../../shared/persistence/record-store.js';

/** One of the agency's skills. A plain label: caregivers and client requirements keep its name. */
export type Skill = RecordMeta & { name: string };
