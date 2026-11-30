import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';

import type { Idempotent } from '../../../shared/http/idempotent.js';
import { paginatedSchema, successSchema } from '../../../shared/http/schemas.js';
import type { UserController } from './user.controller.js';
import {
  createUserBodySchema,
  deletedUserSchema,
  listUsersQuerySchema,
  updateUserBodySchema,
  userIdParamsSchema,
  userReadSchema,
} from './user.schema.js';

export function registerUserRoutes(
  app: FastifyInstance,
  controller: UserController,
  idempotent: Idempotent,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();

  routes.post(
    '/api/v1/users',
    {
      schema: {
        body: createUserBodySchema,
        response: { 201: successSchema(userReadSchema) },
      },
    },
    (request, reply) => idempotent(request, reply, 201, () => controller.create(request)),
  );

  routes.get(
    '/api/v1/users',
    {
      schema: {
        querystring: listUsersQuerySchema,
        response: { 200: paginatedSchema(userReadSchema) },
      },
    },
    (request) => controller.list(request),
  );

  routes.get(
    '/api/v1/users/:id',
    {
      schema: {
        params: userIdParamsSchema,
        response: { 200: successSchema(userReadSchema) },
      },
    },
    (request) => controller.getById(request),
  );

  routes.patch(
    '/api/v1/users/:id',
    {
      schema: {
        params: userIdParamsSchema,
        body: updateUserBodySchema,
        response: { 200: successSchema(userReadSchema) },
      },
    },
    (request) => controller.update(request),
  );

  routes.delete(
    '/api/v1/users/:id',
    {
      schema: {
        params: userIdParamsSchema,
        response: { 200: successSchema(deletedUserSchema) },
      },
    },
    (request) => controller.softDelete(request),
  );
}
