import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { ApiError, apiClient, type TimelineEntry } from '../../services/api';
import type { TimelineGroup } from '../../services/timeline-view';

interface TimelineHarness {
  data: {
    tripId: string;
    from: string;
    to: string;
    groups: TimelineGroup[];
    nextCursor: string | null;
    hasMore: boolean;
    loading: boolean;
    loadingMore: boolean;
    errorMessage: string;
  };
  loadGeneration: number;
  setData(patch: Record<string, unknown>): void;
  onLoad(options: Record<string, string>): void;
  loadMore(): Promise<void>;
  retry(): void;
  onCoverError(event: WechatMiniprogram.TouchEvent): void;
  openEntry(event: WechatMiniprogram.TouchEvent): void;
}

function entry(id: string, occurredOn: string, source: 'activity' | 'checkin'): TimelineEntry {
  return {
    id,
    objectId: id.split(':')[1],
    source,
    tripDayId: null,
    activityId: null,
    type: source === 'checkin' ? 'food' : null,
    title: `真实内容 ${id}`,
    note: null,
    rating: source === 'checkin' ? 5 : null,
    placeId: 'p1',
    placeName: '真实地点',
    placeAddress: null,
    placeSource: 'manual',
    occurredOn,
    timeLocal: source === 'checkin' ? '12:00' : null,
    startTime: source === 'activity' ? '09:00:00' : null,
    endTime: null,
    sortOrder: null,
    occurredTimezone: null,
    occurredAt: null,
    coverUrl: source === 'checkin' ? 'https://storage.test/cover' : null,
  };
}

let definition: TimelineHarness;
const originalGet = apiClient.getTimeline;
let navigated = '';
let switched = '';

before(async () => {
  (globalThis as unknown as Record<string, unknown>).wx = {
    switchTab: ({ url }: { url: string }) => {
      switched = url;
    },
    navigateTo: ({ url }: { url: string }) => {
      navigated = url;
    },
  };
  (globalThis as unknown as Record<string, unknown>).Page = (value: TimelineHarness) => {
    definition = value;
  };
  await import('./index');
});

after(() => {
  apiClient.getTimeline = originalGet;
});

function harness(): TimelineHarness {
  const page = Object.create(definition) as TimelineHarness;
  page.data = structuredClone(definition.data);
  page.loadGeneration = 0;
  page.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return page;
}

function touch(dataset: Record<string, string>): WechatMiniprogram.TouchEvent {
  return { currentTarget: { dataset } } as WechatMiniprogram.TouchEvent;
}

describe('旅行时间线页', () => {
  it('按 occurredOn 分组合并跨页同日期，稳定分页且不重复', async () => {
    const cursors: (string | undefined)[] = [];
    apiClient.getTimeline = async (_tripId, input = {}) => {
      cursors.push(input.cursor);
      if (!input.cursor) {
        return {
          data: [entry('activity:a1', '2027-01-01', 'activity')],
          page: { nextCursor: 'next', hasMore: true },
        };
      }
      return {
        data: [
          entry('checkin:c1', '2027-01-01', 'checkin'),
          entry('activity:a1', '2027-01-01', 'activity'),
          entry('activity:a2', '2027-01-02', 'activity'),
        ],
        page: { nextCursor: null, hasMore: false },
      };
    };
    const page = harness();
    page.onLoad({ tripId: 'trip-1', from: '2027-01-01', to: '2027-01-02' });
    await new Promise((resolve) => setImmediate(resolve));
    await Promise.all([page.loadMore(), page.loadMore()]);
    assert.deepEqual(cursors, [undefined, 'next']);
    assert.deepEqual(
      page.data.groups.map((group) => group.occurredOn),
      ['2027-01-01', '2027-01-02'],
    );
    assert.deepEqual(
      page.data.groups[0].entries.map((item) => item.id),
      ['activity:a1', 'checkin:c1'],
    );
    assert.equal(page.data.hasMore, false);
  });

  it('封面失败降级为文字，卡片只跳转现有活动或打卡编辑表单', async () => {
    apiClient.getTimeline = async () => ({
      data: [entry('checkin:c1', '2027-01-01', 'checkin')],
      page: { nextCursor: null, hasMore: false },
    });
    const page = harness();
    page.onLoad({ tripId: 'trip-1' });
    await new Promise((resolve) => setImmediate(resolve));
    page.onCoverError(touch({ id: 'checkin:c1' }));
    assert.equal(page.data.groups[0].entries[0].coverFailed, true);
    page.openEntry(touch({ source: 'checkin', objectId: 'c1' }));
    assert.equal(navigated, '/pages/checkin-form/index?tripId=trip-1&checkinId=c1');
    page.openEntry(touch({ source: 'activity', objectId: 'a1' }));
    assert.equal(navigated, '/pages/activity-form/index?tripId=trip-1&activityId=a1');
  });

  it('空态不生成假日期，分页错误保留已有卡片并可重试', async () => {
    apiClient.getTimeline = async () => ({
      data: [],
      page: { nextCursor: null, hasMore: false },
    });
    const empty = harness();
    empty.onLoad({ tripId: 'trip-1' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(empty.data.groups, []);

    const page = harness();
    page.setData({
      tripId: 'trip-1',
      groups: [{ occurredOn: '2027-01-01', entries: [{ id: 'existing' }] }],
      nextCursor: 'next',
      hasMore: true,
    });
    apiClient.getTimeline = async () => {
      throw new ApiError('NETWORK_ERROR', 'offline', 0);
    };
    await page.loadMore();
    assert.equal(page.data.groups[0].entries[0].id, 'existing');
    assert.equal(page.data.nextCursor, 'next');
    assert.equal(page.data.loadingMore, false);
    apiClient.getTimeline = async () => ({
      data: [entry('activity:a2', '2027-01-02', 'activity')],
      page: { nextCursor: null, hasMore: false },
    });
    page.retry();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.data.groups.length, 2);
    assert.equal(page.data.errorMessage, '');
  });

  it('时间线分页最终 401 跳登录，403/404 保留已有卡片并显示普通错误', async () => {
    for (const error of [
      new ApiError('FORBIDDEN', '无权访问', 403),
      new ApiError('NOT_FOUND', '时间线不存在', 404),
    ]) {
      switched = '';
      apiClient.getTimeline = async () => {
        throw error;
      };
      const page = harness();
      page.setData({
        tripId: 'trip-1',
        groups: [{ occurredOn: '2027-01-01', entries: [{ id: 'existing' }] }],
        nextCursor: 'next',
        hasMore: true,
      });
      await page.loadMore();
      assert.equal(page.data.groups[0].entries[0].id, 'existing');
      assert.equal(page.data.nextCursor, 'next');
      assert.equal(page.data.errorMessage, error.message);
      assert.equal(page.data.loadingMore, false);
      assert.equal(switched, '');
    }

    apiClient.getTimeline = async () => {
      throw new ApiError('UNAUTHORIZED', '未登录', 401);
    };
    const page = harness();
    page.setData({
      tripId: 'trip-1',
      groups: [{ occurredOn: '2027-01-01', entries: [{ id: 'existing' }] }],
      nextCursor: 'next',
      hasMore: true,
    });
    await page.loadMore();
    assert.equal(switched, '/pages/profile/index');
    assert.equal(page.data.groups[0].entries[0].id, 'existing');
    assert.equal(page.data.loadingMore, false);
  });
});
