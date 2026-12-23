import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { TripMap, TripMapMarker } from './api';
import { toMapMarkerViews, toMapPathNote, toMapPlaceView, toMapPolylineViews } from './map-view';

function marker(source: 'activity' | 'checkin'): TripMapMarker {
  return {
    id: `${source}:real-id`,
    objectId: 'real-id',
    source,
    type: source === 'checkin' ? 'food' : null,
    title: '真实标题',
    tripDayId: 'day-1',
    placeId: 'place-1',
    placeName: '真实手动地点',
    placeSource: 'manual',
    occurredOn: '2027-01-01',
    timeLocal: '12:00:00',
    coordinateSystem: 'GCJ-02',
    latitude: 30.2741,
    longitude: 120.1551,
  };
}

describe('小程序旅行地图视图', () => {
  it('活动与打卡使用真实坐标和不同图标，标记本身不夹带路线数据', () => {
    const result = toMapMarkerViews([marker('activity'), marker('checkin')]);
    assert.equal(result.length, 2);
    assert.equal(result[0].id, 'activity:real-id');
    assert.equal(result[0].latitude, 30.2741);
    assert.equal(result[0].iconPath, '/assets/map-marker-itinerary.png');
    assert.equal(result[1].iconPath, '/assets/map-marker-checkin.png');
    assert.equal(result[0].callout.display, 'BYCLICK');
    assert.equal('polyline' in result[0], false);
  });

  it('两个及以上真实打卡点才生成虚线，保留顺序和同坐标点', () => {
    const polyline: TripMap['polyline'] = {
      coordinateSystem: 'GCJ-02',
      isActualTrack: false,
      points: [
        {
          id: 'checkin:a',
          objectId: 'a',
          occurredAt: '2027-01-01T04:00:00.000Z',
          latitude: 30.1,
          longitude: 120.1,
        },
        {
          id: 'checkin:b',
          objectId: 'b',
          occurredAt: '2027-01-01T04:00:00.000Z',
          latitude: 30.1,
          longitude: 120.1,
        },
        {
          id: 'checkin:c',
          objectId: 'c',
          occurredAt: '2027-01-02T04:00:00.000Z',
          latitude: 31.2,
          longitude: 121.4,
        },
      ],
    };
    const result = toMapPolylineViews(polyline);
    assert.equal(result.length, 1);
    assert.deepEqual(result[0].points, [
      { latitude: 30.1, longitude: 120.1 },
      { latitude: 30.1, longitude: 120.1 },
      { latitude: 31.2, longitude: 121.4 },
    ]);
    assert.equal(result[0].dottedLine, true);
    assert.match(toMapPathNote(3), /不是实际移动轨迹/);
    assert.match(toMapPathNote(3), /相同时间按 ID/);
  });

  it('单点和空集合不制造线段、默认中心或假坐标', () => {
    const empty: TripMap['polyline'] = {
      coordinateSystem: 'GCJ-02',
      isActualTrack: false,
      points: [],
    };
    const single: TripMap['polyline'] = {
      ...empty,
      points: [
        {
          id: 'checkin:a',
          objectId: 'a',
          occurredAt: '2027-01-01T04:00:00.000Z',
          latitude: 30.1,
          longitude: 120.1,
        },
      ],
    };
    assert.deepEqual(toMapPolylineViews(empty), []);
    assert.deepEqual(toMapPolylineViews(single), []);
    assert.match(toMapPathNote(0), /暂无/);
    assert.match(toMapPathNote(1), /不绘制连线/);
  });

  it('点按详情保留来源、真实地点和手动来源，空集合保持空态', () => {
    const detail = toMapPlaceView({ ...marker('checkin'), markerId: 2 });
    assert.equal(detail.type, '美食打卡');
    assert.equal(detail.time, '2027-01-01 12:00');
    assert.equal(detail.detail, '真实手动地点 · 手动地点');
    assert.deepEqual(toMapMarkerViews([]), []);
  });
});
