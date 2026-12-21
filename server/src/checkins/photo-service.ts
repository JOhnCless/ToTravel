import type { PoolClient } from 'pg';

import { DomainError } from '../errors.js';
import type {
  IdempotentExecution,
  IdempotentRequest,
  IdempotentResponse,
} from '../idempotency/postgres-idempotency-repository.js';
import { hashIdempotentRequest } from '../idempotency/request.js';
import { newPhotoId, type PhotoStorage, type PhotoUploadTarget } from '../storage/photo-storage.js';
import { withPhotoDownloadUrls } from './photo-urls.js';
import type { Checkin, CheckinRepository, ConfirmPhotoUpload } from './types.js';

interface IdempotencyExecutor {
  execute<T>(
    request: IdempotentRequest,
    operation: (client: PoolClient) => Promise<IdempotentResponse<T>>,
  ): Promise<IdempotentExecution<T>>;
}

export interface PhotoFileInput {
  fileName: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  sizeBytes: number;
}

export class PhotoService {
  constructor(
    private readonly checkins: CheckinRepository,
    private readonly idempotency: IdempotencyExecutor,
    private readonly storage: PhotoStorage,
  ) {}

  private async context(userId: string, checkinId: string) {
    const context = await this.checkins.findAccessContext(userId, checkinId);
    if (!context) throw new DomainError('NOT_FOUND', '打卡不存在或不可见', 404);
    return context;
  }

  async createUploadUrls(
    userId: string,
    checkinId: string,
    files: PhotoFileInput[],
    key: string,
  ): Promise<IdempotentExecution<{ data: PhotoUploadTarget[] }>> {
    const context = await this.context(userId, checkinId);
    if (files.length < 1 || files.length > 9) {
      throw new DomainError('INVALID_REQUEST', '每次必须选择 1 到 9 张照片', 400);
    }
    const normalized = files.map((file) => ({ ...file, fileName: file.fileName.trim() }));
    for (const file of normalized) {
      if (!file.fileName || file.fileName.length > 255) {
        throw new DomainError('INVALID_REQUEST', '照片文件名不能为空或超过 255 个字符', 400);
      }
      if (
        !['image/jpeg', 'image/png', 'image/webp'].includes(file.mimeType) ||
        !Number.isInteger(file.sizeBytes) ||
        file.sizeBytes < 1 ||
        file.sizeBytes > this.storage.maxPhotoBytes
      ) {
        throw new DomainError('INVALID_REQUEST', '照片类型或大小不符合要求', 400);
      }
    }
    return this.idempotency.execute(
      {
        userId,
        endpoint: 'POST /checkins/:checkinId/photos/upload-url',
        key,
        requestHash: hashIdempotentRequest({ checkinId, files: normalized }),
      },
      async (client) => {
        const targets: PhotoUploadTarget[] = [];
        for (const file of normalized) {
          targets.push(
            await this.storage.createUploadUrl({
              tripId: context.tripId,
              checkinId,
              photoId: newPhotoId(),
              mimeType: file.mimeType,
              sizeBytes: file.sizeBytes,
            }),
          );
        }
        await this.checkins.createPhotoUploads(
          client,
          userId,
          checkinId,
          this.storage.bucket,
          targets.map((target, index) => ({
            photoId: target.photoId,
            objectKey: target.objectKey,
            mimeType: normalized[index].mimeType,
            sizeBytes: normalized[index].sizeBytes,
          })),
        );
        return { statusCode: 200, body: { data: targets } };
      },
    );
  }

  async confirmUploads(
    userId: string,
    checkinId: string,
    uploads: ConfirmPhotoUpload[],
    key: string,
    requestId: string,
  ): Promise<IdempotentExecution<Checkin>> {
    await this.context(userId, checkinId);
    if (
      uploads.length < 1 ||
      uploads.length > 9 ||
      new Set(uploads.map((upload) => upload.photoId)).size !== uploads.length
    ) {
      throw new DomainError('INVALID_REQUEST', '确认照片必须为 1 到 9 张且不能重复', 400);
    }
    const result = await this.idempotency.execute<Checkin>(
      {
        userId,
        endpoint: 'POST /checkins/:checkinId/photos/confirm',
        key,
        requestHash: hashIdempotentRequest({ checkinId, uploads }),
      },
      async (client) => ({
        statusCode: 200,
        body: await this.checkins.confirmPhotoUploads(
          client,
          userId,
          checkinId,
          uploads,
          (objectKey) => this.storage.head(objectKey),
          requestId,
        ),
      }),
    );
    return { ...result, body: await withPhotoDownloadUrls(result.body, this.storage) };
  }
}
