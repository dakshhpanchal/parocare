import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { operatorFrom } from '../../../shared/http/actor-from.js';
import { paginated, success } from '../../../shared/http/response.js';
import { paginatedSchema, successSchema } from '../../../shared/http/schemas.js';
import type { DemoRequestService } from '../application/demo-request-service.js';
import {
  CAREGIVER_COUNTS,
  DEMO_REQUEST_STATUSES,
  type DemoRequest,
} from '../domain/demo-request.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => (value ? value : null));

const submitBody = z.strictObject({
  name: text(200),
  email: z.email().max(320),
  organization: text(200),
  phone: optional(40),
  caregiverCount: z
    .enum(CAREGIVER_COUNTS)
    .nullish()
    .transform((value) => value ?? null),
  message: optional(2000),
  /** Left blank by people; filled in by form-filling robots. */
  website: z.string().max(200).optional(),
});

const status = z.enum(DEMO_REQUEST_STATUSES);
const demoRequest = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  organization: z.string(),
  phone: z.string().nullable(),
  caregiverCount: z.enum(CAREGIVER_COUNTS).nullable(),
  message: z.string().nullable(),
  status,
  createdAt: z.iso.datetime(),
  handledAt: z.iso.datetime().nullable(),
  version: z.number().int(),
});

function view(request: DemoRequest) {
  return {
    id: request.id,
    name: request.name,
    email: request.email,
    organization: request.organization,
    phone: request.phone,
    caregiverCount: request.caregiverCount,
    message: request.message,
    status: request.status,
    createdAt: request.createdAt.toISOString(),
    handledAt: request.handledAt?.toISOString() ?? null,
    version: request.version,
  };
}

export function registerDemoRequestRoutes(
  app: FastifyInstance,
  demoRequests: DemoRequestService,
  options: { submissionsPerMinute: number },
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();

  routes.post(
    '/api/public/v1/demo-requests',
    {
      config: {
        public: true,
        rateLimit: { max: options.submissionsPerMinute, timeWindow: '1 minute' },
      },
      schema: {
        security: [],
        body: submitBody,
        response: { 201: successSchema(z.object({ received: z.literal(true) })) },
      },
    },
    async (request, reply) => {
      const { website, ...input } = request.body;
      // A robot gets the same answer as a person, so it learns nothing from the reply.
      if (!website) await demoRequests.submit(input);
      return reply
        .status(201)
        .send(success(request.id, { received: true as const }, 'Thank you; we will be in touch'));
    },
  );

  routes.get(
    '/api/platform/v1/demo-requests',
    {
      schema: {
        querystring: z.object({
          page: z.coerce.number().int().min(1).default(1),
          limit: z.coerce.number().int().min(1).max(100).default(20),
          status: status.optional(),
        }),
        response: { 200: paginatedSchema(demoRequest) },
      },
    },
    async (request) => {
      const { page, limit } = request.query;
      const result = await demoRequests.list(operatorFrom(request), {
        page,
        limit,
        ...(request.query.status ? { status: request.query.status } : {}),
      });
      return paginated(
        request.id,
        result.items.map(view),
        { page, pageSize: limit, totalItems: result.totalItems },
        'Demo requests',
      );
    },
  );

  routes.post(
    '/api/platform/v1/demo-requests/:id/status',
    {
      schema: {
        params: z.strictObject({ id: z.uuid() }),
        body: z.strictObject({ status, expectedVersion: z.number().int().positive() }),
        response: { 200: successSchema(demoRequest) },
      },
    },
    async (request) =>
      success(
        request.id,
        view(
          await demoRequests.setStatus(
            operatorFrom(request),
            request.params.id,
            request.body.status,
            request.body.expectedVersion,
          ),
        ),
        'Demo request updated',
      ),
  );
}
