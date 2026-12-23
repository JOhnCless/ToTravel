import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { decodeHistoryCursor, encodeHistoryCursor } from './cursor.js';
import { HistoryService, projectSummary } from './history-service.js';
import type { HistoryEventRecord, HistoryListFilter, HistoryRepository } from './types.js';

const userId = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
const otherUserId = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';
const tripId = '6ba7b812-9dad-11d1-80b4-00c04fd430c8';
const otherTripId = '6ba7b813-9dad-11d1-80b4-00c04fd430c8';
const activityId = '6ba7b814-9dad-11d1-80b4-00c04fd430c8';
const checkinId = '6ba7b815-9dad-11d1-80b4-00c04fd430c8';
const createdAt = '2026-12-20T08:00:00.000Z';

function record(overrides: Partial<HistoryEventRecord> = {}): HistoryEventRecord {
  return {
    id: '9007199254740993',
    action: 'update',
    objectType: 'activity',
    objectId: activityId,
    actorUserId: userId,
    actorDisplay: {
      nickname: '操作时的昵称',
      avatarUrl: 'https://example.test/old-avatar.png',
      token: 'snapshot-secret',
    },
    requestId: 'req-history-1',
    createdAt,
    before: { title: '旧标题', version: 1 },
    after: { title: '新标题', version: 2 },
    ...overrides,
  };
}

function repositoryWith(
  records: HistoryEventRecord[],
  hasMore = false,
  captured?: { filter?: HistoryListFilter },
): HistoryRepository {
  return {
    async listHistory(_userId, _tripId, filter) {
      if (captured) captured.filter = filter;
      return { records, hasMore };
    },
  };
}

describe('历史响应投影与游标', () => {
  it('按对象白名单重新投影，保留缺失与显式空值并剔除版本和敏感字段', () => {
    const projected = projectSummary('checkin', {
      title: '标题',
      note: null,
      photoCount: 2,
      uploadedPhotoCount: 1,
      companionMembershipIds: [activityId],
      photoIds: [checkinId],
      version: 9,
      objectKey: 'private/object-key',
      object_key: 'private/object-key',
      token: 'secret-token',
      rawPayload: { secret: 'raw-response' },
      exif: { GPSLatitude: 'secret' },
      unknown: 'unknown',
    });
    assert.deepEqual(projected, {
      title: '标题',
      note: null,
      photoCount: 2,
      uploadedPhotoCount: 1,
      companionMembershipIds: [activityId],
      photoIds: [checkinId],
    });
    assert.deepEqual(projectSummary('checkin', { status: 'draft' }), { status: 'draft' });
    assert.equal(projectSummary('checkin', null), null);
    assert.deepEqual(
      projectSummary('activity', {
        title: { token: 'nested-secret' },
        note: ['not', 'a', 'string'],
        startTime: '08:00:00',
      }),
      { startTime: '08:00:00' },
    );
  });

  it('成员退出与转让只投影角色、状态和双方必要快照', () => {
    assert.deepEqual(
      projectSummary('membership', {
        fromMembershipId: activityId,
        fromUserId: userId,
        fromRole: 'owner',
        toMembershipId: checkinId,
        toUserId: otherUserId,
        toRole: 'member',
        active: true,
        nickname: '不应重复存储的资料',
        token: 'secret',
      }),
      {
        fromMembershipId: activityId,
        fromUserId: userId,
        fromRole: 'owner',
        toMembershipId: checkinId,
        toUserId: otherUserId,
        toRole: 'member',
        active: true,
      },
    );
  });

  it('序列化字符串 bigint、操作者快照、请求 ID 和稳定下一页游标', async () => {
    const service = new HistoryService(repositoryWith([record()], true));
    const page = await service.listHistory(userId, tripId, { limit: 1 });
    assert.equal(page.data[0].id, '9007199254740993');
    assert.deepEqual(page.data[0].actor, {
      id: userId,
      nickname: '操作时的昵称',
      avatarUrl: 'https://example.test/old-avatar.png',
    });
    assert.equal(page.data[0].requestId, 'req-history-1');
    assert.deepEqual(page.data[0].before, { title: '旧标题' });
    assert.deepEqual(page.data[0].after, { title: '新标题' });
    assert.ok(!JSON.stringify(page).includes('snapshot-secret'));
    assert.ok(page.page.nextCursor);
    assert.deepEqual(decodeHistoryCursor(page.page.nextCursor!, userId, tripId, undefined), {
      createdAt,
      id: '9007199254740993',
    });
  });

  it('游标绑定用户、旅行和完整对象筛选，非法及 bigint 越界均拒绝', async () => {
    const object = { objectType: 'activity' as const, objectId: activityId };
    const cursor = encodeHistoryCursor(userId, tripId, object, { createdAt, id: '42' });
    assert.throws(() => decodeHistoryCursor(cursor, otherUserId, tripId, object), /游标无效/);
    assert.throws(() => decodeHistoryCursor(cursor, userId, otherTripId, object), /游标无效/);
    assert.throws(() => decodeHistoryCursor(cursor, userId, tripId, undefined), /游标无效/);
    assert.throws(
      () =>
        decodeHistoryCursor(cursor, userId, tripId, {
          objectType: 'activity',
          objectId: checkinId,
        }),
      /游标无效/,
    );
    assert.throws(
      () =>
        decodeHistoryCursor(cursor, userId, tripId, {
          objectType: 'checkin',
          objectId: activityId,
        }),
      /游标无效/,
    );
    for (const invalid of ['not-base64-json', '', 'e30']) {
      await assert.rejects(
        new HistoryService(repositoryWith([])).listHistory(userId, tripId, {
          cursor: invalid,
          limit: 20,
        }),
        /游标无效/,
      );
    }
    const overflow = encodeHistoryCursor(userId, tripId, undefined, {
      createdAt,
      id: '9223372036854775808',
    });
    assert.throws(() => decodeHistoryCursor(overflow, userId, tripId, undefined), /游标无效/);
    const microsecondCursor = encodeHistoryCursor(userId, tripId, undefined, {
      createdAt: '2026-12-20T08:00:00.000123Z',
      id: '43',
    });
    assert.deepEqual(decodeHistoryCursor(microsecondCursor, userId, tripId, undefined), {
      createdAt: '2026-12-20T08:00:00.000123Z',
      id: '43',
    });
  });

  it('服务层校验 limit 和对象参数，并把解码后的筛选交给仓储', async () => {
    const captured: { filter?: HistoryListFilter } = {};
    const service = new HistoryService(repositoryWith([], false, captured));
    for (const limit of [0, 51, 1.5]) {
      await assert.rejects(service.listHistory(userId, tripId, { limit }), /1–50/);
    }
    await assert.rejects(
      service.listHistory(userId, tripId, { limit: 20, objectType: 'activity' }),
      /成对出现/,
    );
    await service.listHistory(userId, tripId, {
      limit: 50,
      objectType: 'checkin',
      objectId: checkinId,
    });
    assert.deepEqual(captured.filter, {
      cursor: undefined,
      limit: 50,
      object: { objectType: 'checkin', objectId: checkinId },
    });
  });
});
