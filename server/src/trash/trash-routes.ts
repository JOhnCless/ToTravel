import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  createAuthorizeHook,
  requiredAuthContext,
  type Authenticator,
} from '../auth/auth-routes.js';
import { AuthError } from '../auth/errors.js';
import type { TrashService } from './trash-service.js';

export type TrashRoutesService = Pick<TrashService, 'listTrash' | 'restore'>;

const listTrashSchema = z.object({
  objectType: z.enum(['activity', 'checkin']).optional(),
  cursor: z.string().min(1).max(2048).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const tripParamsSchema = z.object({ tripId: z.string().uuid() });
const restoreParamsSchema = z.object({
  objectType: z.enum(['activity', 'checkin']),
  objectId: z.string().uuid(),
});

export function registerTrashRoutes(
  app: FastifyInstance,
  auth: Authenticator,
  trash: TrashRoutesService,
): void {
  const authorize = createAuthorizeHook(auth);

  app.get('/trips/:tripId/trash', { preHandler: authorize }, async (request, reply) => {
    const params = tripParamsSchema.safeParse(request.params);
    const query = listTrashSchema.safeParse(request.query);
    if (!params.success || !query.success) {
      throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    }
    const user = requiredAuthContext(request).user;
    return reply.send(
      await trash.listTrash(user.id, params.data.tripId, {
        objectType: query.data.objectType ?? '',
        cursor: query.data.cursor,
        limit: query.data.limit,
      }),
    );
  });

  app.post(
    '/trash/:objectType/:objectId/restore',
    { preHandler: authorize },
    async (request, reply) => {
      const parsed = restoreParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
      }
      const user = requiredAuthContext(request).user;
      return reply.send(
        await trash.restore(user.id, parsed.data.objectType, parsed.data.objectId, request.id),
      );
    },
  );
}
