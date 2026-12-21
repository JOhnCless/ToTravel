import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  createAuthorizeHook,
  requiredAuthContext,
  type Authenticator,
} from '../auth/auth-routes.js';
import { AuthError } from '../auth/errors.js';
import { requireIdempotencyKey } from '../idempotency/request.js';
import type { PhotoService } from './photo-service.js';

export type PhotoRoutesService = Pick<PhotoService, 'createUploadUrls' | 'confirmUploads'>;

const paramsSchema = z.object({ checkinId: z.string().uuid() }).strict();
const uploadUrlSchema = z
  .object({
    files: z
      .array(
        z
          .object({
            fileName: z.string().min(1).max(255),
            mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
            sizeBytes: z.number().int().positive(),
          })
          .strict(),
      )
      .min(1)
      .max(9),
  })
  .strict();
const confirmSchema = z
  .object({
    uploads: z
      .array(
        z
          .object({
            photoId: z.string().uuid(),
            objectKey: z.string().min(1).max(500),
            sizeBytes: z.number().int().positive(),
            width: z.number().int().positive().optional(),
            height: z.number().int().positive().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(9),
  })
  .strict();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
  return result.data;
}

function key(value: string | string[] | undefined): string {
  if (typeof value !== 'string') {
    throw new AuthError('INVALID_REQUEST', '照片上传操作必须提供 Idempotency-Key', 400);
  }
  return requireIdempotencyKey(value);
}

export function registerPhotoRoutes(
  app: FastifyInstance,
  auth: Authenticator,
  photos: PhotoRoutesService,
): void {
  const authorize = createAuthorizeHook(auth);
  app.post(
    '/checkins/:checkinId/photos/upload-url',
    { preHandler: authorize },
    async (request, reply) => {
      const { checkinId } = parse(paramsSchema, request.params);
      const { files } = parse(uploadUrlSchema, request.body);
      const user = requiredAuthContext(request).user;
      const result = await photos.createUploadUrls(
        user.id,
        checkinId,
        files,
        key(request.headers['idempotency-key']),
      );
      return reply.code(result.statusCode).send(result.body);
    },
  );
  app.post(
    '/checkins/:checkinId/photos/confirm',
    { preHandler: authorize },
    async (request, reply) => {
      const { checkinId } = parse(paramsSchema, request.params);
      const { uploads } = parse(confirmSchema, request.body);
      const user = requiredAuthContext(request).user;
      const result = await photos.confirmUploads(
        user.id,
        checkinId,
        uploads,
        key(request.headers['idempotency-key']),
        request.id,
      );
      return reply.code(result.statusCode).send(result.body);
    },
  );
}
