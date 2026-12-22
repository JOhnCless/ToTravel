import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { ApiError, apiClient, type HistoryEvent } from '../../services/api';
import type { HistoryEventView } from '../../services/history-view';

interface HistoryHarness {
  data: {
    tripId: string;
    objectType: '' | 'activity' | 'checkin';
    objectId: string;
    events: HistoryEventView[];
    nextCursor: string | null;
    hasMore: boolean;
    loading: boolean;
    loadingMore: boolean;
    errorMessage: string;
  };
  loadGeneration: number;
  setData(patch: Record<string, unknown>): void;
  onLoad(options: Record<string, string>): void;
  loadInitial(): Promise<void>;
  loadMore(): Promise<void>;
  retry(): void;
}

const event: HistoryEvent = {
  id: '1',
  action: 'update',
  object: { type: 'activity', id: 'a1' },
  actor: { id: 'u1', nickname: '成员', avatarUrl: null },
  requestId: 'r1',
  createdAt: '2027-01-01T00:00:00.000Z',
  before: { title: '修改前', objectKey: 'must-not-render' },
  after: { title: '修改后', objectKey: 'must-not-render' },
};

let definition: HistoryHarness;
const originalList = apiClient.listTripHistory;
let switched = '';

before(async () => {
  (globalThis as unknown as Record<string, unknown>).wx = {
    setNavigationBarTitle: () => undefined,
    switchTab: ({ url }: { url: string }) => {
      switched = url;
    },
  };
  (globalThis as unknown as Record<string, unknown>).Page = (value: HistoryHarness) => {
    definition = value;
  };
  await import('./index');
});

after(() => {
  apiClient.listTripHistory = originalList;
});

function harness(): HistoryHarness {
  const page = Object.create(definition) as HistoryHarness;
  page.data = structuredClone(definition.data);
  page.loadGeneration = 0;
  page.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return page;
}

describe('旅行与单对象历史页', () => {
  it('携带对象筛选并防止首屏和分页重复请求，跨页事件按 ID 去重', async () => {
    const options: { cursor?: string; objectType?: string; objectId?: string }[] = [];
    apiClient.listTripHistory = async (_tripId, input = {}) => {
      options.push(input);
      if (input.cursor) {
        return {
          data: [event, { ...event, id: '2' }],
          page: { nextCursor: null, hasMore: false },
        };
      }
      return { data: [event], page: { nextCursor: 'next', hasMore: true } };
    };
    const page = harness();
    page.onLoad({ tripId: 'trip-1', objectType: 'activity', objectId: 'a1' });
    await page.loadInitial();
    assert.equal(options.length, 1);
    assert.equal(options[0].objectType, 'activity');
    assert.equal(options[0].objectId, 'a1');
    await Promise.all([page.loadMore(), page.loadMore()]);
    assert.equal(options.length, 2);
    assert.equal(options[1].cursor, 'next');
    assert.deepEqual(
      page.data.events.map((item) => item.id),
      ['1', '2'],
    );
    assert.equal(page.data.hasMore, false);
  });

  it('空历史与参数错误有明确状态，非法筛选不请求', async () => {
    let calls = 0;
    apiClient.listTripHistory = async () => {
      calls += 1;
      return { data: [], page: { nextCursor: null, hasMore: false } };
    };
    const empty = harness();
    empty.onLoad({ tripId: 'trip-1' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(empty.data.events.length, 0);
    assert.equal(empty.data.errorMessage, '');
    assert.equal(calls, 1);
    const invalid = harness();
    invalid.onLoad({ tripId: 'trip-1', objectType: 'trip', objectId: 'trip-1' });
    assert.match(invalid.data.errorMessage, /参数/);
    assert.equal(calls, 1);
  });

  it('分页失败保留已有历史和游标，重试只请求失败页', async () => {
    const page = harness();
    page.setData({
      tripId: 'trip-1',
      events: [{ id: 'existing' }],
      nextCursor: 'stable-cursor',
      hasMore: true,
    });
    apiClient.listTripHistory = async () => {
      throw new ApiError('NETWORK_ERROR', 'offline', 0);
    };
    await page.loadMore();
    assert.equal(page.data.events[0].id, 'existing');
    assert.equal(page.data.nextCursor, 'stable-cursor');
    assert.equal(page.data.loadingMore, false);
    let cursor = '';
    apiClient.listTripHistory = async (_tripId, input = {}) => {
      cursor = input.cursor || '';
      return { data: [{ ...event, id: 'new' }], page: { nextCursor: null, hasMore: false } };
    };
    page.retry();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cursor, 'stable-cursor');
    assert.equal(page.data.events.length, 2);
  });

  it('401 进入登录页，403/404 保留为可重试错误而非冲突', async () => {
    switched = '';
    apiClient.listTripHistory = async () => {
      throw new ApiError('UNAUTHORIZED', '未登录', 401);
    };
    const page = harness();
    page.onLoad({ tripId: 'trip-1' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(switched, '/pages/profile/index');
    apiClient.listTripHistory = async () => {
      throw new ApiError('FORBIDDEN', '无权访问', 403);
    };
    const forbidden = harness();
    forbidden.onLoad({ tripId: 'trip-1' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(forbidden.data.errorMessage, '无权访问');
  });

  it('历史分页最终 401 跳登录，403/404 保留已有事件并显示普通错误', async () => {
    for (const error of [
      new ApiError('FORBIDDEN', '无权访问', 403),
      new ApiError('NOT_FOUND', '历史不存在', 404),
    ]) {
      switched = '';
      apiClient.listTripHistory = async () => {
        throw error;
      };
      const page = harness();
      page.setData({
        tripId: 'trip-1',
        events: [{ id: 'existing' }],
        nextCursor: 'next',
        hasMore: true,
      });
      await page.loadMore();
      assert.equal(page.data.events[0].id, 'existing');
      assert.equal(page.data.nextCursor, 'next');
      assert.equal(page.data.errorMessage, error.message);
      assert.equal(page.data.loadingMore, false);
      assert.equal(switched, '');
    }

    apiClient.listTripHistory = async () => {
      throw new ApiError('UNAUTHORIZED', '未登录', 401);
    };
    const page = harness();
    page.setData({
      tripId: 'trip-1',
      events: [{ id: 'existing' }],
      nextCursor: 'next',
      hasMore: true,
    });
    await page.loadMore();
    assert.equal(switched, '/pages/profile/index');
    assert.equal(page.data.events[0].id, 'existing');
    assert.equal(page.data.loadingMore, false);
  });
});
