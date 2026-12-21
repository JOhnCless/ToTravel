import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  createAuthorizeHook,
  requiredAuthContext,
  type Authenticator,
} from '../auth/auth-routes.js';
import { AuthError } from '../auth/errors.js';
import type { PlaceService } from './place-service.js';

export type PlaceRoutesService = Pick<PlaceService, 'search' | 'create'>;

const searchSchema = z
  .object({
    tripId: z.string().uuid(),
    q: z.string().trim().min(1).max(100),
    city: z.string().trim().min(1).max(100).optional(),
    cursor: z.string().min(1).max(2048).optional(),
    limit: z.coerce.number().int().min(1).max(20).default(10),
  })
  .strict();
const createSchema = z
  .object({
    tripId: z.string().uuid(),
    source: z.enum(['tencent', 'manual']),
    sourcePlaceId: z.string().trim().min(1).max(200).optional(),
    name: z.string().min(1).max(200),
    address: z.string().max(500).optional(),
    city: z.string().max(100).optional(),
    province: z.string().max(100).optional(),
    coordinateSystem: z.enum(['WGS84', 'GCJ-02']),
    latitude: z.number().finite(),
    longitude: z.number().finite(),
  })
  .strict();

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
  return result.data;
}

export function registerPlaceRoutes(
  app: FastifyInstance,
  auth: Authenticator,
  places: PlaceRoutesService,
): void {
  const authorize = createAuthorizeHook(auth);
  app.get('/places/search', { preHandler: authorize }, async (request, reply) => {
    const { tripId, q, city, cursor, limit } = parse(searchSchema, request.query);
    const user = requiredAuthContext(request).user;
    return reply.send(
      await places.search(user.id, { tripId, q, city, cursor, limit: limit ?? 10 }),
    );
  });
  app.post('/places', { preHandler: authorize }, async (request, reply) => {
    const input = parse(createSchema, request.body);
    const user = requiredAuthContext(request).user;
    return reply.code(201).send(await places.create(user.id, input));
  });
}
