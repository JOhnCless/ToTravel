import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  createAuthorizeHook,
  requiredAuthContext,
  type Authenticator,
} from '../auth/auth-routes.js';
import { AuthError } from '../auth/errors.js';
import type { TimelineService } from './timeline-service.js';
import { validateTimelineRange } from './timeline-service.js';

export type TimelineRoutesService = Pick<TimelineService, 'listTimeline'>;

const tripParamsSchema = z.object({ tripId: z.string().uuid() }).strict();
const listTimelineSchema = z
  .object({
    from: z.string().min(1).max(10).optional(),
    to: z.string().min(1).max(10).optional(),
    cursor: z.string().min(1).max(2048).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export function registerTimelineRoutes(
  app: FastifyInstance,
  auth: Authenticator,
  timeline: TimelineRoutesService,
): void {
  const authorize = createAuthorizeHook(auth);

  app.get('/trips/:tripId/timeline', { preHandler: authorize }, async (request, reply) => {
    const params = tripParamsSchema.safeParse(request.params);
    const query = listTimelineSchema.safeParse(request.query);
    if (!params.success || !query.success) {
      throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    }
    validateTimelineRange({ from: query.data.from, to: query.data.to });
    const user = requiredAuthContext(request).user;
    return reply.send(
      await timeline.listTimeline(user.id, params.data.tripId, {
        from: query.data.from,
        to: query.data.to,
        cursor: query.data.cursor,
        limit: query.data.limit ?? 20,
      }),
    );
  });
}
