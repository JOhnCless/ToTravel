import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  createAuthorizeHook,
  requiredAuthContext,
  type Authenticator,
} from '../auth/auth-routes.js';
import { AuthError } from '../auth/errors.js';
import { requireIdempotencyKey } from '../idempotency/request.js';
import type { CheckinService } from './checkin-service.js';

export type CheckinRoutesService = Pick<
  CheckinService,
  'createDraft' | 'getCheckin' | 'listCheckins' | 'updateCheckin' | 'deleteCheckin' | 'deletePhoto'
>;

const createSchema = z
  .object({
    tripDayId: z.string().uuid().nullable().optional(),
    activityId: z.string().uuid().nullable().optional(),
    type: z.enum(['food', 'attraction']),
    title: z.string().min(1).max(120),
    note: z.string().max(2000).nullable().optional(),
    rating: z.number().int().min(1).max(5).nullable().optional(),
    placeId: z.string().uuid(),
    occurredOn: z.string().length(10),
    occurredTimeLocal: z.string().length(5),
    occurredTimezone: z.string().min(1).max(100),
    companionMembershipIds: z.array(z.string().uuid()).max(6).optional(),
  })
  .strict();
const updateSchema = z
  .object({
    tripDayId: z.string().uuid().nullable().optional(),
    activityId: z.string().uuid().nullable().optional(),
    type: z.enum(['food', 'attraction']).optional(),
    title: z.string().min(1).max(120).optional(),
    note: z.string().max(2000).nullable().optional(),
    rating: z.number().int().min(1).max(5).nullable().optional(),
    placeId: z.string().uuid().optional(),
    occurredOn: z.string().length(10).optional(),
    occurredTimeLocal: z.string().length(5).optional(),
    occurredTimezone: z.string().min(1).max(100).optional(),
    companionMembershipIds: z.array(z.string().uuid()).max(6).optional(),
    version: z.number().int().positive(),
  })
  .strict()
  .refine((input) => Object.keys(input).length > 1);
const versionSchema = z.object({ version: z.number().int().positive() }).strict();
const photoVersionSchema = z.object({ checkinVersion: z.number().int().positive() }).strict();
const photoParams = z.object({ photoId: z.string().uuid() }).strict();
const tripParams = z.object({ tripId: z.string().uuid() }).strict();
const checkinParams = z.object({ checkinId: z.string().uuid() }).strict();
const listSchema = z
  .object({
    cursor: z.string().min(1).max(2048).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
  return result.data;
}

function idempotencyKey(value: string | string[] | undefined): string {
  if (typeof value !== 'string') {
    throw new AuthError('INVALID_REQUEST', '创建打卡必须提供 Idempotency-Key', 400);
  }
  return requireIdempotencyKey(value);
}

export function registerCheckinRoutes(
  app: FastifyInstance,
  auth: Authenticator,
  checkins: CheckinRoutesService,
): void {
  const authorize = createAuthorizeHook(auth);
  app.post('/trips/:tripId/checkins', { preHandler: authorize }, async (request, reply) => {
    const { tripId } = parse(tripParams, request.params);
    const input = parse(createSchema, request.body);
    const key = idempotencyKey(request.headers['idempotency-key']);
    const user = requiredAuthContext(request).user;
    const result = await checkins.createDraft(user.id, tripId, input, key, request.id);
    return reply.code(result.statusCode).send(result.body);
  });
  app.get('/trips/:tripId/checkins', { preHandler: authorize }, async (request, reply) => {
    const { tripId } = parse(tripParams, request.params);
    const input = parse(listSchema, request.query);
    const user = requiredAuthContext(request).user;
    return reply.send(
      await checkins.listCheckins(user.id, tripId, {
        cursor: input.cursor,
        limit: input.limit ?? 20,
      }),
    );
  });
  app.patch('/checkins/:checkinId', { preHandler: authorize }, async (request, reply) => {
    const { checkinId } = parse(checkinParams, request.params);
    const input = parse(updateSchema, request.body);
    const user = requiredAuthContext(request).user;
    return reply.send(await checkins.updateCheckin(user.id, checkinId, input, request.id));
  });
  app.delete('/checkins/:checkinId', { preHandler: authorize }, async (request, reply) => {
    const { checkinId } = parse(checkinParams, request.params);
    const { version } = parse(versionSchema, request.body);
    const user = requiredAuthContext(request).user;
    await checkins.deleteCheckin(user.id, checkinId, version, request.id);
    return reply.code(204).send();
  });
  app.delete('/checkin-photos/:photoId', { preHandler: authorize }, async (request, reply) => {
    const { photoId } = parse(photoParams, request.params);
    const { checkinVersion } = parse(photoVersionSchema, request.body);
    const user = requiredAuthContext(request).user;
    return reply.send(await checkins.deletePhoto(user.id, photoId, checkinVersion, request.id));
  });
  app.get('/checkins/:checkinId', { preHandler: authorize }, async (request, reply) => {
    const { checkinId } = parse(checkinParams, request.params);
    const user = requiredAuthContext(request).user;
    return reply.send(await checkins.getCheckin(user.id, checkinId));
  });
}
