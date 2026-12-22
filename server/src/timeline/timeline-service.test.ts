import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { decodeTimelineCursor, encodeTimelineCursor } from './cursor.js';
import { TimelineService } from './timeline-service.js';
import type { TimelineEntryRecord, TimelineListFilter, TimelineRepository } from './types.js';

const userId = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
const otherUserId = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';
const tripId = '6ba7b812-9dad-11d1-80b4-00c04fd430c8';
const otherTripId = '6ba7b813-9dad-11d1-80b4-00c04fd430c8';
const activityId = '6ba7b814-9dad-11d1-80b4-00c04fd430c8';
const checkinId = '6ba7b815-9dad-11d1-80b4-00c04fd430c8';
const dayId = '6ba7b816-9dad-11d1-80b4-00c04fd430c8';
const placeId = '6ba7b817-9dad-11d1-80b4-00c04fd430c8';
const range = { from: '2027-01-01', to: '2027-01-31' };

function record(overrides: Partial<TimelineEntryRecord> = {}): TimelineEntryRecord {
  return {
    tripId,
    objectId: checkinId,
    source: 'checkin',
    tripDayId: dayId,
    activityId,
    type: 'food',
    title: '片儿川',
    note: '补录笔记',
    rating: 5,
    placeId,
    placeName: '菊英面店',
    placeAddress: '杭州',
    placeSource: 'manual',
    occurredOn: '2027-01-02',
    timeLocal: '12:30:00',
    startTime: null,
    endTime: null,
    sortOrder: null,
    occurredTimezone: 'Asia/Shanghai',
    occurredAt: '2027-01-02T04:30:00.000000Z',
    coverObjectKey: 'private/checkins/cover-key',
    ...overrides,
  };
}

function repositoryWith(
  records: TimelineEntryRecord[],
  hasMore = false,
  captured?: { filter?: TimelineListFilter },
): TimelineRepository {
  return {
    async listTimeline(_userId, _tripId, filter) {
      if (captured) captured.filter = filter;
      return { records, hasMore };
    },
  };
}

describe('时间线响应与完整排序键游标', () => {
  it('返回活动/打卡卡片白名单字段，只在响应阶段签发封面 URL', async () => {
    const signedKeys: string[] = [];
    const service = new TimelineService(repositoryWith([record()], true), {
      async createDownloadUrl(objectKey) {
        signedKeys.push(objectKey);
        return 'https://storage.test/temporary-download-url';
      },
    });
    const page = await service.listTimeline(userId, tripId, { ...range, limit: 1 });
    assert.deepEqual(signedKeys, ['private/checkins/cover-key']);
    assert.equal(page.data[0].coverUrl, 'https://storage.test/temporary-download-url');
    assert.equal(page.data[0].id, `checkin:${checkinId}`);
    assert.equal(page.data[0].objectId, checkinId);
    assert.equal(page.data[0].occurredTimezone, 'Asia/Shanghai');
    assert.equal(page.data[0].placeName, '菊英面店');
    assert.ok(page.page.nextCursor);
    assert.deepEqual(decodeTimelineCursor(page.page.nextCursor, userId, tripId, range), {
      occurredOn: '2027-01-02',
      timeLocal: '12:30:00',
      source: 'checkin',
      sortOrder: null,
      objectId: checkinId,
    });
    for (const sensitive of [
      'private/checkins/cover-key',
      'coverObjectKey',
      'object_key',
      'storage_bucket',
      'raw_payload',
    ]) {
      assert.ok(!JSON.stringify(page).includes(sensitive), `不应泄露 ${sensitive}`);
    }
  });

  it('单个封面签名失败时仅降级该封面，不影响其他字段、条目和分页', async () => {
    const failed = record({
      title: '封面签名失败',
      coverObjectKey: 'private/checkins/failing-cover-key',
    });
    const successful = record({
      objectId: activityId,
      source: 'activity',
      title: '封面签名成功',
      coverObjectKey: 'private/checkins/working-cover-key',
    });
    const signedKeys: string[] = [];
    const service = new TimelineService(repositoryWith([failed, successful], true), {
      async createDownloadUrl(objectKey) {
        signedKeys.push(objectKey);
        if (objectKey === failed.coverObjectKey) throw new Error('签名服务异常');
        return 'https://storage.test/working-download-url';
      },
    });

    const page = await service.listTimeline(userId, tripId, { ...range, limit: 1 });

    assert.deepEqual(signedKeys, [failed.coverObjectKey, successful.coverObjectKey]);
    assert.equal(page.data.length, 2);
    assert.equal(page.data[0].id, `checkin:${checkinId}`);
    assert.equal(page.data[0].title, '封面签名失败');
    assert.equal(page.data[0].note, '补录笔记');
    assert.equal(page.data[0].placeName, '菊英面店');
    assert.equal(page.data[0].coverUrl, null);
    assert.equal(page.data[1].id, `activity:${activityId}`);
    assert.equal(page.data[1].title, '封面签名成功');
    assert.equal(page.data[1].coverUrl, 'https://storage.test/working-download-url');
    assert.equal(page.page.hasMore, true);
    assert.ok(page.page.nextCursor);
    assert.deepEqual(decodeTimelineCursor(page.page.nextCursor, userId, tripId, range), {
      occurredOn: successful.occurredOn,
      timeLocal: successful.timeLocal,
      source: successful.source,
      sortOrder: successful.sortOrder,
      objectId: successful.objectId,
    });
  });

  it('无封面或无存储时返回 null，且保留无地点、无时间活动', async () => {
    const activity = record({
      objectId: activityId,
      source: 'activity',
      activityId: null,
      type: null,
      rating: null,
      placeId: null,
      placeName: null,
      placeAddress: null,
      placeSource: null,
      timeLocal: null,
      startTime: null,
      endTime: null,
      sortOrder: 3,
      occurredTimezone: null,
      occurredAt: null,
      coverObjectKey: null,
    });
    const page = await new TimelineService(repositoryWith([activity])).listTimeline(
      userId,
      tripId,
      {
        limit: 20,
      },
    );
    assert.equal(page.data[0].source, 'activity');
    assert.equal(page.data[0].placeId, null);
    assert.equal(page.data[0].timeLocal, null);
    assert.equal(page.data[0].coverUrl, null);
    assert.equal(page.page.nextCursor, null);
  });

  it('游标绑定用户、旅行、日期范围和完整排序键', () => {
    const sortKey = {
      occurredOn: '2027-01-02',
      timeLocal: null,
      source: 'activity' as const,
      sortOrder: 7,
      objectId: activityId,
    };
    const cursor = encodeTimelineCursor(userId, tripId, range, sortKey);
    assert.deepEqual(decodeTimelineCursor(cursor, userId, tripId, range), sortKey);
    assert.throws(() => decodeTimelineCursor(cursor, otherUserId, tripId, range), /游标无效/);
    assert.throws(() => decodeTimelineCursor(cursor, userId, otherTripId, range), /游标无效/);
    assert.throws(
      () => decodeTimelineCursor(cursor, userId, tripId, { from: range.from }),
      /游标无效/,
    );
    assert.throws(
      () => decodeTimelineCursor(cursor, userId, tripId, { ...range, to: '2027-02-01' }),
      /游标无效/,
    );
    assert.throws(
      () =>
        decodeTimelineCursor(cursor, userId, tripId, {
          from: '2027-01-03',
          to: range.to,
        }),
      /游标无效/,
    );
    for (const invalid of ['', 'not-valid', Buffer.from('{}').toString('base64url')]) {
      assert.throws(() => decodeTimelineCursor(invalid, userId, tripId, range), /游标无效/);
    }
  });

  it('拒绝非法日期、倒置范围、limit 和结构非法的排序键', async () => {
    const service = new TimelineService(repositoryWith([]));
    for (const input of [
      { from: '2027-02-29', limit: 20 },
      { to: '2027-13-01', limit: 20 },
      { from: '2027-1-01', limit: 20 },
      { from: '2027-01-03', to: '2027-01-02', limit: 20 },
      { limit: 0 },
      { limit: 51 },
      { limit: 1.5 },
    ]) {
      await assert.rejects(service.listTimeline(userId, tripId, input), /INVALID|日期|分页|开始/);
    }
    const invalidKeys = [
      { timeLocal: '24:00:00' },
      { timeLocal: '12:30' },
      { sortOrder: 1.5 },
      { sortOrder: 2147483648 },
      { objectId: 'not-a-uuid' },
      { occurredOn: '2027-02-30' },
      { occurredOn: '2027-02-01' },
    ];
    for (const patch of invalidKeys) {
      const cursor = encodeTimelineCursor(userId, tripId, range, {
        occurredOn: '2027-01-02',
        timeLocal: '12:30:00',
        source: 'checkin',
        sortOrder: null,
        objectId: checkinId,
        ...patch,
      });
      assert.throws(() => decodeTimelineCursor(cursor, userId, tripId, range), /游标无效/);
    }
  });

  it('将日期边界和解码后的游标交给仓储', async () => {
    const captured: { filter?: TimelineListFilter } = {};
    const service = new TimelineService(repositoryWith([], false, captured));
    const cursor = encodeTimelineCursor(userId, tripId, range, {
      occurredOn: '2027-01-02',
      timeLocal: '12:30:00',
      source: 'checkin',
      sortOrder: null,
      objectId: checkinId,
    });
    await service.listTimeline(userId, tripId, { ...range, cursor, limit: 50 });
    assert.deepEqual(captured.filter, {
      from: range.from,
      to: range.to,
      cursor: {
        occurredOn: '2027-01-02',
        timeLocal: '12:30:00',
        source: 'checkin',
        sortOrder: null,
        objectId: checkinId,
      },
      limit: 50,
    });
  });
});
