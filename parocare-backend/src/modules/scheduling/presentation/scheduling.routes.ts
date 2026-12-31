import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { actorFrom } from '../../../shared/http/actor-from.js';
import {
  calendarDate,
  idParams,
  optionalText,
  requiredText,
  saved,
  version,
} from '../../../shared/http/fields.js';
import type { Idempotent } from '../../../shared/http/idempotent.js';
import { paginated, success } from '../../../shared/http/response.js';
import { paginatedSchema, pageQueryShape, successSchema } from '../../../shared/http/schemas.js';
import {
  CHANGED_FIELDS,
  type SchedulingService,
  type VisitView,
} from '../application/scheduling-service.js';
import { SCOPES, VISIT_STATUSES } from '../domain/visit.js';

const minute = z.number().int().min(0).max(2880);
const termsBody = {
  locationId: z.uuid(),
  startMinute: minute,
  endMinute: minute,
  service: optionalText(200),
  instructions: optionalText(5000),
};
/** Only visits made before a service was required can lack one. */
const newTermsBody = { ...termsBody, service: requiredText(200) };
const reason = optionalText(500);
const scope = z.enum(SCOPES);

export const visitSchema = z.object({
  ...saved,
  clientId: z.uuid(),
  clientName: z.string(),
  locationId: z.uuid(),
  locationLabel: z.string(),
  address: z.string(),
  seriesId: z.string().nullable(),
  date: z.string(),
  startMinute: z.number().int(),
  endMinute: z.number().int(),
  service: z.string().nullable(),
  instructions: z.string().nullable(),
  status: z.enum(VISIT_STATUSES),
  caregiverId: z.string().nullable(),
  caregiverName: z.string().nullable(),
  assignedAs: z.enum(['employee', 'contractor']).nullable(),
  overrideReason: z.string().nullable(),
  published: z.boolean(),
  escalated: z.boolean(),
  scheduledMinutes: z.number().int(),
  started: z.boolean(),
  /** Its time is up, so it can be neither covered nor called off. */
  ended: z.boolean(),
  cancelReason: z.string().nullable(),
  priority: z.enum(['EP0', 'EP1']),
  extraTravelAgreed: z.boolean(),
  moveNote: z.string().nullable(),
  problems: z.array(z.object({ code: z.string(), message: z.string() })),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
});

export function visitBody(visit: VisitView) {
  return {
    ...visit,
    published: visit.publishedAt !== null,
    escalated: visit.escalatedAt !== null,
  };
}

const bulk = {
  unreachable: z.array(z.string()),
  changed: z.number().int(),
  leftOpen: z.array(z.object({ date: z.string(), reason: z.string() })),
};
const summary = z.object({
  weekStart: z.string(),
  ready: z.number().int(),
  remainingDrafts: z.number().int(),
  open: z.number().int(),
  alreadyPublished: z.number().int(),
  caregivers: z.number().int(),
  notified: z.array(z.string()),
  publishedEarlier: z.array(z.string()),
  unreachable: z.array(z.string()),
  conflicts: z.array(
    z.object({
      visitId: z.uuid(),
      date: z.string(),
      clientName: z.string(),
      message: z.string(),
    }),
  ),
});
const timeImpact = z.object({
  affected: z.array(
    z.object({
      visitId: z.uuid(),
      date: calendarDate,
      startMinute: minute,
      endMinute: minute,
      before: z.string().nullable(),
      after: z.string().nullable(),
    }),
  ),
  lostAssignments: z.array(
    z.object({
      visitId: z.uuid(),
      date: calendarDate,
      startMinute: minute,
      endMinute: minute,
      caregiverName: z.string(),
      reason: z.string(),
    }),
  ),
  groups: z.array(
    z.object({
      startMinute: z.number().int(),
      endMinute: z.number().int(),
      visits: z.number().int(),
      from: z.string(),
      to: z.string().nullable(),
    }),
  ),
  token: z.string().nullable(),
});
const change = z.object({
  id: z.uuid(),
  reason: z.string(),
  at: z.string(),
  by: z.string().nullable(),
  changes: z.array(
    z.object({
      field: z.enum(CHANGED_FIELDS as [string, ...string[]]),
      before: z.string().nullable(),
      after: z.string().nullable(),
    }),
  ),
});
const checkResult = z.object({
  outcome: z.enum(['eligible', 'warning', 'blocked']),
  findings: z.array(
    z.object({
      severity: z.enum(['block', 'warning']),
      code: z.string(),
      message: z.string(),
    }),
  ),
  engagement: z.enum(['employee', 'contractor']).nullable(),
  overridable: z.boolean(),
});

const one = <T extends z.ZodType>(schema: T) => ({ 200: successSchema(schema) });
const made = <T extends z.ZodType>(schema: T) => ({ 201: successSchema(schema) });

export function registerSchedulingRoutes(
  app: FastifyInstance,
  scheduling: SchedulingService,
  idempotent: Idempotent,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const base = '/api/v1/schedule';
  const visits = `${base}/visits`;
  const params = idParams;
  const dated = z.object({ date: calendarDate });

  routes.get(
    '/api/v1/agency/travel/missing',
    {
      schema: {
        response: one(
          z.object({
            pairs: z.array(
              z.object({
                firstAreaId: z.uuid(),
                secondAreaId: z.uuid(),
                firstAreaName: z.string(),
                secondAreaName: z.string(),
                uses: z.number().int(),
              }),
            ),
          }),
        ),
      },
    },
    async (request) =>
      success(request.id, { pairs: await scheduling.missingTravel(actorFrom(request)) }),
  );

  routes.get(
    `${base}/week`,
    {
      schema: {
        querystring: z.object({ date: calendarDate.optional() }),
        response: one(
          z.object({ weekStart: z.string(), today: z.string(), visits: z.array(visitSchema) }),
        ),
      },
    },
    async (request) => {
      const week = await scheduling.week(actorFrom(request), request.query.date ?? null);
      return success(request.id, { ...week, visits: week.visits.map(visitBody) });
    },
  );

  routes.get(
    `${base}/people`,
    {
      schema: {
        response: one(
          z.array(
            z.object({
              id: z.uuid(),
              name: z.string(),
              engagement: z.enum(['employee', 'contractor']).nullable(),
            }),
          ),
        ),
      },
    },
    async (request) => success(request.id, await scheduling.people(actorFrom(request))),
  );

  routes.get(
    '/api/v1/clients/:id/visits',
    {
      schema: {
        params,
        querystring: z.object({ page: pageQueryShape.page, pageSize: pageQueryShape.pageSize }),
        response: { 200: paginatedSchema(visitSchema) },
      },
    },
    async (request) => {
      const result = await scheduling.forClientPage(
        actorFrom(request),
        request.params.id,
        request.query,
      );
      return paginated(request.id, result.items.map(visitBody), {
        ...request.query,
        totalItems: result.totalItems,
      });
    },
  );

  routes.post(
    `${base}/check`,
    {
      schema: {
        body: z.strictObject({
          visitId: z.uuid().nullable(),
          clientId: z.uuid(),
          locationId: z.uuid().nullable().default(null),
          date: calendarDate,
          startMinute: minute,
          endMinute: minute,
          caregiverId: z.uuid(),
        }),
        response: one(checkResult),
      },
    },
    async (request) =>
      success(request.id, await scheduling.check(actorFrom(request), request.body)),
  );

  routes.post(
    visits,
    {
      schema: {
        body: z.strictObject({
          ...newTermsBody,
          clientId: z.uuid(),
          date: calendarDate,
          caregiverId: z.uuid().nullable(),
          overrideReason: reason,
        }),
        response: made(visitSchema),
      },
    },
    (request, reply) =>
      idempotent(request, reply, 201, async () =>
        success(request.id, visitBody(await scheduling.create(actorFrom(request), request.body))),
      ),
  );

  routes.post(
    `${base}/series`,
    {
      schema: {
        body: z.strictObject({
          ...newTermsBody,
          clientId: z.uuid(),
          caregiverId: z.uuid().nullable(),
          weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
          startsOn: calendarDate,
          endsOn: calendarDate.nullable(),
        }),
        response: made(
          z.object({ id: z.uuid(), created: z.number().int(), leftOpen: bulk.leftOpen }),
        ),
      },
    },
    (request, reply) =>
      idempotent(request, reply, 201, async () =>
        success(request.id, await scheduling.createSeries(actorFrom(request), request.body)),
      ),
  );

  routes.get(`${visits}/:id`, { schema: { params, response: one(visitSchema) } }, async (request) =>
    success(request.id, visitBody(await scheduling.get(actorFrom(request), request.params.id))),
  );

  routes.get(
    `${visits}/:id/changes`,
    { schema: { params, response: one(z.array(change)) } },
    async (request) =>
      success(request.id, await scheduling.history(actorFrom(request), request.params.id)),
  );

  routes.get(
    `${visits}/:id/time-impact`,
    {
      schema: {
        params,
        querystring: z.object({
          startMinute: z.coerce.number().pipe(minute),
          endMinute: z.coerce.number().pipe(minute),
          scope: scope.exclude(['this']),
          caregiverId: z.union([z.uuid(), z.literal('open')]).optional(),
          locationId: z.uuid().optional(),
        }),
        response: one(timeImpact),
      },
    },
    async (request) =>
      success(
        request.id,
        await scheduling.timeImpact(actorFrom(request), request.params.id, request.query),
      ),
  );

  // Send the entire draft in a body so service and care instructions stay out of URLs.
  routes.post(
    `${visits}/:id/time-impact`,
    {
      schema: {
        params,
        body: z.strictObject({
          ...termsBody,
          date: calendarDate,
          caregiverId: z.uuid().nullable(),
          scope: scope.exclude(['this']),
          version,
        }),
        response: one(timeImpact),
      },
    },
    async (request) =>
      success(
        request.id,
        await scheduling.timeImpact(actorFrom(request), request.params.id, request.body),
      ),
  );

  routes.put(
    `${visits}/:id`,
    {
      schema: {
        params,
        body: z.strictObject({
          ...termsBody,
          date: calendarDate,
          caregiverId: z.uuid().nullable(),
          scope,
          overrideReason: reason,
          changeReason: reason.default(null),
          // The token of the time impact that was confirmed.
          confirmedTimes: optionalText(100).default(null),
          version,
        }),
        response: one(z.object({ visit: visitSchema, ...bulk })),
      },
    },
    async (request) => {
      const result = await scheduling.update(actorFrom(request), request.params.id, request.body);
      return success(request.id, { ...result, visit: visitBody(result.visit) });
    },
  );

  routes.post(
    `${visits}/:id/extra-travel`,
    {
      schema: {
        params,
        body: z.strictObject({ agreed: z.boolean(), version }),
        response: one(visitSchema),
      },
    },
    async (request) =>
      success(
        request.id,
        visitBody(
          await scheduling.setExtraTravel(actorFrom(request), request.params.id, request.body),
        ),
        'Saved',
      ),
  );

  routes.post(
    `${visits}/:id/cancel`,
    {
      schema: {
        params,
        body: z.strictObject({ reason: requiredText(500), scope, version }),
        response: one(z.object(bulk)),
      },
    },
    async (request) =>
      success(
        request.id,
        await scheduling.cancel(actorFrom(request), request.params.id, request.body),
      ),
  );

  routes.get(
    `${base}/publication`,
    { schema: { querystring: dated, response: one(summary) } },
    async (request) =>
      success(request.id, await scheduling.publishSummary(actorFrom(request), request.query.date)),
  );

  routes.post(
    `${base}/publication`,
    {
      schema: { body: z.strictObject({ date: calendarDate }), response: one(summary) },
    },
    async (request) =>
      success(request.id, await scheduling.publish(actorFrom(request), request.body.date)),
  );
}
