import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  createAuthorizeHook,
  requiredAuthContext,
  type Authenticator,
} from '../auth/auth-routes.js';
import { AuthError } from '../auth/errors.js';
import { validateTimelineRange } from '../timeline/timeline-service.js';
import type { StatsService } from './stats-service.js';

export type StatsRoutesService = Pick<StatsService, 'getTripStats'>;

const paramsSchema = z.object({ tripId: z.string().uuid() }).strict();
const querySchema = z
  .object({
    from: z.string().min(1).max(10).optional(),
    to: z.string().min(1).max(10).optional(),
  })
  .strict();

export function registerStatsRoutes(
  app: FastifyInstance,
  auth: Authenticator,
  stats: StatsRoutesService,
): void {
  const authorize = createAuthorizeHook(auth);
  app.get('/trips/:tripId/stats', { preHandler: authorize }, async (request, reply) => {
    const params = paramsSchema.safeParse(request.params);
    const query = querySchema.safeParse(request.query);
    if (!params.success || !query.success) {
      throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    }
    validateTimelineRange({ from: query.data.from, to: query.data.to });
    const user = requiredAuthContext(request).user;
    return reply.send(
      await stats.getTripStats(user.id, params.data.tripId, {
        from: query.data.from,
        to: query.data.to,
      }),
    );
  });
}
