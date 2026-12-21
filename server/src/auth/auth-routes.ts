import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { AuthService } from './auth-service.js';
import { AuthError } from './errors.js';
import type { AuthContext } from './types.js';

export type AuthRoutesService = Pick<
  AuthService,
  'login' | 'refresh' | 'authenticate' | 'logout' | 'getProfile' | 'updateProfile'
>;
export type Authenticator = Pick<AuthRoutesService, 'authenticate'>;

declare module 'fastify' {
  interface FastifyRequest {
    authContext?: AuthContext;
  }
}

const profileFields = {
  nickname: z.string().trim().min(1).max(40).optional(),
  avatarUrl: z.string().trim().url().max(2048).optional(),
};

const loginSchema = z.object({
  code: z.string().trim().min(1).max(2048),
  ...profileFields,
});

const refreshSchema = z.object({
  refreshToken: z.string().trim().min(1).max(512),
});

const updateProfileSchema = z
  .object(profileFields)
  .strict()
  .refine((input) => Object.keys(input).length > 0, '至少提交一项资料修改');

function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
  }
  return result.data;
}

export function requiredAuthContext(request: FastifyRequest): AuthContext {
  if (!request.authContext) {
    throw new AuthError('UNAUTHORIZED', '请先登录', 401);
  }
  return request.authContext;
}

export function createAuthorizeHook(auth: Authenticator) {
  return async (request: FastifyRequest): Promise<void> => {
    const authorization = request.headers.authorization;
    const match = authorization?.match(/^Bearer\s+([^\s]+)$/i);
    if (!match) {
      throw new AuthError('UNAUTHORIZED', '请先登录', 401);
    }
    request.authContext = await auth.authenticate(match[1]);
  };
}

export function registerAuthRoutes(app: FastifyInstance, auth: AuthRoutesService): void {
  const authorize = createAuthorizeHook(auth);

  app.post('/auth/login', async (request, reply) => {
    const { code, ...profile } = parseInput(loginSchema, request.body);
    return reply.send(await auth.login(code, profile));
  });

  app.post('/auth/refresh', async (request, reply) => {
    const { refreshToken } = parseInput(refreshSchema, request.body);
    return reply.send(await auth.refresh(refreshToken));
  });

  app.post('/auth/logout', { preHandler: authorize }, async (request, reply) => {
    await auth.logout(requiredAuthContext(request));
    return reply.code(204).send();
  });

  app.get('/me', { preHandler: authorize }, async (request, reply) => {
    return reply.send(await auth.getProfile(requiredAuthContext(request)));
  });

  app.patch('/me', { preHandler: authorize }, async (request, reply) => {
    const input = parseInput(updateProfileSchema, request.body);
    return reply.send(await auth.updateProfile(requiredAuthContext(request), input));
  });
}
