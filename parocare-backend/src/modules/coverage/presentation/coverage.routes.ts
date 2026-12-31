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
import { success } from '../../../shared/http/response.js';
import { successSchema } from '../../../shared/http/schemas.js';
import { visitBody, visitSchema } from '../../scheduling/presentation/scheduling.routes.js';
import type { CoverageService } from '../application/coverage-service.js';
import { OFFER_STATUSES } from '../domain/coverage.js';

const owner = z.object({ id: z.uuid(), name: z.string() }).nullable();
const queueItem = z.object({
  visit: visitSchema,
  priority: z.enum(['EP0', 'EP1']),
  reason: z.string(),
  status: z.enum(['uncovered', 'offered', 'accepted', 'escalated', 'problem']),
  pendingOffers: z.number().int(),
  acceptedOffers: z.number().int(),
  owner,
});
const callOff = z.object({
  ...saved,
  caregiverName: z.string(),
  reason: z.string(),
  receivedText: z.string().nullable(),
  recordedText: z.string(),
  recordedBy: z.string().nullable(),
  correctedText: z.string().nullable(),
  correctedBy: z.string().nullable(),
  correctionReason: z.string().nullable(),
});
const suggestion = z.object({
  caregiverId: z.uuid(),
  name: z.string(),
  phone: z.string().nullable(),
  engagement: z.enum(['employee', 'contractor']).nullable(),
  outcome: z.enum(['eligible', 'warning', 'blocked']),
  reasons: z.array(z.string()),
  concerns: z.array(
    z.object({ severity: z.enum(['block', 'warning']), code: z.string(), message: z.string() }),
  ),
  knownToClient: z.boolean(),
  weeklyMinutesBefore: z.number().int(),
  weeklyMinutesAfter: z.number().int(),
  preferredWeeklyMinutes: z.number().int().nullable(),
  sameDay: z.array(z.object({ startMinute: z.number().int(), endMinute: z.number().int() })),
  canSignIn: z.boolean(),
  areas: z.array(z.string()),
  travelMinutes: z.number().int().nullable(),
  travelFrom: z.enum(['previousVisit', 'area']).nullable(),
  offer: z
    .object({
      status: z.enum([...OFFER_STATUSES, 'ended']),
      deadlineText: z.string(),
      respondedText: z.string().nullable(),
    })
    .nullable(),
});
const offer = z.object({
  canAnswer: z.boolean(),
  id: z.uuid(),
  caregiverId: z.uuid(),
  caregiverName: z.string(),
  status: z.enum(OFFER_STATUSES),
  message: z.string().nullable(),
  deadlineText: z.string(),
  sentText: z.string(),
  respondedText: z.string().nullable(),
  closedReason: z.string().nullable(),
  endedText: z.string().nullable(),
});
const empty = z.object({});
const one = <T extends z.ZodType>(schema: T) => ({ 200: successSchema(schema) });

export function registerCoverageRoutes(
  app: FastifyInstance,
  coverage: CoverageService,
  idempotent: Idempotent,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const base = '/api/v1/coverage';
  const visit = `${base}/visits/:id`;
  const params = idParams;

  routes.get(base, { schema: { response: one(z.array(queueItem)) } }, async (request) => {
    const items = await coverage.queue(actorFrom(request));
    return success(
      request.id,
      items.map((item) => ({ ...item, visit: visitBody(item.visit) })),
    );
  });

  routes.post(
    `${visit}/call-off`,
    {
      schema: {
        params,
        body: z.strictObject({
          reason: requiredText(500),
          received: z
            .strictObject({ date: calendarDate, minute: z.number().int().min(0).max(1439) })
            .nullable(),
          version,
        }),
        response: one(empty),
      },
    },
    async (request) => {
      await coverage.callOff(actorFrom(request), request.params.id, request.body);
      return success(request.id, {}, 'Call-off recorded');
    },
  );

  routes.get(
    `${visit}/call-offs`,
    { schema: { params, response: one(z.array(callOff)) } },
    async (request) =>
      success(request.id, await coverage.callOffsFor(actorFrom(request), request.params.id)),
  );

  routes.post(
    `${base}/call-offs/:id/correction`,
    {
      schema: {
        params,
        body: z.strictObject({ reason: requiredText(500), version }),
        response: one(empty),
      },
    },
    async (request) => {
      await coverage.correctCallOff(actorFrom(request), request.params.id, request.body);
      return success(request.id, {}, 'Call-off corrected');
    },
  );

  routes.get(
    `${base}/staff`,
    { schema: { response: one(z.array(z.object({ id: z.uuid(), name: z.string() }))) } },
    async (request) => success(request.id, await coverage.staffForCover(actorFrom(request))),
  );

  routes.put(
    `${visit}/owner`,
    {
      schema: {
        params,
        body: z.strictObject({ userId: z.uuid().nullable(), version }),
        response: one(empty),
      },
    },
    async (request) => {
      await coverage.setOwner(actorFrom(request), request.params.id, request.body);
      return success(request.id, {}, 'Saved');
    },
  );

  routes.post(
    `${visit}/move`,
    {
      schema: {
        params,
        body: z.strictObject({
          date: calendarDate,
          startMinute: z.number().int().min(0).max(1439),
          endMinute: z.number().int().min(1).max(2880),
          familyAgreement: requiredText(400),
          version,
        }),
        response: one(visitSchema),
      },
    },
    async (request) =>
      success(
        request.id,
        visitBody(await coverage.move(actorFrom(request), request.params.id, request.body)),
        'Visit moved',
      ),
  );

  routes.get(
    `${visit}/suggestions`,
    {
      schema: {
        params,
        response: one(
          z.object({
            visit: visitSchema,
            suggestions: z.array(suggestion),
            defaultDeadlineMinutes: z.number().int().nullable(),
            owner,
          }),
        ),
      },
    },
    async (request) => {
      const result = await coverage.suggestions(actorFrom(request), request.params.id);
      return success(request.id, { ...result, visit: visitBody(result.visit) });
    },
  );

  routes.post(
    `${visit}/assign`,
    {
      schema: {
        params,
        body: z.strictObject({ version, caregiverId: z.uuid(), overrideReason: optionalText(500) }),
        response: one(empty),
      },
    },
    async (request) => {
      await coverage.assign(actorFrom(request), request.params.id, request.body);
      return success(request.id, {}, 'Assigned');
    },
  );

  routes.get(
    `${visit}/offers`,
    { schema: { params, response: one(z.array(offer)) } },
    async (request) =>
      success(request.id, await coverage.offersFor(actorFrom(request), request.params.id)),
  );

  routes.post(
    `${visit}/offers`,
    {
      schema: {
        params,
        body: z.strictObject({
          version,
          caregiverId: z.uuid(),
          deadlineMinutes: z.number().int().min(1).max(10_080),
          message: optionalText(500),
        }),
        response: { 201: successSchema(empty) },
      },
    },
    (request, reply) =>
      idempotent(request, reply, 201, async () => {
        await coverage.sendOffer(actorFrom(request), request.params.id, request.body);
        return success(request.id, {}, 'Offer sent');
      }),
  );

  for (const action of ['withdraw', 'confirm'] as const) {
    routes.post(
      `${base}/offers/:id/${action}`,
      { schema: { params, response: one(empty) } },
      async (request) => {
        await coverage[action](actorFrom(request), request.params.id);
        return success(request.id, {});
      },
    );
  }
}
