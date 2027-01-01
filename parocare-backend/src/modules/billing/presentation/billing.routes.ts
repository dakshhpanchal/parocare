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
import { csvDocument } from '../../../shared/csv/csv.js';
import { success } from '../../../shared/http/response.js';
import { successSchema } from '../../../shared/http/schemas.js';
import type { BillingService } from '../application/billing-service.js';
import { ROUNDING_METHODS } from '../domain/billing.js';

const optionalInt = (min: number, max: number) => z.number().int().min(min).max(max).nullable();
const agreementBody = {
  basis: z.enum(['actual', 'scheduled']),
  rateCents: optionalInt(1, 10_000_000),
  minimumMinutes: optionalInt(1, 1440),
  roundingMinutes: optionalInt(1, 60),
  roundingMethod: z.enum(ROUNDING_METHODS).default('up'),
  taxBasisPoints: optionalInt(0, 5000),
  startsOn: calendarDate,
  endsOn: calendarDate.nullable(),
  notes: optionalText(500),
};
const agreement = z.object({
  ...saved,
  clientId: z.uuid(),
  clientName: z.string(),
  basis: z.enum(['actual', 'scheduled']),
  rateCents: z.number().int().nullable(),
  minimumMinutes: z.number().int().nullable(),
  roundingMinutes: z.number().int().nullable(),
  roundingMethod: z.enum(ROUNDING_METHODS),
  taxBasisPoints: z.number().int().nullable(),
  startsOn: z.string(),
  endsOn: z.string().nullable(),
  notes: z.string().nullable(),
});
const draft = z.object({
  ...saved,
  number: z.number().int(),
  clientId: z.uuid(),
  clientName: z.string(),
  startsOn: z.string(),
  endsOn: z.string(),
  status: z.enum(['draft', 'ready', 'void']),
  billableMinutes: z.number().int(),
  subtotalCents: z.number().int().nullable(),
  taxCents: z.number().int().nullable(),
  totalCents: z.number().int().nullable(),
  voidReason: z.string().nullable(),
});
const line = z.object({
  id: z.uuid(),
  visitId: z.uuid(),
  date: z.string(),
  actualMinutes: z.number().int().nullable(),
  billedMinutes: z.number().int(),
  travelMinutes: z.number().int(),
  rateCents: z.number().int().nullable(),
  amountCents: z.number().int().nullable(),
  live: z.boolean(),
  startMinute: z.number().int().nullable(),
  endMinute: z.number().int().nullable(),
  service: z.string().nullable(),
  caregiverName: z.string().nullable(),
});
const excluded = z.array(z.object({ visitId: z.uuid(), date: z.string(), reason: z.string() }));
const heldTravel = z.array(z.object({ visitId: z.uuid(), date: z.string() }));
const one = <T extends z.ZodType>(schema: T) => ({ 200: successSchema(schema) });
const made = <T extends z.ZodType>(schema: T) => ({ 201: successSchema(schema) });

export function registerBillingRoutes(app: FastifyInstance, billing: BillingService): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const base = '/api/v1/billing';
  const params = idParams;

  routes.get(
    `${base}/agreements`,
    {
      schema: {
        querystring: z.object({ clientId: z.uuid().optional() }),
        response: one(z.array(agreement)),
      },
    },
    async (request) =>
      success(request.id, await billing.agreementList(actorFrom(request), request.query.clientId)),
  );

  routes.post(
    '/api/v1/clients/:id/agreements',
    { schema: { params, body: z.strictObject(agreementBody), response: made(agreement) } },
    async (request, reply) => {
      reply.code(201);
      return success(
        request.id,
        await billing.addAgreement(actorFrom(request), request.params.id, request.body),
      );
    },
  );

  routes.patch(
    `${base}/agreements/:id`,
    {
      schema: {
        params,
        body: z.strictObject({ ...agreementBody, version }),
        response: one(agreement),
      },
    },
    async (request) =>
      success(
        request.id,
        await billing.updateAgreement(actorFrom(request), request.params.id, request.body),
      ),
  );

  routes.post(
    `${base}/agreements/:id/change`,
    {
      schema: {
        params,
        body: z.strictObject({
          basis: agreementBody.basis,
          rateCents: agreementBody.rateCents,
          minimumMinutes: agreementBody.minimumMinutes,
          roundingMinutes: agreementBody.roundingMinutes,
          roundingMethod: agreementBody.roundingMethod,
          taxBasisPoints: agreementBody.taxBasisPoints,
          notes: agreementBody.notes,
          effectiveFrom: calendarDate,
          version,
        }),
        response: made(agreement),
      },
    },
    async (request, reply) => {
      reply.code(201);
      return success(
        request.id,
        await billing.changeAgreement(actorFrom(request), request.params.id, request.body),
        'New terms saved',
      );
    },
  );

  routes.get(`${base}/drafts/:id/export`, { schema: { params } }, async (request, reply) => {
    const { filename, headers, rows } = await billing.draftCsv(
      actorFrom(request),
      request.params.id,
    );
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${filename}"`);
    return reply.send(csvDocument(headers, rows));
  });

  routes.get(`${base}/drafts`, { schema: { response: one(z.array(draft)) } }, async (request) =>
    success(request.id, await billing.draftList(actorFrom(request))),
  );

  routes.post(
    `${base}/drafts`,
    {
      schema: {
        body: z.strictObject({ clientId: z.uuid(), startsOn: calendarDate, endsOn: calendarDate }),
        response: made(z.object({ draft, excluded, heldTravel })),
      },
    },
    async (request, reply) => {
      reply.code(201);
      return success(
        request.id,
        await billing.createDraft(actorFrom(request), request.body),
        'Draft created',
      );
    },
  );

  routes.get(
    `${base}/drafts/:id`,
    {
      schema: {
        params,
        response: one(draft.extend({ lines: z.array(line), leftOut: excluded })),
      },
    },
    async (request) =>
      success(request.id, await billing.draft(actorFrom(request), request.params.id)),
  );

  routes.post(
    `${base}/drafts/:id/ready`,
    { schema: { params, body: z.strictObject({ version }), response: one(z.object({})) } },
    async (request) => {
      await billing.markReady(actorFrom(request), request.params.id, request.body.version);
      return success(request.id, {});
    },
  );

  routes.post(
    `${base}/drafts/:id/void`,
    {
      schema: {
        params,
        body: z.strictObject({ reason: requiredText(500), version }),
        response: one(z.object({})),
      },
    },
    async (request) => {
      await billing.voidDraft(actorFrom(request), request.params.id, request.body);
      return success(request.id, {});
    },
  );
}
