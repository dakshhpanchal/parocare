import { z } from 'zod';

import { successSchema } from '../../../shared/http/schemas.js';

const nameSchema = z.string().trim().min(1).max(200);
const ownerEmailSchema = z.string().trim().pipe(z.email().max(320));

export const CANADIAN_TIMEZONES = [
  'America/Vancouver',
  'America/Edmonton',
  'America/Regina',
  'America/Winnipeg',
  'America/Toronto',
  'America/Halifax',
  'America/Moncton',
  'America/St_Johns',
  'America/Whitehorse',
  'America/Yellowknife',
  'America/Iqaluit',
] as const;
export const PROVINCES = [
  'AB',
  'BC',
  'MB',
  'NB',
  'NL',
  'NS',
  'NT',
  'NU',
  'ON',
  'PE',
  'QC',
  'SK',
  'YT',
] as const;

export const agencyCreationBodySchema = z.strictObject({
  agencyName: nameSchema,
  ownerEmail: ownerEmailSchema,
  ownerName: nameSchema,
  timezone: z.enum(CANADIAN_TIMEZONES).default('America/Vancouver'),
  province: z.enum(PROVINCES).default('BC'),
});

export const agencyCreationResponseSchema = successSchema(
  z.strictObject({
    agencyId: z.uuid(),
    agencyName: z.string(),
    status: z.literal('active'),
    ownerInvitationStatus: z.literal('queued'),
  }),
);
