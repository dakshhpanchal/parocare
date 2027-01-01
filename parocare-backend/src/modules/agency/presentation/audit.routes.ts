import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { actorFrom } from '../../../shared/http/actor-from.js';
import { paginated, success } from '../../../shared/http/response.js';
import { paginatedSchema, successSchema } from '../../../shared/http/schemas.js';
import type { AuditReader } from '../application/audit-reader.js';

const entry = z.object({
  id: z.uuid(),
  at: z.string(),
  actorId: z.uuid(),
  actorName: z.string(),
  action: z.string(),
  entityType: z.string(),
  what: z.string(),
  entityId: z.uuid(),
  fields: z.array(z.string()),
});

export function registerAuditRoutes(app: FastifyInstance, trail: AuditReader): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  routes.get(
    '/api/v1/agency/audit-log',
    {
      schema: {
        querystring: z
          .object({
            page: z.coerce.number().int().min(1).default(1),
            pageSize: z.coerce.number().int().min(1).max(100).default(50),
            actorId: z.uuid().optional(),
            entityType: z.string().max(100).optional(),
            from: z.iso.date().optional(),
            to: z.iso.date().optional(),
          })
          .refine((value) => !value.from || !value.to || value.from <= value.to, {
            message: 'The start date must be on or before the end date.',
          }),
        response: { 200: paginatedSchema(entry) },
      },
    },
    async (request) => {
      const { page, pageSize, actorId, entityType, from, to } = request.query;
      const result = await trail.list(actorFrom(request), {
        page,
        pageSize,
        ...(actorId ? { actorId } : {}),
        ...(entityType ? { entityType } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      });
      return paginated(request.id, result.items, { page, pageSize, totalItems: result.totalItems });
    },
  );
  routes.get(
    '/api/v1/agency/audit-log/kinds',
    {
      schema: {
        response: {
          200: successSchema(z.array(z.object({ value: z.string(), label: z.string() }))),
        },
      },
    },
    async (request) => success(request.id, await trail.kinds(actorFrom(request))),
  );
}
