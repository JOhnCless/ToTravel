import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  createAuthorizeHook,
  requiredAuthContext,
  type Authenticator,
} from '../auth/auth-routes.js';
import { AuthError } from '../auth/errors.js';
import type { AccountCancellationService } from './account-cancellation-service.js';

export type AccountRoutesService = Pick<
  AccountCancellationService,
  'getCancellationPreflight' | 'cancelAccount'
>;

const cancellationSchema = z.object({ confirmation: z.literal('注销账号') }).strict();

export function registerAccountRoutes(
  app: FastifyInstance,
  auth: Authenticator,
  accounts: AccountRoutesService,
): void {
  const authorize = createAuthorizeHook(auth);

  app.get('/me/cancel/preflight', { preHandler: authorize }, async (request, reply) => {
    const query = z.object({}).strict().safeParse(request.query);
    if (!query.success) throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
    const user = requiredAuthContext(request).user;
    return reply.send(await accounts.getCancellationPreflight(user.id));
  });

  app.post('/me/cancel', { preHandler: authorize }, async (request, reply) => {
    const input = cancellationSchema.safeParse(request.body);
    if (!input.success) throw new AuthError('INVALID_REQUEST', '请输入“注销账号”完成确认', 400);
    const user = requiredAuthContext(request).user;
    await accounts.cancelAccount(user.id, request.id);
    return reply.code(204).send();
  });
}
