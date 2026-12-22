import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ApiError, type Checkin, type CheckinPhoto } from './api';
import {
  CheckinDraftStore,
  retryTransient,
  submitCheckinPhotos,
  type CheckinPhotoItem,
  type PhotoSubmissionDependencies,
} from './checkin-submit';

function checkin(photos: CheckinPhoto[] = [], status: 'draft' | 'published' = 'draft'): Checkin {
  return {
    id: 'checkin-1',
    tripId: 'trip-1',
    tripDayId: 'day-1',
    activityId: null,
    type: 'food',
    status,
    title: '标题',
    note: null,
    rating: null,
    placeId: 'place-1',
    occurredOn: '2027-01-01',
    occurredTimeLocal: '12:00',
    occurredTimezone: 'Asia/Shanghai',
    occurredAt: '2027-01-01T04:00:00.000Z',
    photos,
    companions: [],
    version: 1,
    createdBy: 'user-1',
    updatedBy: null,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  };
}

function photo(localId: string): CheckinPhotoItem {
  return {
    localId,
    path: `${localId}.jpg`,
    fileName: `${localId}.jpg`,
    mimeType: 'image/jpeg',
    sizeBytes: 1024,
    width: 1200,
    height: 800,
    status: 'ready',
  };
}

function target(localId: string) {
  return {
    photoId: `remote-${localId}`,
    objectKey: `trips/trip-1/checkins/checkin-1/photos/${localId}.jpg`,
    uploadUrl: `https://storage.test/${localId}?temporary`,
    expiresAt: '2027-01-01T00:05:00.000Z',
  };
}

describe('打卡照片弱网续传', () => {
  it('仅网络、429、5xx 最多尝试三次并指数退避，业务 400 不重试', async () => {
    let calls = 0;
    const delays: number[] = [];
    const result = await retryTransient(
      async () => {
        calls += 1;
        if (calls < 3) throw new ApiError('RATE_LIMITED', '限流', 429);
        return 'ok';
      },
      async (delay) => {
        delays.push(delay);
      },
    );
    assert.equal(result, 'ok');
    assert.equal(calls, 3);
    assert.deepEqual(delays, [100, 200]);
    calls = 0;
    await assert.rejects(
      retryTransient(
        async () => {
          calls += 1;
          throw new ApiError('INVALID_REQUEST', '字段错误', 400);
        },
        async () => undefined,
      ),
      /字段错误/,
    );
    assert.equal(calls, 1);
    calls = 0;
    await assert.rejects(
      retryTransient(
        async () => {
          calls += 1;
          throw new ApiError('DEPENDENCY_UNAVAILABLE', '存储失败', 503);
        },
        async () => undefined,
      ),
    );
    assert.equal(calls, 3);
  });

  it('部分失败保留其他照片上传结果和失败照片目标，续传不重复签发', async () => {
    const items = [photo('one'), photo('two')];
    let signTwo = 0;
    let uploadTwo = 0;
    const snapshots: CheckinPhotoItem[][] = [];
    const dependencies: PhotoSubmissionDependencies = {
      sign: async (_id, item) => {
        if (item.localId === 'two') signTwo += 1;
        return [target(item.localId)];
      },
      upload: async (item) => {
        if (item.photoId === 'remote-two') {
          uploadTwo += 1;
          if (uploadTwo === 1) throw new ApiError('INVALID_REQUEST', '本次上传失败', 400);
        }
      },
      confirm: async () => checkin([], 'draft'),
      read: async () => new ArrayBuffer(1024),
      sleep: async () => undefined,
      changed: (photos) => snapshots.push(photos),
    };
    const first = await submitCheckinPhotos(checkin(), items, dependencies);
    assert.equal(first.photos[0].status, 'uploaded');
    assert.equal(first.photos[1].status, 'failed');
    assert.equal(first.failures.length, 1);
    assert.equal(first.photos[1].target?.photoId, 'remote-two');
    const second = await submitCheckinPhotos(first.checkin, first.photos, dependencies);
    assert.equal(signTwo, 1);
    assert.equal(uploadTwo, 2);
    assert.equal(second.failures.length, 0);
    assert.ok(snapshots.some((state) => state[0]?.status === 'uploaded'));
  });

  it('非重试错误保留失败上下文，已上传照片不重复 PUT 或确认', async () => {
    const uploaded = { ...photo('done'), status: 'uploaded' as const, target: target('done') };
    const pending = photo('bad');
    let signCalls = 0;
    let uploadCalls = 0;
    let confirmCalls = 0;
    const result = await submitCheckinPhotos(checkin(), [uploaded, pending], {
      sign: async () => {
        signCalls += 1;
        return [target('bad')];
      },
      upload: async () => {
        uploadCalls += 1;
        throw new ApiError('INVALID_REQUEST', '内容不匹配', 400);
      },
      confirm: async () => {
        confirmCalls += 1;
        return checkin();
      },
      read: async () => new ArrayBuffer(10),
      sleep: async () => undefined,
      changed: () => undefined,
    });
    assert.equal(signCalls, 1);
    assert.equal(uploadCalls, 1);
    assert.equal(confirmCalls, 0);
    assert.equal(result.photos[0].status, 'uploaded');
    assert.equal(result.photos[1].status, 'failed');
    assert.equal(result.photos[1].target?.photoId, 'remote-bad');
  });

  it('照片确认 409 直接交给表单处理，不吞掉 current 或自动重试', async () => {
    let confirmCalls = 0;
    const current = { ...checkin(), version: 8, title: '最新内容' };
    await assert.rejects(
      submitCheckinPhotos(checkin(), [{ ...photo('one'), target: target('one') }], {
        sign: async () => [target('one')],
        upload: async () => undefined,
        confirm: async () => {
          confirmCalls += 1;
          throw new ApiError('VERSION_CONFLICT', '冲突', 409, undefined, current);
        },
        read: async () => new ArrayBuffer(10),
        sleep: async () => undefined,
        changed: () => undefined,
      }),
      (error: unknown) => {
        if (!(error instanceof ApiError)) throw error;
        assert.equal(error.statusCode, 409);
        assert.equal(error.current, current);
        return true;
      },
    );
    assert.equal(confirmCalls, 1);
  });

  it('照片确认的非版本 409 作为普通失败保留照片，不进入冲突通道', async () => {
    let confirmCalls = 0;
    const result = await submitCheckinPhotos(
      checkin(),
      [{ ...photo('one'), target: target('one') }],
      {
        sign: async () => [target('one')],
        upload: async () => undefined,
        confirm: async () => {
          confirmCalls += 1;
          throw new ApiError(
            'IDEMPOTENCY_KEY_REUSED',
            '幂等键已复用',
            409,
            undefined,
            checkin([], 'published'),
          );
        },
        read: async () => new ArrayBuffer(10),
        sleep: async () => undefined,
        changed: () => undefined,
      },
    );
    assert.equal(confirmCalls, 1);
    assert.equal(result.failures.length, 1);
    assert.equal(result.photos[0].status, 'failed');
    assert.equal(result.photos[0].errorMessage, '幂等键已复用');
    assert.equal(result.checkin.status, 'draft');
  });

  it('S3 PUT 401 保留照片为可重试失败，不确认也不进入登录通道', async () => {
    let confirmCalls = 0;
    const result = await submitCheckinPhotos(
      checkin(),
      [{ ...photo('one'), target: target('one') }],
      {
        sign: async () => [target('one')],
        upload: async () => {
          throw new ApiError('AccessDenied', '签名已过期', 401);
        },
        confirm: async () => {
          confirmCalls += 1;
          return checkin();
        },
        read: async () => new ArrayBuffer(10),
        sleep: async () => undefined,
        changed: () => undefined,
      },
    );
    assert.equal(confirmCalls, 0);
    assert.equal(result.failures.length, 1);
    assert.equal(result.photos[0].status, 'failed');
    assert.equal(result.photos[0].path, 'one.jpg');
    assert.equal(result.photos[0].target?.photoId, 'remote-one');
    assert.equal(result.photos[0].errorMessage, '签名已过期');
  });

  it('照片确认 API 最终 401 直接交给表单保存草稿并跳登录', async () => {
    await assert.rejects(
      submitCheckinPhotos(checkin(), [{ ...photo('one'), target: target('one') }], {
        sign: async () => [target('one')],
        upload: async () => undefined,
        confirm: async () => {
          throw new ApiError('UNAUTHORIZED', '未登录', 401);
        },
        read: async () => new ArrayBuffer(10),
        sleep: async () => undefined,
        changed: () => undefined,
      }),
      (error: unknown) => {
        if (!(error instanceof ApiError)) throw error;
        assert.equal(error.statusCode, 401);
        return true;
      },
    );
  });
});

describe('打卡草稿持久化', () => {
  it('保存并恢复文字、图片、草稿 ID 和幂等键，完成后可清理新旧键', () => {
    const values = new Map<string, unknown>();
    const store = new CheckinDraftStore({
      get: (key) => values.get(key),
      set: (key, value) => {
        values.set(key, value);
      },
      remove: (key) => {
        values.delete(key);
      },
    });
    store.save('trip-1', '', {
      tripId: 'trip-1',
      checkinId: '',
      version: 0,
      createKey: 'stable-create-key',
      input: { title: '离线输入', placeId: 'place-1' },
      photos: [photo('offline')],
      updatedAt: 'now',
    });
    const restored = store.load('trip-1');
    assert.equal(restored?.input.title, '离线输入');
    assert.equal(restored?.createKey, 'stable-create-key');
    assert.equal(restored?.photos[0].path, 'offline.jpg');
    store.save('trip-1', 'checkin-1', { ...restored!, checkinId: 'checkin-1', version: 1 });
    assert.equal(store.load('trip-1'), null);
    assert.equal(store.load('trip-1', 'checkin-1')?.checkinId, 'checkin-1');
    store.clear('trip-1', 'checkin-1');
    assert.equal(store.load('trip-1', 'checkin-1'), null);
  });
});
