import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';

import { actorFrom } from '../../../shared/http/actor-from.js';
import type { Idempotent } from '../../../shared/http/idempotent.js';
import { paginated, success } from '../../../shared/http/response.js';
import { paginatedSchema, successSchema } from '../../../shared/http/schemas.js';
import type { AccountService } from '../application/account-service.js';
import * as schemas from './schemas.js';

export function registerAccountRoutes(
  app: FastifyInstance,
  accounts: AccountService,
  idempotent: Idempotent,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const base = '/api/v1/identity/accounts';
  const detail = { 200: successSchema(schemas.accountDetailSchema) };
  const mutation = { 200: successSchema(schemas.accountMutationSchema) };
  const params = schemas.accountParamsSchema;

  routes.get(
    '/api/v1/identity/roles',
    { schema: { response: { 200: successSchema(schemas.roleListSchema) } } },
    async (request) =>
      success(
        request.id,
        accounts
          .roles(actorFrom(request))
          .map((role) => ({ ...role, permissions: [...role.permissions] })),
      ),
  );

  routes.get(
    base,
    {
      schema: {
        querystring: schemas.accountListQuerySchema,
        response: { 200: paginatedSchema(schemas.accountSchema) },
      },
    },
    async (request) => {
      const { page, pageSize, sort, direction, q, status } = request.query;
      const result = await accounts.list(actorFrom(request), {
        page,
        pageSize,
        sort,
        direction,
        ...(q ? { search: q } : {}),
        ...(status ? { status } : {}),
      });
      return paginated(request.id, result.items, {
        page,
        pageSize,
        totalItems: result.totalItems,
      });
    },
  );

  routes.post(
    base,
    {
      schema: {
        body: schemas.inviteBodySchema,
        response: { 201: successSchema(schemas.accountMutationSchema) },
      },
    },
    async (request, reply) => {
      const actor = actorFrom(request);
      accounts.authorizeInvite(actor, request.body);
      const result = await idempotent(request, reply, 201, async () =>
        success(request.id, await accounts.invite(actor, request.body), 'Invitation sent'),
      );
      // Older cached envelopes lack new fields and can carry obsolete viewer privileges.
      if (reply.hasHeader('idempotent-replayed')) {
        return {
          ...result,
          data: await accounts.replayInvite(actor, request.body, result.data.id),
        };
      }
      return result;
    },
  );

  routes.get(`${base}/:id`, { schema: { params, response: detail } }, async (request) =>
    success(request.id, await accounts.get(actorFrom(request), request.params.id)),
  );

  routes.patch(
    `${base}/:id`,
    { schema: { params, body: schemas.renameBodySchema, response: mutation } },
    async (request) =>
      success(
        request.id,
        await accounts.rename(actorFrom(request), request.params.id, request.body),
        'Account updated',
      ),
  );

  routes.put(
    `${base}/:id/grants`,
    { schema: { params, body: schemas.grantsBodySchema, response: mutation } },
    async (request) =>
      success(
        request.id,
        await accounts.setGrants(actorFrom(request), request.params.id, request.body),
        'Permissions saved',
      ),
  );

  routes.post(
    `${base}/:id/deactivate`,
    { schema: { params, body: schemas.versionBodySchema, response: mutation } },
    async (request) =>
      success(
        request.id,
        await accounts.deactivate(actorFrom(request), request.params.id, request.body),
        'Account deactivated',
      ),
  );

  routes.post(
    `${base}/:id/reactivate`,
    { schema: { params, body: schemas.versionBodySchema, response: mutation } },
    async (request) =>
      success(
        request.id,
        await accounts.reactivate(actorFrom(request), request.params.id, request.body),
        'Account reactivated',
      ),
  );

  routes.post(
    `${base}/:id/invitation`,
    { schema: { params, response: mutation } },
    async (request) =>
      success(
        request.id,
        await accounts.resendInvitation(actorFrom(request), request.params.id),
        'Invitation sent',
      ),
  );
}
