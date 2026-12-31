import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { actorFrom } from '../../../shared/http/actor-from.js';
import { calendarDate, version } from '../../../shared/http/fields.js';
import { csvDocument } from '../../../shared/csv/csv.js';
import { success } from '../../../shared/http/response.js';
import { successSchema } from '../../../shared/http/schemas.js';
import type { TimesheetService } from '../application/timesheet-service.js';

const status = z.enum(['open', 'submitted', 'approved']);
const span = { startsOn: calendarDate, endsOn: calendarDate };
const period = z.object({
  startsOn: z.string(),
  endsOn: z.string(),
  id: z.string().nullable(),
  status,
  version: z.number().int(),
  caregivers: z.number().int(),
  actualMinutes: z.number().int(),
  needsReview: z.number().int(),
  pending: z.number().int(),
  visits: z.number().int(),
  payableMinutes: z.number().int(),
  overtimeMinutes: z.number().int(),
  /** Extra travel is not billed for this period until someone verifies what was paid. */
  travelToReview: z.boolean(),
});
const row = z.object({
  caregiverId: z.uuid(),
  name: z.string(),
  engagement: z.enum(['employee', 'contractor']).nullable(),
  visits: z.number().int(),
  scheduledMinutes: z.number().int(),
  actualMinutes: z.number().int(),
  needsReview: z.number().int(),
  pending: z.number().int(),
  employeePayableMinutes: z.number().int(),
  contractorPayableMinutes: z.number().int(),
  travelMinutes: z.number().int(),
  payRateCents: z.number().int().nullable(),
  payCents: z.number().int().nullable(),
  overtimeMinutes: z.number().int(),
});
const detail = z.object({
  startsOn: z.string(),
  endsOn: z.string(),
  id: z.string().nullable(),
  status,
  version: z.number().int(),
  submittedAt: z.string().nullable(),
  approvedAt: z.string().nullable(),
  rows: z.array(row),
  /** Visits that stop the period being submitted. */
  toDecide: z.array(
    z.object({
      visitId: z.uuid(),
      date: z.string(),
      startMinute: z.number().int(),
      endMinute: z.number().int(),
      clientName: z.string(),
      caregiverName: z.string().nullable(),
      state: z.enum(['needsReview', 'pending']),
    }),
  ),
  /** Drives with no estimate, which are paid as no travel. Empty once approved. */
  unknownDrives: z.array(
    z.object({
      visitId: z.uuid(),
      caregiverId: z.uuid(),
      name: z.string(),
      date: z.string(),
      startMinute: z.number().int(),
    }),
  ),
  /**
   * Only for an approved period whose travel could not be matched with what was paid. `waiting`
   * until a person verifies it. Estimates follow today's settings and are never billed.
   */
  travelReview: z
    .object({
      waiting: z.boolean(),
      normalMinutes: z.number().int().nullable(),
      drives: z.array(
        z.object({
          visitId: z.uuid(),
          caregiverId: z.uuid(),
          name: z.string(),
          date: z.string(),
          startMinute: z.number().int(),
          estimateMinutes: z.number().int().nullable(),
          verifiedMinutes: z.number().int().nullable(),
        }),
      ),
    })
    .nullable(),
});
const one = <T extends z.ZodType>(schema: T) => ({ 200: successSchema(schema) });

export function registerTimesheetRoutes(app: FastifyInstance, timesheets: TimesheetService): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const base = '/api/v1/timesheets';
  const ok = z.object({});

  routes.get(base, { schema: { response: one(z.array(period)) } }, async (request) =>
    success(request.id, await timesheets.list(actorFrom(request))),
  );

  routes.get(
    `${base}/period`,
    { schema: { querystring: z.object(span), response: one(detail) } },
    async (request) =>
      success(request.id, await timesheets.detail(actorFrom(request), request.query)),
  );

  routes.get(
    `${base}/period/export`,
    { schema: { querystring: z.object(span) } },
    async (request, reply) => {
      const { filename, headers, rows } = await timesheets.csv(actorFrom(request), request.query);
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="${filename}"`);
      return reply.send(csvDocument(headers, rows));
    },
  );

  routes.post(
    `${base}/submit`,
    { schema: { body: z.strictObject(span), response: one(ok) } },
    async (request) => {
      await timesheets.submit(actorFrom(request), request.body);
      return success(request.id, {}, 'Submitted for approval');
    },
  );

  for (const action of ['approve', 'reopen'] as const) {
    routes.post(
      `${base}/${action}`,
      { schema: { body: z.strictObject({ ...span, version }), response: one(ok) } },
      async (request) => {
        const { version: seen, ...chosen } = request.body;
        await timesheets[action](actorFrom(request), chosen, seen);
        return success(request.id, {});
      },
    );
  }

  routes.post(
    `${base}/verify-travel`,
    {
      schema: {
        body: z.strictObject({
          ...span,
          version,
          normalMinutes: z.number().int().min(0).max(120),
          drives: z
            .array(z.strictObject({ visitId: z.uuid(), minutes: z.number().int().min(0).max(600) }))
            .max(5000),
        }),
        response: one(ok),
      },
    },
    async (request) => {
      const { startsOn, endsOn, version: seen, ...entered } = request.body;
      await timesheets.verifyTravel(actorFrom(request), { startsOn, endsOn }, seen, entered);
      return success(request.id, {}, 'Travel verified');
    },
  );
}
