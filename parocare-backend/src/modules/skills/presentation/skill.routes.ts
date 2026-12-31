import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { actorFrom } from '../../../shared/http/actor-from.js';
import { idParams, requiredText, saved, version } from '../../../shared/http/fields.js';
import { success } from '../../../shared/http/response.js';
import { successSchema } from '../../../shared/http/schemas.js';
import type { SkillService } from '../application/skill-service.js';

const skill = z.object({ ...saved, name: z.string() });
const listed = skill.extend({
  caregivers: z.number().int().nullable(),
  clients: z.number().int().nullable(),
});
const impact = z.object({
  from: z.string(),
  into: z.string(),
  caregivers: z.array(z.string()),
  clients: z.array(z.string()),
  token: z.string(),
});

export function registerSkillRoutes(app: FastifyInstance, skills: SkillService): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const base = '/api/v1/skills';
  const byId = `${base}/:id`;
  const params = idParams;

  routes.get(
    base,
    { schema: { response: { 200: successSchema(z.array(listed)) } } },
    async (request) => success(request.id, await skills.list(actorFrom(request))),
  );

  routes.post(
    base,
    {
      schema: {
        body: z.strictObject({ name: requiredText(100) }),
        response: { 201: successSchema(skill) },
      },
    },
    async (request, reply) => {
      reply.code(201);
      return success(
        request.id,
        await skills.add(actorFrom(request), request.body.name),
        'Skill added',
      );
    },
  );

  routes.patch(
    byId,
    {
      schema: {
        params,
        body: z.strictObject({ name: requiredText(100), version }),
        response: { 200: successSchema(skill) },
      },
    },
    async (request) =>
      success(
        request.id,
        await skills.rename(actorFrom(request), request.params.id, request.body),
        'Skill saved',
      ),
  );

  routes.delete(
    byId,
    { schema: { params, response: { 200: successSchema(z.object({})) } } },
    async (request) => {
      await skills.remove(actorFrom(request), request.params.id);
      return success(request.id, {}, 'Skill removed');
    },
  );

  routes.get(
    `${byId}/merge-impact`,
    {
      schema: {
        params,
        querystring: z.strictObject({ into: z.uuid() }),
        response: { 200: successSchema(impact) },
      },
    },
    async (request) =>
      success(
        request.id,
        await skills.mergeImpact(actorFrom(request), request.params.id, request.query.into),
      ),
  );

  routes.post(
    `${byId}/merge`,
    {
      schema: {
        params,
        // The token of the impact that was confirmed.
        body: z.strictObject({ intoId: z.uuid(), confirmed: requiredText(100) }),
        response: { 200: successSchema(skill) },
      },
    },
    async (request) =>
      success(
        request.id,
        await skills.merge(actorFrom(request), request.params.id, request.body),
        'Skills merged',
      ),
  );
}
