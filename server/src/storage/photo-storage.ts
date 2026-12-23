import { randomUUID } from 'node:crypto';

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import type { AppConfig } from '../config.js';
import { DomainError } from '../errors.js';

export type PhotoMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface PhotoUploadRequest {
  tripId: string;
  checkinId: string;
  photoId: string;
  mimeType: PhotoMimeType;
  sizeBytes: number;
}

export interface PhotoUploadTarget {
  photoId: string;
  objectKey: string;
  uploadUrl: string;
  expiresAt: string;
}

export interface StoredObjectMetadata {
  sizeBytes: number;
  mimeType: string | null;
}

export interface PhotoStorage {
  readonly bucket: string;
  readonly maxPhotoBytes: number;
  createUploadUrl(input: PhotoUploadRequest): Promise<PhotoUploadTarget>;
  head(objectKey: string): Promise<StoredObjectMetadata | null>;
  createDownloadUrl(objectKey: string): Promise<string>;
  remove(objectKey: string): Promise<void>;
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('$metadata' in error)) return undefined;
  const metadata = error.$metadata;
  if (typeof metadata !== 'object' || metadata === null || !('httpStatusCode' in metadata)) {
    return undefined;
  }
  return typeof metadata.httpStatusCode === 'number' ? metadata.httpStatusCode : undefined;
}

function extension(mimeType: PhotoMimeType): string {
  return mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/png' ? 'png' : 'webp';
}

export class S3PhotoStorage implements PhotoStorage {
  readonly bucket: string;
  readonly maxPhotoBytes: number;
  private readonly client: S3Client;
  private readonly ttlSeconds: number;

  constructor(config: {
    endpoint: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    region: string;
    ttlSeconds: number;
    maxPhotoBytes: number;
    forcePathStyle?: boolean;
  }) {
    this.bucket = config.bucket;
    this.maxPhotoBytes = config.maxPhotoBytes;
    this.ttlSeconds = config.ttlSeconds;
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      forcePathStyle: config.forcePathStyle ?? true,
    });
  }

  async createUploadUrl(input: PhotoUploadRequest): Promise<PhotoUploadTarget> {
    if (input.sizeBytes < 1 || input.sizeBytes > this.maxPhotoBytes) {
      throw new DomainError('INVALID_REQUEST', '单张照片大小超出允许范围', 400);
    }
    const objectKey = `trips/${input.tripId}/checkins/${input.checkinId}/photos/${input.photoId}.${extension(input.mimeType)}`;
    try {
      const uploadUrl = await getSignedUrl(
        this.client,
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
          ContentType: input.mimeType,
          ContentLength: input.sizeBytes,
        }),
        { expiresIn: this.ttlSeconds },
      );
      return {
        photoId: input.photoId,
        objectKey,
        uploadUrl,
        expiresAt: new Date(Date.now() + this.ttlSeconds * 1000).toISOString(),
      };
    } catch {
      throw new DomainError('DEPENDENCY_UNAVAILABLE', '对象存储暂时不可用', 503);
    }
  }

  async head(objectKey: string): Promise<StoredObjectMetadata | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: objectKey }),
      );
      return {
        sizeBytes: result.ContentLength ?? -1,
        mimeType: result.ContentType ?? null,
      };
    } catch (error) {
      if (errorStatus(error) === 404) return null;
      throw new DomainError('DEPENDENCY_UNAVAILABLE', '对象存储校验暂时不可用', 503);
    }
  }

  async createDownloadUrl(objectKey: string): Promise<string> {
    try {
      return await getSignedUrl(
        this.client,
        new GetObjectCommand({ Bucket: this.bucket, Key: objectKey }),
        { expiresIn: this.ttlSeconds },
      );
    } catch {
      throw new DomainError('DEPENDENCY_UNAVAILABLE', '照片读取地址签发失败', 503);
    }
  }

  async remove(objectKey: string): Promise<void> {
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: objectKey }));
    } catch (error) {
      if (errorStatus(error) === 404) return;
      throw new DomainError('DEPENDENCY_UNAVAILABLE', '对象存储删除暂时不可用', 503);
    }
  }

  destroy(): void {
    this.client.destroy();
  }
}

export function createPhotoStorage(config: AppConfig): S3PhotoStorage {
  if (
    !config.OBJECT_STORAGE_ENDPOINT ||
    !config.OBJECT_STORAGE_BUCKET ||
    !config.OBJECT_STORAGE_ACCESS_KEY_ID ||
    !config.OBJECT_STORAGE_ACCESS_KEY_SECRET
  ) {
    throw new Error('对象存储配置不完整，请检查 OBJECT_STORAGE_* 环境变量');
  }
  return new S3PhotoStorage({
    endpoint: config.OBJECT_STORAGE_ENDPOINT,
    bucket: config.OBJECT_STORAGE_BUCKET,
    accessKeyId: config.OBJECT_STORAGE_ACCESS_KEY_ID,
    secretAccessKey: config.OBJECT_STORAGE_ACCESS_KEY_SECRET,
    region: config.OBJECT_STORAGE_REGION,
    ttlSeconds: config.OBJECT_STORAGE_PRESIGN_TTL_SECONDS,
    maxPhotoBytes: config.OBJECT_STORAGE_MAX_PHOTO_BYTES,
  });
}

export function newPhotoId(): string {
  return randomUUID();
}
