import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import {
  ApiError,
  apiClient,
  type GetTripStatsOptions,
  type Trip,
  type TripSection,
  type TripStats,
} from '../../services/api';

interface FootprintHarness {
  data: {
    tripId: string;
    trips: Trip[];
    tripNames: string[];
    selectedTripIndex: number;
    from: string;
    to: string;
    stats: TripStats | null;
    emptyStats: boolean;
    loadingTrips: boolean;
    loadingStats: boolean;
    errorMessage: string;
  };
  listGeneration: number;
  statsGeneration: number;
  setData(patch: Record<string, unknown>): void;
  refresh(): Promise<void>;
  loadStats(): Promise<void>;
  selectTrip(event: WechatMiniprogram.CustomEvent<{ value: string }>): void;
  changeFrom(event: WechatMiniprogram.CustomEvent<{ value: string }>): void;
  changeTo(event: WechatMiniprogram.CustomEvent<{ value: string }>): void;
  retry(): void;
  openTimeline(): void;
  openMap(): void;
}

function trip(id: string, name: string, archived = false): Trip {
  return {
    id,
    name,
    destinationName: '杭州',
    startDate: '2027-01-01',
    endDate: '2027-01-03',
    status: 'completed',
    archivedAt: archived ? '2027-02-01T00:00:00.000Z' : null,
    createdBy: 'owner',
    version: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

const activeTrip = trip('trip/active', '当前旅行');
const completedTrip = trip('trip-completed', '一个名称很长但仍应完整显示的已结束旅行');
const archivedTrip = trip('trip-archived', '归档旅行', true);
const archivedStats = { days: 3, cities: 2, places: 4, checkins: 5, photos: 6, foodCheckins: 2 };

let definition: FootprintHarness;
let navigated = '';
let switched = '';
const originalList = apiClient.listTrips;
const originalStats = apiClient.getTripStats;
const originalHasSession = apiClient.hasSession;

before(async () => {
  (globalThis as unknown as Record<string, unknown>).wx = {
    navigateTo: ({ url }: { url: string }) => {
      navigated = url;
    },
    switchTab: ({ url }: { url: string }) => {
      switched = url;
    },
    getStorageSync: () => '',
    removeStorageSync: () => undefined,
  };
  (globalThis as unknown as Record<string, unknown>).Page = (value: FootprintHarness) => {
    definition = value;
  };
  apiClient.hasSession = () => true;
  await import('./index');
});

after(() => {
  apiClient.listTrips = originalList;
  apiClient.getTripStats = originalStats;
  apiClient.hasSession = originalHasSession;
});

function harness(): FootprintHarness {
  const page = Object.create(definition) as FootprintHarness;
  page.data = structuredClone(definition.data);
  page.listGeneration = 0;
  page.statsGeneration = 0;
  page.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return page;
}

function custom(value: string): WechatMiniprogram.CustomEvent<{ value: string }> {
  return { detail: { value } } as WechatMiniprogram.CustomEvent<{ value: string }>;
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function selectedTrips(page: FootprintHarness, selected = activeTrip) {
  const trips = [activeTrip, completedTrip, archivedTrip];
  page.setData({
    trips,
    tripNames: trips.map((item) => item.name),
    tripId: selected.id,
    selectedTripIndex: trips.findIndex((item) => item.id === selected.id),
  });
}

describe('足迹旅行统计页', () => {
  it('加载当前/已结束/归档旅行，选择归档旅行并展示真实六项统计与明细 tripId', async () => {
    const sections: TripSection[] = [];
    let statsCall: { tripId: string; options: GetTripStatsOptions } | undefined;
    apiClient.listTrips = async (section) => {
      sections.push(section);
      const data =
        section === 'active'
          ? [activeTrip]
          : section === 'completed'
            ? [completedTrip]
            : [archivedTrip];
      return { data, page: { nextCursor: null, hasMore: false } };
    };
    apiClient.getTripStats = async (tripId, options = {}) => {
      statsCall = { tripId, options };
      return archivedStats;
    };
    const page = harness();
    page.setData({ tripId: archivedTrip.id });
    await page.refresh();
    assert.deepEqual(sections, ['active', 'completed', 'archived']);
    assert.equal(page.data.tripId, archivedTrip.id);
    assert.match(page.data.tripNames[page.data.selectedTripIndex], /^已归档/);
    assert.deepEqual(page.data.stats, archivedStats);
    assert.deepEqual(statsCall, {
      tripId: archivedTrip.id,
      options: { from: undefined, to: undefined },
    });
    page.setData({ from: '2027-01-01', to: '2027-01-01' });
    page.openTimeline();
    assert.equal(
      navigated,
      '/pages/timeline/index?tripId=trip-archived&from=2027-01-01&to=2027-01-01',
    );
    page.openMap();
    assert.equal(navigated, '/pages/map/index?tripId=trip-archived');
  });

  it('时间筛选包含 from/to，倒置范围在本地拒绝且不保留旧数字', async () => {
    const calls: GetTripStatsOptions[] = [];
    apiClient.getTripStats = async (_tripId, options = {}) => {
      calls.push(options);
      return archivedStats;
    };
    const page = harness();
    selectedTrips(page);
    page.changeFrom(custom('2027-01-01'));
    await flush();
    page.changeTo(custom('2027-01-01'));
    await flush();
    assert.deepEqual(calls, [
      { from: '2027-01-01', to: undefined },
      { from: '2027-01-01', to: '2027-01-01' },
    ]);
    const before = calls.length;
    page.changeFrom(custom('2027-01-02'));
    await flush();
    assert.equal(calls.length, before);
    assert.equal(page.data.errorMessage, '开始日期不能晚于结束日期');
    assert.equal(page.data.stats, null);
  });

  it('切换旅行后旧响应不能覆盖新旅行统计', async () => {
    const resolvers = new Map<string, (value: TripStats) => void>();
    apiClient.getTripStats = (tripId) =>
      new Promise<TripStats>((resolve) => {
        resolvers.set(tripId, resolve);
      });
    const page = harness();
    selectedTrips(page, activeTrip);
    const oldRequest = page.loadStats();
    page.selectTrip(custom('2'));
    resolvers.get(archivedTrip.id)!({ ...archivedStats, checkins: 99 });
    await flush();
    assert.equal(page.data.tripId, archivedTrip.id);
    assert.equal(page.data.stats?.checkins, 99);
    resolvers.get(activeTrip.id)!({ ...archivedStats, checkins: 1 });
    await oldRequest;
    assert.equal(page.data.tripId, archivedTrip.id);
    assert.equal(page.data.stats?.checkins, 99);
  });

  it('403/404 清除旧结果，重试成功恢复；空旅行集合显示空态', async () => {
    const page = harness();
    selectedTrips(page);
    page.setData({ stats: archivedStats });
    apiClient.getTripStats = async () => {
      throw new ApiError('NOT_FOUND', '旅行不存在或不可见', 404);
    };
    await page.loadStats();
    assert.equal(page.data.stats, null);
    assert.equal(page.data.errorMessage, '旅行不存在或不可见');
    apiClient.getTripStats = async () => archivedStats;
    page.retry();
    await flush();
    assert.deepEqual(page.data.stats, archivedStats);
    assert.equal(page.data.errorMessage, '');

    apiClient.listTrips = async () => ({ data: [], page: { nextCursor: null, hasMore: false } });
    const empty = harness();
    await empty.refresh();
    assert.equal(empty.data.tripId, '');
    assert.equal(empty.data.stats, null);
    assert.equal(empty.data.trips.length, 0);
    assert.equal(empty.data.errorMessage, '');
    assert.equal(switched, '');
  });
});
