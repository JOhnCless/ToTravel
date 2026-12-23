import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { apiClient, type Trip, type TripSection } from '../../services/api';
import type { TripView } from '../../services/trip-view';

interface TripsHarness {
  data: {
    sections: Array<{ key: TripSection; label: string }>;
    section: TripSection;
    trips: TripView[];
    hasDeletedTrips: boolean;
    loading: boolean;
    loadingMore: boolean;
    hasMore: boolean;
    nextCursor: string | null;
    errorMessage: string;
  };
  loadGeneration: number;
  setData(patch: Record<string, unknown>): void;
  loadTrips(): Promise<void>;
  openTrip(event: WechatMiniprogram.TouchEvent): void;
}

const trip: Trip = {
  id: 'trip-1',
  name: '已删除旅行',
  destinationName: '杭州',
  startDate: '2026-12-20',
  endDate: '2026-12-21',
  status: 'ongoing',
  archivedAt: null,
  createdBy: 'owner',
  version: 2,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
};

let definition: TripsHarness;
let navigated = '';
const originalList = apiClient.listTrips;
const originalHasSession = apiClient.hasSession;

before(async () => {
  (globalThis as unknown as Record<string, unknown>).wx = {
    navigateTo: ({ url }: { url: string }) => {
      navigated = url;
    },
    switchTab: () => undefined,
  };
  (globalThis as unknown as Record<string, unknown>).Page = (value: TripsHarness) => {
    definition = value;
  };
  apiClient.hasSession = () => true;
  await import('./index');
});

after(() => {
  apiClient.listTrips = originalList;
  apiClient.hasSession = originalHasSession;
});

function harness(): TripsHarness {
  const page = Object.create(definition) as TripsHarness;
  page.data = structuredClone(definition.data);
  page.loadGeneration = 0;
  page.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return page;
}

describe('旅行列表回收站入口', () => {
  it('普通成员没有已删除自有旅行时隐藏入口', async () => {
    apiClient.listTrips = async (section) => ({
      data: section === 'trash' ? [] : [{ ...trip, createdBy: 'another-owner' }],
      page: { nextCursor: null, hasMore: false },
    });
    const page = harness();
    await page.loadTrips();
    assert.equal(page.data.hasDeletedTrips, false);
    assert.deepEqual(
      page.data.sections.map((section) => section.key),
      ['active', 'completed', 'archived'],
    );
  });

  it('所有者有可恢复旅行时显示入口，并从回收站卡片进入真实页面', async () => {
    apiClient.listTrips = async (section) => ({
      data: section === 'trash' ? [trip] : [],
      page: { nextCursor: null, hasMore: false },
    });
    const page = harness();
    await page.loadTrips();
    assert.equal(page.data.hasDeletedTrips, true);
    assert.equal(page.data.sections[3].key, 'trash');
    page.setData({ section: 'trash' });
    page.openTrip({
      currentTarget: { dataset: { tripId: 'trip-1' } },
    } as unknown as WechatMiniprogram.TouchEvent);
    assert.equal(navigated, '/pages/trash/index?tripId=trip-1');
  });
});
