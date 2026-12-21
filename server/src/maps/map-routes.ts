import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  createAuthorizeHook,
  requiredAuthContext,
  type Authenticator,
} from '../auth/auth-routes.js';
import { AuthError } from '../auth/errors.js';
import type { MapService } from './map-service.js';

const paramsSchema = z.object({ tripId: z.string().uuid() }).strict();

export function registerMapRoutes(
  app: FastifyInstance,
  auth: Authenticator,
  maps: Pick<MapService, 'getTripMap'>,
): void {
  const authorize = createAuthorizeHook(auth);
  app.get('/trips/:tripId/map', { preHandler: authorize }, async (request, reply) => {
    const parsed = paramsSchema.safeParse(request.params);
    if (!parsed.success) throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    const user = requiredAuthContext(request).user;
    return reply.send(await maps.getTripMap(user.id, parsed.data.tripId));
  });
}
