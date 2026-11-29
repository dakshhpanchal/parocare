import type { FastifyRequest } from 'fastify';

import { AuthenticationError } from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import {
  paginated,
  success,
  type PaginatedResponse,
  type SuccessResponse,
} from '../../../shared/http/response.js';
import type { UserView } from '../application/user-view.js';
import type { UserService } from '../application/user-service.js';
import type {
  CreateUserBody,
  ListUsersQueryInput,
  UpdateUserBody,
  UserIdParams,
} from './user.schema.js';

type DeletedUser = { id: string; deleted: true };

function actorFrom(request: FastifyRequest): ActorContext {
  if (!request.actor) {
    throw new AuthenticationError('Invalid or missing credentials');
  }
  return {
    actorId: request.actor.actorId,
    tenantId: request.actor.tenantId,
    permissions: request.actor.permissions,
    requestId: request.id,
  };
}

export class UserController {
  constructor(private readonly users: UserService) {}

  create = async (
    request: FastifyRequest<{ Body: CreateUserBody }>,
  ): Promise<SuccessResponse<UserView>> => {
    const user = await this.users.create(actorFrom(request), request.body);
    return success(request.id, user, 'User created');
  };

  getById = async (
    request: FastifyRequest<{ Params: UserIdParams }>,
  ): Promise<SuccessResponse<UserView>> => {
    const user = await this.users.getById(actorFrom(request), request.params.id);
    return success(request.id, user, '');
  };

  list = async (
    request: FastifyRequest<{ Querystring: ListUsersQueryInput }>,
  ): Promise<PaginatedResponse<UserView>> => {
    const query = request.query;
    const result = await this.users.list(actorFrom(request), {
      page: query.page,
      pageSize: query.pageSize,
      sort: query.sort,
      direction: query.direction,
      ...(query.q ? { search: query.q } : {}),
    });
    return paginated(request.id, result.items, {
      page: query.page,
      pageSize: query.pageSize,
      totalItems: result.totalItems,
    });
  };

  update = async (
    request: FastifyRequest<{ Params: UserIdParams; Body: UpdateUserBody }>,
  ): Promise<SuccessResponse<UserView>> => {
    const user = await this.users.update(actorFrom(request), request.params.id, request.body);
    return success(request.id, user, 'User updated');
  };

  softDelete = async (
    request: FastifyRequest<{ Params: UserIdParams }>,
  ): Promise<SuccessResponse<DeletedUser>> => {
    const result = await this.users.softDelete(actorFrom(request), request.params.id);
    return success(request.id, result, 'User deleted');
  };
}
