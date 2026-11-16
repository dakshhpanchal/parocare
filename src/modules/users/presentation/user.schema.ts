import { z } from 'zod';

import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../../../config/constants.js';
import { USER_SORT_FIELDS } from '../domain/user-repository.js';

const metaSchema = z.object({
  timestamp: z.iso.datetime(),
  requestId: z.string().min(1),
});

export const userReadSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  name: z.string(),
  isActive: z.boolean(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const deletedUserSchema = z.object({
  id: z.uuid(),
  deleted: z.literal(true),
});

export const createUserBodySchema = z.strictObject({
  email: z.email().max(320),
  name: z.string().trim().min(1).max(200),
  password: z.string().min(12).max(72),
});

export const updateUserBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  version: z.number().int().positive(),
});

export const userIdParamsSchema = z.strictObject({
  id: z.uuid(),
});

export const listUsersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  sort: z.enum(USER_SORT_FIELDS).default('created_at'),
  direction: z.enum(['asc', 'desc']).default('desc'),
  q: z.string().trim().min(1).max(100).optional(),
});

export function successSchema<T extends z.ZodType>(data: T) {
  return z.object({
    success: z.literal(true),
    data,
    message: z.string(),
    meta: metaSchema,
  });
}

export function paginatedSchema<T extends z.ZodType>(item: T) {
  return z.object({
    success: z.literal(true),
    data: z.array(item),
    pagination: z.object({
      page: z.number().int(),
      pageSize: z.number().int(),
      totalItems: z.number().int(),
    }),
    meta: metaSchema,
  });
}

export type CreateUserBody = z.infer<typeof createUserBodySchema>;
export type UpdateUserBody = z.infer<typeof updateUserBodySchema>;
export type UserIdParams = z.infer<typeof userIdParamsSchema>;
export type ListUsersQueryInput = z.infer<typeof listUsersQuerySchema>;
