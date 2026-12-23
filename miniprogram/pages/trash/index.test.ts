import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import {
  ApiError,
  apiClient,
  type TrashItem,
  type TrashObjectType,
  type TrashPage,
} from '../../services/api';
import type { TrashItemView, TrashTripView } from '../../services/trash-view';

interface TrashHarness {
  data: {
    tripId: string;
    objectType: '' | TrashObjectType;
    items: TrashItemView[];
    trip: TrashTripView | null;
    nextCursor: string | null;
    hasMore: boolean;
    loading: boolean;
    loadingMore: boolean;
    restoringId: string;
    loaded: boolean;
    errorMessage: string;
  };
  loadGeneration: number;
  setData(patch: Record<string, unknown>): void;
  onLoad(options: Record<string, string>): void;
  loadInitial(): Promise<void>;
  loadMore(): Promise<void>;
  handleCategory(event: WechatMiniprogram.TouchEvent): void;
  confirmRestoreItem(event: WechatMiniprogram.TouchEvent): void;
  confirmRestoreTrip(): void;
  restoreObject(objectType: TrashObjectType | 'trip', objectId: string): Promise<void>;
  retry(): void;
}

const activity: TrashItem = {
  objectType: 'activity',
  objectId: 'activity-1',
  tripId: 'trip-1',
  title: '活动甲',
  tripDayId: 'day-1',
  activityId: null,
  checkinType: null,
  status: null,
  deletedAt: '2026-12-20T00:00:00.000Z',
  deletedBy: { id: 'owner', nickname: '所有者', avatarUrl: null },
  purgeAfter: '2027-01-20T00:00:00.000Z',
};

const tripEntry: NonNullable<TrashPage['trip']> = {
  objectType: 'trip',
  objectId: 'trip-1',
  name: ' deleted trip ',
  destinationName: '杭州',
  startDate: '2026-12-20',
  endDate: '2026-12-21',
  deletedAt: '2026-12-21T00:00:00.000Z',
  deletedBy: { id: 'owner', nickname: '所有者', avatarUrl: null },
  purgeAfter: '2027-01-20T00:00:00.000Z',
};

function pageOf(items: TrashItem[], hasMore = false, nextCursor: string | null = null): TrashPage {
  return { trip: null, data: items, page: { hasMore, nextCursor } };
}

let definition: TrashHarness;
const originalList = apiClient.listTrash;
const originalRestore = apiClient.restoreTrashObject;
const originalRestoreTrip = apiClient.restoreTrip;
const originalHasSession = apiClient.hasSession;
let switched = '';
let redirected = '';
let modalContent = '';

before(async () => {
  (globalThis as unknown as Record<string, unknown>).wx = {
    switchTab: ({ url }: { url: string }) => {
      switched = url;
    },
    redirectTo: ({ url }: { url: string }) => {
      redirected = url;
    },
    showToast: () => undefined,
    showModal: (options: { content: string; success(result: { confirm: boolean }): void }) => {
      modalContent = options.content;
      options.success({ confirm: true });
    },
  };
  (globalThis as unknown as Record<string, unknown>).Page = (value: TrashHarness) => {
    definition = value;
  };
  apiClient.hasSession = () => true;
  await import('./index');
});

after(() => {
  apiClient.listTrash = originalList;
  apiClient.restoreTrashObject = originalRestore;
  apiClient.restoreTrip = originalRestoreTrip;
  apiClient.hasSession = originalHasSession;
});

function harness(): TrashHarness {
  const page = Object.create(definition) as TrashHarness;
  page.data = structuredClone(definition.data);
  page.loadGeneration = 0;
  page.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return page;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('小程序回收站真实页面', () => {
  it('聚合分类、跨页去重并防止重复恢复点击', async () => {
    const queries: Array<{ objectType?: string; cursor?: string }> = [];
    apiClient.listTrash = async (_tripId, options = {}) => {
      queries.push(options);
      if (options.objectType === 'checkin') {
        return pageOf([
          { ...activity, objectType: 'checkin', objectId: 'checkin-1', title: '打卡甲' },
        ]);
      }
      if (options.cursor) {
        return pageOf([activity, { ...activity, objectId: 'activity-2', title: '活动乙' }]);
      }
      return pageOf([activity], true, 'next-cursor');
    };
    let finishRestore: (() => void) | undefined;
    let restoreCalls = 0;
    apiClient.restoreTrashObject = async () => {
      restoreCalls += 1;
      await new Promise<void>((resolve) => {
        finishRestore = resolve;
      });
      return { objectType: 'activity', objectId: 'activity-1', tripId: 'trip-1', version: 2 };
    };
    const page = harness();
    page.onLoad({ tripId: 'trip-1' });
    await flush();
    await Promise.all([page.loadMore(), page.loadMore()]);
    assert.equal(queries.length, 2);
    assert.equal(queries[1].cursor, 'next-cursor');
    assert.deepEqual(
      page.data.items.map((item) => item.objectId),
      ['activity-1', 'activity-2'],
    );

    const event = {
      currentTarget: { dataset: { id: 'activity-1' } },
    } as unknown as WechatMiniprogram.TouchEvent;
    page.confirmRestoreItem(event);
    page.confirmRestoreItem(event);
    await flush();
    assert.equal(restoreCalls, 1);
    assert.equal(page.data.restoringId, 'activity-1');
    assert.match(modalContent, /活动甲/);
    finishRestore?.();
    await flush();
    assert.deepEqual(
      page.data.items.map((item) => item.objectId),
      ['activity-2'],
    );
    assert.equal(page.data.restoringId, '');

    page.handleCategory({
      currentTarget: { dataset: { type: 'checkin' } },
    } as unknown as WechatMiniprogram.TouchEvent);
    await flush();
    assert.equal(page.data.objectType, 'checkin');
    assert.equal(page.data.items[0].typeLabel, '打卡');
    assert.equal(queries[queries.length - 1]?.objectType, 'checkin');
  });

  it('整个旅行恢复需确认并复用旅行恢复接口，成功后返回详情', async () => {
    apiClient.listTrash = async () => ({
      trip: tripEntry,
      data: [],
      page: { nextCursor: null, hasMore: false },
    });
    let restoredTrip = '';
    apiClient.restoreTrip = async (tripId) => {
      restoredTrip = tripId;
      return {
        id: tripId,
        name: tripEntry.name,
        destinationName: tripEntry.destinationName,
        startDate: tripEntry.startDate,
        endDate: tripEntry.endDate,
        status: 'ongoing',
        archivedAt: null,
        createdBy: 'owner',
        version: 3,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-21T00:00:00.000Z',
      };
    };
    const page = harness();
    page.onLoad({ tripId: 'trip-1' });
    await flush();
    assert.equal(page.data.trip?.name, ' deleted trip ');
    await Promise.all([page.restoreObject('trip', 'trip-1'), page.restoreObject('trip', 'trip-1')]);
    assert.equal(restoredTrip, 'trip-1');
    assert.equal(redirected, '/pages/trip-detail/index?tripId=trip-1');
    page.confirmRestoreTrip();
    assert.match(modalContent, /独立删除/);
  });

  it('空态、403/404 与网络错误可理解，失败不误删条目且重试失败分页', async () => {
    apiClient.listTrash = async () => pageOf([]);
    const empty = harness();
    empty.onLoad({ tripId: 'trip-1' });
    await flush();
    assert.equal(empty.data.loaded, true);
    assert.equal(empty.data.errorMessage, '');

    for (const error of [
      new ApiError('FORBIDDEN', '只有所有者可查看', 403),
      new ApiError('NOT_FOUND', 'not found', 404),
      new ApiError('NETWORK_ERROR', 'offline', 0),
    ]) {
      apiClient.listTrash = async () => {
        throw error;
      };
      const page = harness();
      page.onLoad({ tripId: 'trip-1' });
      await flush();
      if (error.statusCode === 404) assert.match(page.data.errorMessage, /超过 30 天/);
      else assert.equal(page.data.errorMessage, error.message);
      assert.equal(page.data.loading, false);
    }

    const page = harness();
    page.setData({
      tripId: 'trip-1',
      items: [
        {
          ...activity,
          typeLabel: '活动',
          deletedByName: '所有者',
          remainingText: '剩余 30 天',
        },
      ],
      nextCursor: 'stable',
      hasMore: true,
      loaded: true,
    });
    apiClient.listTrash = async () => {
      throw new ApiError('NETWORK_ERROR', 'offline', 0);
    };
    await page.loadMore();
    assert.equal(page.data.nextCursor, 'stable');
    let retriedCursor = '';
    apiClient.listTrash = async (_tripId, options = {}) => {
      retriedCursor = options.cursor || '';
      return pageOf([{ ...activity, objectId: 'after-retry' }]);
    };
    page.retry();
    await flush();
    assert.equal(retriedCursor, 'stable');
    assert.equal(page.data.items[0].objectId, 'activity-1');
    assert.equal(page.data.items[1].objectId, 'after-retry');
  });

  it('401 进入登录页，缺少 tripId 不发请求', async () => {
    let calls = 0;
    apiClient.listTrash = async () => {
      calls += 1;
      throw new ApiError('UNAUTHORIZED', '未登录', 401);
    };
    switched = '';
    const page = harness();
    page.onLoad({ tripId: 'trip-1' });
    await flush();
    assert.equal(switched, '/pages/profile/index');
    const invalid = harness();
    invalid.onLoad({});
    assert.match(invalid.data.errorMessage, /缺少旅行标识/);
    assert.equal(calls, 1);
  });
});
