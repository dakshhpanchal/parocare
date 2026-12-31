import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { actorFrom } from '../../../shared/http/actor-from.js';
import { idParams, requiredText, saved, version } from '../../../shared/http/fields.js';
import { success } from '../../../shared/http/response.js';
import { successSchema } from '../../../shared/http/schemas.js';
import type { AreaService } from '../application/area-service.js';
import { MAX_TRAVEL_MINUTES } from '../domain/area.js';

const area = z.object({ ...saved, name: z.string(), postalPrefixes: z.array(z.string()) });
const prefixes = z.array(z.string().max(10)).max(50);
const pair = z.object({
  ...saved,
  firstAreaId: z.uuid(),
  secondAreaId: z.uuid(),
  minutes: z.number().int(),
});
const impact = z.object({
  name: z.string(),
  addresses: z.number().int(),
  caregivers: z.number().int(),
  driveTimes: z.number().int(),
  upcomingVisits: z.number().int(),
  unsettledVisits: z.number().int(),
  token: z.string(),
});
const list = z.object({ areas: z.array(area), travel: z.array(pair) });

export function registerAreaRoutes(app: FastifyInstance, areas: AreaService): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const base = '/api/v1/agency/areas';
  const byId = `${base}/:id`;

  routes.get(base, { schema: { response: { 200: successSchema(list) } } }, async (request) =>
    success(request.id, await areas.list(actorFrom(request))),
  );

  routes.post(
    base,
    {
      schema: {
        body: z.strictObject({ name: requiredText(100), postalPrefixes: prefixes.optional() }),
        response: { 201: successSchema(area) },
      },
    },
    async (request, reply) => {
      reply.code(201);
      return success(
        request.id,
        await areas.add(actorFrom(request), request.body.name, request.body.postalPrefixes),
        'Area added',
      );
    },
  );

  routes.patch(
    byId,
    {
      schema: {
        params: idParams,
        body: z.strictObject({
          name: requiredText(100),
          postalPrefixes: prefixes.optional(),
          version,
        }),
        response: { 200: successSchema(area) },
      },
    },
    async (request) =>
      success(
        request.id,
        await areas.update(actorFrom(request), request.params.id, request.body),
        'Area saved',
      ),
  );

  routes.get(
    `${byId}/impact`,
    { schema: { params: idParams, response: { 200: successSchema(impact) } } },
    async (request) =>
      success(request.id, await areas.impact(actorFrom(request), request.params.id)),
  );

  routes.delete(
    byId,
    {
      schema: {
        params: idParams,
        // The token of the impact that was confirmed.
        querystring: z.strictObject({ confirmed: requiredText(100) }),
        response: { 200: successSchema(z.object({})) },
      },
    },
    async (request) => {
      await areas.remove(actorFrom(request), request.params.id, request.query.confirmed);
      return success(request.id, {}, 'Area removed');
    },
  );

  routes.put(
    '/api/v1/agency/travel',
    {
      schema: {
        body: z.strictObject({
          fromAreaId: z.uuid(),
          toAreaId: z.uuid(),
          minutes: z.number().int().min(0).max(MAX_TRAVEL_MINUTES).nullable(),
        }),
        response: { 200: successSchema(pair.nullable()) },
      },
    },
    async (request) =>
      success(request.id, await areas.setTravel(actorFrom(request), request.body), 'Travel saved'),
  );
}
