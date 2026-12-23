import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import {
  ApiError,
  apiClient,
  type Trip,
  type TripMap,
  type TripMapMarker,
} from '../../services/api';
import type { MapPlaceView, MapPolylineView } from '../../services/map-view';

interface MapHarness {
  data: {
    tripId: string;
    tripName: string;
    latitude: number | null;
    longitude: number | null;
    markers: (TripMapMarker & { markerId: number })[];
    polyline: MapPolylineView[];
    pathNote: string;
    markerData: (TripMapMarker & { markerId: number })[];
    places: MapPlaceView[];
    selectedPlace: MapPlaceView | null;
    loading: boolean;
    errorMessage: string;
    showRetry: boolean;
  };
  loadGeneration: number;
  setData(patch: Record<string, unknown>): void;
  onLoad(options: Record<string, string | undefined>): void;
  onShow(): void;
  loadMap(): Promise<void>;
  retry(): void;
  openTimeline(): void;
  selectMarker(event: WechatMiniprogram.CustomEvent<{ markerId: number }>): void;
  selectPlace(event: WechatMiniprogram.TouchEvent): void;
}

const trip: Trip = {
  id: 'trip-1',
  name: '真实旅行',
  destinationName: '杭州',
  startDate: '2027-01-01',
  endDate: '2027-01-02',
  status: 'upcoming',
  archivedAt: null,
  createdBy: 'owner',
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

function marker(
  id: string,
  source: 'activity' | 'checkin',
  placeSource: 'manual' | 'tencent' = 'manual',
): TripMapMarker {
  return {
    id: `${source}:${id}`,
    objectId: id,
    source,
    type: source === 'checkin' ? 'food' : null,
    title: `真实${source === 'activity' ? '活动' : '打卡'}${id}`,
    tripDayId: 'day-1',
    placeId: `place-${id}`,
    placeName: `真实地点${id}`,
    placeSource,
    occurredOn: '2027-01-01',
    timeLocal: '12:00:00',
    coordinateSystem: 'GCJ-02',
    latitude: 30.2,
    longitude: 120.1,
  };
}

function mapOf(data: TripMapMarker[], points: TripMap['polyline']['points']): TripMap {
  return {
    data,
    polyline: { coordinateSystem: 'GCJ-02', isActualTrack: false, points },
  };
}

function point(
  id: string,
  latitude = 30.2,
  longitude = 120.1,
): TripMap['polyline']['points'][number] {
  return {
    id: `checkin:${id}`,
    objectId: id,
    occurredAt: '2027-01-01T04:00:00.000Z',
    latitude,
    longitude,
  };
}

let definition: MapHarness;
let locationCalls = 0;
let switched = '';
let navigated = '';
const originalGetTrip = apiClient.getTrip;
const originalGetMap = apiClient.getTripMap;

before(async () => {
  (globalThis as unknown as Record<string, unknown>).wx = {
    getLocation: () => {
      locationCalls += 1;
      throw new Error('用户拒绝定位');
    },
    switchTab: ({ url }: { url: string }) => {
      switched = url;
    },
    navigateTo: ({ url }: { url: string }) => {
      navigated = url;
    },
  };
  (globalThis as unknown as Record<string, unknown>).Page = (value: MapHarness) => {
    definition = value;
  };
  await import('./index');
});

after(() => {
  apiClient.getTrip = originalGetTrip;
  apiClient.getTripMap = originalGetMap;
});

function harness(): MapHarness {
  const page = Object.create(definition) as MapHarness;
  page.data = structuredClone(definition.data);
  page.loadGeneration = 0;
  page.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return page;
}

describe('小程序旅行地图连线与降级', () => {
  it('混合来源保留真实标记和点按详情，只把接口打卡点渲染为顺序虚线', async () => {
    apiClient.getTrip = async () => trip;
    apiClient.getTripMap = async () =>
      mapOf(
        [
          marker('activity', 'activity', 'tencent'),
          marker('c1', 'checkin', 'manual'),
          marker('c2', 'checkin', 'tencent'),
        ],
        [point('c1'), point('c2', 31.2, 121.4)],
      );
    const page = harness();
    page.onLoad({ tripId: 'trip-1' });
    await page.loadMap();

    assert.equal(page.data.markers.length, 3);
    assert.equal(page.data.polyline.length, 1);
    assert.deepEqual(page.data.polyline[0].points, [
      { latitude: 30.2, longitude: 120.1 },
      { latitude: 31.2, longitude: 121.4 },
    ]);
    assert.equal(page.data.latitude, 30.2);
    assert.equal(page.data.longitude, 120.1);
    assert.match(page.data.pathNote, /不是实际移动轨迹/);
    assert.equal(locationCalls, 0);

    page.selectMarker({ detail: { markerId: 2 } } as WechatMiniprogram.CustomEvent<{
      markerId: number;
    }>);
    assert.equal(page.data.selectedPlace?.name, '真实打卡c1');
    assert.match(page.data.selectedPlace?.detail ?? '', /手动地点/);
    page.selectPlace({
      currentTarget: { dataset: { markerId: '3' } },
    } as unknown as WechatMiniprogram.TouchEvent);
    assert.equal(page.data.selectedPlace?.name, '真实打卡c2');
    assert.match(page.data.selectedPlace?.detail ?? '', /腾讯地点/);
  });

  it('单点不造假线，全无坐标和空态不生成默认中心并可回看文字时间线', async () => {
    apiClient.getTrip = async () => trip;
    apiClient.getTripMap = async () => mapOf([marker('c1', 'checkin')], [point('c1')]);
    const single = harness();
    single.onLoad({ tripId: 'trip-1' });
    await single.loadMap();
    assert.equal(single.data.markers.length, 1);
    assert.deepEqual(single.data.polyline, []);
    assert.equal(single.data.latitude, 30.2);
    assert.match(single.data.pathNote, /不绘制连线/);

    // 全无坐标与真正空旅行对地图都是同一真实空响应，均只能走文字降级。
    apiClient.getTripMap = async () => mapOf([], []);
    const empty = harness();
    empty.onLoad({ tripId: 'trip-1' });
    await empty.loadMap();
    assert.deepEqual(empty.data.markers, []);
    assert.deepEqual(empty.data.polyline, []);
    assert.equal(empty.data.latitude, null);
    assert.equal(empty.data.longitude, null);
    assert.equal(empty.data.selectedPlace, null);
    assert.equal(JSON.stringify(empty.data).includes('"latitude":0'), false);
    navigated = '';
    const timelinePage = harness();
    timelinePage.onLoad({ tripId: 'trip/文字' });
    timelinePage.openTimeline();
    assert.equal(navigated, '/pages/timeline/index?tripId=trip%2F%E6%96%87%E5%AD%97');
    assert.equal(locationCalls, 0);
  });

  it('接口失败保留已有标记和详情，重试后恢复；无权限不伪造空地图', async () => {
    apiClient.getTrip = async () => trip;
    apiClient.getTripMap = async () => mapOf([marker('c1', 'checkin')], [point('c1')]);
    const page = harness();
    page.onLoad({ tripId: 'trip-1' });
    await page.loadMap();
    const originalMarkers = page.data.markers;
    const originalDetail = page.data.selectedPlace;

    apiClient.getTripMap = async () => {
      throw new ApiError('NETWORK_ERROR', '网络连接失败，请稍后重试', 0);
    };
    await page.loadMap();
    assert.equal(page.data.markers, originalMarkers);
    assert.equal(page.data.selectedPlace, originalDetail);
    assert.equal(page.data.errorMessage, '网络连接失败，请稍后重试');
    assert.equal(page.data.showRetry, true);
    assert.equal(page.data.loading, false);

    let retryCalls = 0;
    apiClient.getTripMap = async () => {
      retryCalls += 1;
      return mapOf(
        [marker('c1', 'checkin'), marker('c2', 'checkin')],
        [point('c1'), point('c2', 31.2, 121.4)],
      );
    };
    page.retry();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(retryCalls, 1);
    assert.equal(page.data.errorMessage, '');
    assert.equal(page.data.polyline.length, 1);

    for (const error of [
      new ApiError('FORBIDDEN', '无权访问', 403),
      new ApiError('NOT_FOUND', '旅行不存在或不可见', 404),
    ]) {
      switched = '';
      apiClient.getTripMap = async () => {
        throw error;
      };
      const denied = harness();
      denied.onLoad({ tripId: 'trip-1' });
      await denied.loadMap();
      assert.equal(denied.data.errorMessage, error.message);
      assert.equal(denied.data.showRetry, true);
      assert.deepEqual(denied.data.markers, []);
      assert.equal(denied.data.latitude, null);
      assert.equal(switched, '');
    }
  });

  it('最终 401 才进入登录页，缺少旅行 ID 不请求也不申请定位', async () => {
    apiClient.getTrip = async () => trip;
    apiClient.getTripMap = async () => {
      throw new ApiError('UNAUTHORIZED', '未登录', 401);
    };
    switched = '';
    const unauthorized = harness();
    unauthorized.onLoad({ tripId: 'trip-1' });
    await unauthorized.loadMap();
    assert.equal(switched, '/pages/profile/index');

    let requests = 0;
    apiClient.getTrip = async () => {
      requests += 1;
      return trip;
    };
    const missing = harness();
    missing.onLoad({});
    missing.onShow();
    assert.equal(requests, 0);
    assert.equal(missing.data.errorMessage, '缺少旅行信息');
    assert.equal(locationCalls, 0);
  });
});
