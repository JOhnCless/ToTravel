import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  createAuthorizeHook,
  requiredAuthContext,
  type Authenticator,
} from '../auth/auth-routes.js';
import { AuthError } from '../auth/errors.js';
import type { TripService } from './trip-service.js';

export type TripRoutesService = Pick<
  TripService,
  | 'createTrip'
  | 'listTrips'
  | 'getTrip'
  | 'getTripDays'
  | 'updateTrip'
  | 'setArchived'
  | 'deleteTrip'
  | 'restoreTrip'
>;

const createTripSchema = z
  .object({
    name: z.string().min(1).max(120),
    destinationName: z.string().min(1).max(120),
    startDate: z.string().min(1).max(10),
    endDate: z.string().min(1).max(10),
  })
  .strict();

const listTripsSchema = z.object({
  section: z.enum(['active', 'completed', 'archived', 'trash']).default('active'),
  cursor: z.string().min(1).max(2048).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const tripParamsSchema = z.object({
  tripId: z.string().uuid(),
});

const updateTripSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    destinationName: z.string().min(1).max(120).optional(),
    startDate: z.string().min(1).max(10).optional(),
    endDate: z.string().min(1).max(10).optional(),
    version: z.number().int().positive(),
  })
  .strict()
  .refine((input) => Object.keys(input).length > 1);

const archiveTripSchema = z
  .object({
    archived: z.boolean(),
    version: z.number().int().positive(),
  })
  .strict();

const deleteTripSchema = z
  .object({
    version: z.number().int().positive(),
  })
  .strict();

export function registerTripRoutes(
  app: FastifyInstance,
  auth: Authenticator,
  trips: TripRoutesService,
): void {
  const authorize = createAuthorizeHook(auth);

  app.post('/trips', { preHandler: authorize }, async (request, reply) => {
    const parsed = createTripSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    }
    const user = requiredAuthContext(request).user;
    return reply.code(201).send(await trips.createTrip(user.id, parsed.data, request.id));
  });

  app.get('/trips', { preHandler: authorize }, async (request, reply) => {
    const parsed = listTripsSchema.safeParse(request.query);
    if (!parsed.success) {
      throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    }
    const user = requiredAuthContext(request).user;
    return reply.send(await trips.listTrips(user.id, parsed.data));
  });

  app.get('/trips/:tripId/days', { preHandler: authorize }, async (request, reply) => {
    const parsed = tripParamsSchema.safeParse(request.params);
    if (!parsed.success) {
      throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    }
    const user = requiredAuthContext(request).user;
    return reply.send(await trips.getTripDays(user.id, parsed.data.tripId));
  });

  app.get('/trips/:tripId', { preHandler: authorize }, async (request, reply) => {
    const parsed = tripParamsSchema.safeParse(request.params);
    if (!parsed.success) {
      throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    }
    const user = requiredAuthContext(request).user;
    return reply.send(await trips.getTrip(user.id, parsed.data.tripId));
  });

  app.patch('/trips/:tripId', { preHandler: authorize }, async (request, reply) => {
    const params = tripParamsSchema.safeParse(request.params);
    const body = updateTripSchema.safeParse(request.body);
    if (!params.success || !body.success) {
      throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    }
    const user = requiredAuthContext(request).user;
    return reply.send(await trips.updateTrip(user.id, params.data.tripId, body.data, request.id));
  });

  app.post('/trips/:tripId/archive', { preHandler: authorize }, async (request, reply) => {
    const params = tripParamsSchema.safeParse(request.params);
    const body = archiveTripSchema.safeParse(request.body);
    if (!params.success || !body.success) {
      throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    }
    const user = requiredAuthContext(request).user;
    return reply.send(
      await trips.setArchived(
        user.id,
        params.data.tripId,
        body.data.archived,
        body.data.version,
        request.id,
      ),
    );
  });

  app.delete('/trips/:tripId', { preHandler: authorize }, async (request, reply) => {
    const params = tripParamsSchema.safeParse(request.params);
    const body = deleteTripSchema.safeParse(request.body);
    if (!params.success || !body.success) {
      throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    }
    const user = requiredAuthContext(request).user;
    await trips.deleteTrip(user.id, params.data.tripId, body.data.version, request.id);
    return reply.code(204).send();
  });

  app.post('/trips/:tripId/restore', { preHandler: authorize }, async (request, reply) => {
    const params = tripParamsSchema.safeParse(request.params);
    if (!params.success) {
      throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    }
    const user = requiredAuthContext(request).user;
    return reply.send(await trips.restoreTrip(user.id, params.data.tripId, request.id));
  });
}
