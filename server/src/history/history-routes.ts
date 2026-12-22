import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  createAuthorizeHook,
  requiredAuthContext,
  type Authenticator,
} from '../auth/auth-routes.js';
import { AuthError } from '../auth/errors.js';
import type { HistoryService } from './history-service.js';

export type HistoryRoutesService = Pick<HistoryService, 'listHistory'>;

const tripParamsSchema = z.object({ tripId: z.string().uuid() }).strict();
const listHistorySchema = z
  .object({
    cursor: z.string().min(1).max(2048).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    objectType: z.enum(['activity', 'checkin']).optional(),
    objectId: z.string().uuid().optional(),
  })
  .strict()
  .refine((input) => Boolean(input.objectType) === Boolean(input.objectId));

export function registerHistoryRoutes(
  app: FastifyInstance,
  auth: Authenticator,
  history: HistoryRoutesService,
): void {
  const authorize = createAuthorizeHook(auth);

  app.get('/trips/:tripId/history', { preHandler: authorize }, async (request, reply) => {
    const params = tripParamsSchema.safeParse(request.params);
    const query = listHistorySchema.safeParse(request.query);
    if (!params.success || !query.success) {
      throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    }
    const user = requiredAuthContext(request).user;
    return reply.send(
      await history.listHistory(user.id, params.data.tripId, {
        cursor: query.data.cursor,
        limit: query.data.limit ?? 20,
        objectType: query.data.objectType,
        objectId: query.data.objectId,
      }),
    );
  });
}
