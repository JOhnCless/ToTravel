import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DomainError } from '../errors.js';
import { S3PhotoStorage } from './photo-storage.js';

describe('S3 照片预签名适配器', () => {
  const storage = new S3PhotoStorage({
    endpoint: 'http://127.0.0.1:8333',
    bucket: 'private-photos',
    accessKeyId: 'test-access',
    secretAccessKey: 'test-secret-not-for-response',
    region: 'us-east-1',
    ttlSeconds: 300,
    maxPhotoBytes: 2 * 1024 * 1024,
  });

  it('生成旅行、打卡和照片 UUID 限定的对象键及短时 PUT 地址', async () => {
    const input = {
      tripId: '5b7a3dc9-0a72-4d07-b265-f03f70352970',
      checkinId: '15b3a6a0-1eb3-4c4b-b4b9-e30926b7b470',
      photoId: '94b4ec20-cbbf-4f7a-94ee-dc4c1a5f4c25',
      mimeType: 'image/jpeg' as const,
      sizeBytes: 1024,
    };
    const target = await storage.createUploadUrl(input);
    assert.equal(target.photoId, input.photoId);
    assert.equal(
      target.objectKey,
      `trips/${input.tripId}/checkins/${input.checkinId}/photos/${input.photoId}.jpg`,
    );
    const url = new URL(target.uploadUrl);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.searchParams.get('X-Amz-Expires'), '300');
    assert.ok(!target.uploadUrl.includes('test-secret-not-for-response'));
    assert.ok(Date.parse(target.expiresAt) > Date.now());
    storage.destroy();
  });

  it('在签发前拒绝零字节和超过上限的文件', async () => {
    const input = {
      tripId: '5b7a3dc9-0a72-4d07-b265-f03f70352970',
      checkinId: '15b3a6a0-1eb3-4c4b-b4b9-e30926b7b470',
      photoId: '94b4ec20-cbbf-4f7a-94ee-dc4c1a5f4c25',
      mimeType: 'image/webp' as const,
    };
    await assert.rejects(storage.createUploadUrl({ ...input, sizeBytes: 0 }), DomainError);
    await assert.rejects(
      storage.createUploadUrl({ ...input, sizeBytes: 2 * 1024 * 1024 + 1 }),
      DomainError,
    );
  });
});
