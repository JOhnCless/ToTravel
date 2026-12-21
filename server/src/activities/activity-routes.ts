import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  createAuthorizeHook,
  requiredAuthContext,
  type Authenticator,
} from '../auth/auth-routes.js';
import { AuthError } from '../auth/errors.js';
import type { ActivityService } from './activity-service.js';

export type ActivityRoutesService = Pick<
  ActivityService,
  'create' | 'update' | 'remove' | 'reorder'
>;

const optionalNullableTime = z.string().max(8).nullable().optional();
const createSchema = z
  .object({
    tripDayId: z.string().uuid(),
    title: z.string().min(1).max(120),
    note: z.string().max(2000).nullable().optional(),
    placeId: z.string().uuid().nullable().optional(),
    startTime: optionalNullableTime,
    endTime: optionalNullableTime,
  })
  .strict();
const updateSchema = z
  .object({
    title: z.string().min(1).max(120).optional(),
    note: z.string().max(2000).nullable().optional(),
    placeId: z.string().uuid().nullable().optional(),
    startTime: optionalNullableTime,
    endTime: optionalNullableTime,
    version: z.number().int().positive(),
  })
  .strict()
  .refine((input) => Object.keys(input).length > 1);
const versionSchema = z.object({ version: z.number().int().positive() }).strict();
const reorderSchema = z
  .object({
    tripDayId: z.string().uuid(),
    activityIds: z.array(z.string().uuid()).max(500),
  })
  .strict();
const tripParams = z.object({ tripId: z.string().uuid() }).strict();
const activityParams = z.object({ activityId: z.string().uuid() }).strict();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
  return result.data;
}

export function registerActivityRoutes(
  app: FastifyInstance,
  auth: Authenticator,
  activities: ActivityRoutesService,
): void {
  const authorize = createAuthorizeHook(auth);
  app.post('/trips/:tripId/activities', { preHandler: authorize }, async (request, reply) => {
    const { tripId } = parse(tripParams, request.params);
    const input = parse(createSchema, request.body);
    const user = requiredAuthContext(request).user;
    return reply.code(201).send(await activities.create(user.id, tripId, input, request.id));
  });
  app.patch('/activities/:activityId', { preHandler: authorize }, async (request, reply) => {
    const { activityId } = parse(activityParams, request.params);
    const input = parse(updateSchema, request.body);
    const user = requiredAuthContext(request).user;
    return reply.send(await activities.update(user.id, activityId, input, request.id));
  });
  app.delete('/activities/:activityId', { preHandler: authorize }, async (request, reply) => {
    const { activityId } = parse(activityParams, request.params);
    const { version } = parse(versionSchema, request.body);
    const user = requiredAuthContext(request).user;
    await activities.remove(user.id, activityId, version, request.id);
    return reply.code(204).send();
  });
  app.post(
    '/trips/:tripId/activities/reorder',
    { preHandler: authorize },
    async (request, reply) => {
      const { tripId } = parse(tripParams, request.params);
      const { tripDayId, activityIds } = parse(reorderSchema, request.body);
      const user = requiredAuthContext(request).user;
      return reply.send({
        data: await activities.reorder(user.id, tripId, tripDayId, activityIds, request.id),
      });
    },
  );
}
