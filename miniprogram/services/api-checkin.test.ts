import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ApiClient,
  ApiError,
  SESSION_STORAGE_KEY,
  type StorageAdapter,
  type WxRequestOptions,
} from './api';

function harness(request: (options: WxRequestOptions) => void) {
  const values = new Map<string, unknown>([
    [
      SESSION_STORAGE_KEY,
      {
        accessToken: 'secret-access',
        refreshToken: 'secret-refresh',
        expiresIn: 7200,
      },
    ],
  ]);
  const storage: StorageAdapter = {
    get: (key) => values.get(key),
    set: (key, value) => {
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
  };
  return new ApiClient({ baseUrl: 'http://api.test', request, storage });
}

describe('W04 打卡与照片 API', () => {
  it('创建和确认携带稳定幂等键，编辑删除携带版本', async () => {
    const calls: WxRequestOptions[] = [];
    const client = harness((options) => {
      calls.push(options);
      options.success({
        statusCode: 200,
        data: options.url.includes('/checkins?') ? { data: [], page: {} } : { id: 'checkin-1' },
      });
    });
    const input = {
      type: 'food' as const,
      title: '片儿川',
      placeId: 'place-1',
      occurredOn: '2027-01-01',
      occurredTimeLocal: '12:00',
      occurredTimezone: 'Asia/Shanghai',
    };
    await client.createCheckin('trip/1', input, 'stable-create');
    await client.createPhotoUploadUrls(
      'checkin-1',
      [{ fileName: 'a.jpg', mimeType: 'image/jpeg', sizeBytes: 10 }],
      'stable-sign',
    );
    await client.confirmPhotoUploads(
      'checkin-1',
      [{ photoId: 'photo-1', objectKey: 'safe-key', sizeBytes: 10 }],
      'stable-confirm',
    );
    await client.updateCheckin('checkin-1', { title: '新标题', version: 3 });
    await client.deleteCheckin('checkin-1', 4);
    await client.deleteCheckinPhoto('photo-1', 5);
    assert.equal(calls[0].url, 'http://api.test/trips/trip%2F1/checkins');
    assert.equal(calls[0].header['Idempotency-Key'], 'stable-create');
    assert.equal(calls[0].header.Authorization, 'Bearer secret-access');
    assert.equal(calls[1].header['Idempotency-Key'], 'stable-sign');
    assert.equal(calls[2].header['Idempotency-Key'], 'stable-confirm');
    assert.deepEqual(calls[3].data, { title: '新标题', version: 3 });
    assert.deepEqual(calls[4].data, { version: 4 });
    assert.deepEqual(calls[5].data, { checkinVersion: 5 });
  });

  it('S3 直传使用原字节 PUT，不携带 Bearer、刷新令牌或 JSON 包装', async () => {
    const binary = new Uint8Array([1, 2, 3, 4]).buffer;
    let requestOptions: WxRequestOptions | undefined;
    const client = harness((options) => {
      requestOptions = options;
      options.success({ statusCode: 200, data: '' });
    });
    await client.uploadPhotoBinary('https://storage.test/signed', binary, 'image/jpeg');
    assert.equal(requestOptions?.method, 'PUT');
    assert.equal(requestOptions?.data, binary);
    assert.equal(requestOptions?.header['content-type'], 'image/jpeg');
    assert.equal(requestOptions?.header.Authorization, undefined);
    assert.equal(JSON.stringify(requestOptions?.header).includes('secret-refresh'), false);
  });

  it('直传网络失败只返回原错误，不触发会话刷新', async () => {
    const urls: string[] = [];
    const client = harness((options) => {
      urls.push(options.url);
      options.fail(new Error('offline'));
    });
    await assert.rejects(
      client.uploadPhotoBinary('https://storage.test/signed', new ArrayBuffer(1), 'image/jpeg'),
      /网络连接失败/,
    );
    assert.deepEqual(urls, ['https://storage.test/signed']);
  });

  it('S3 直传 success 返回 401 时保留原 HTTP 错误且不刷新会话', async () => {
    const urls: string[] = [];
    const client = harness((options) => {
      urls.push(options.url);
      options.success({
        statusCode: 401,
        data: { error: { code: 'AccessDenied', message: '签名已过期' } },
      });
    });
    await assert.rejects(
      client.uploadPhotoBinary('https://storage.test/signed', new ArrayBuffer(1), 'image/jpeg'),
      (error: unknown) => {
        if (!(error instanceof ApiError)) throw error;
        assert.equal(error.statusCode, 401);
        assert.equal(error.code, 'AccessDenied');
        assert.equal(error.message, '签名已过期');
        return true;
      },
    );
    assert.deepEqual(urls, ['https://storage.test/signed']);
  });
});
