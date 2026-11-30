import { z } from 'zod';

import { pageQueryShape } from '../../../shared/http/schemas.js';
import { USER_SORT_FIELDS } from '../domain/user-repository.js';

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
  ...pageQueryShape,
  sort: z.enum(USER_SORT_FIELDS).default('created_at'),
});

export type CreateUserBody = z.infer<typeof createUserBodySchema>;
export type UpdateUserBody = z.infer<typeof updateUserBodySchema>;
export type UserIdParams = z.infer<typeof userIdParamsSchema>;
export type ListUsersQueryInput = z.infer<typeof listUsersQuerySchema>;
