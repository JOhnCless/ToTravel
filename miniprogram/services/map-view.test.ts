import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { TripMapMarker } from './api';
import { toMapMarkerViews, toMapPlaceView } from './map-view';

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
  it('活动与打卡使用真实坐标和不同图标，不生成任何路线数据', () => {
    const result = toMapMarkerViews([marker('activity'), marker('checkin')]);
    assert.equal(result.length, 2);
    assert.equal(result[0].id, 'activity:real-id');
    assert.equal(result[0].latitude, 30.2741);
    assert.equal(result[0].iconPath, '/assets/map-marker-itinerary.png');
    assert.equal(result[1].iconPath, '/assets/map-marker-checkin.png');
    assert.equal(result[0].callout.display, 'BYCLICK');
    assert.equal('polyline' in result[0], false);
  });

  it('点按详情保留来源、真实地点和手动来源，空集合保持空态', () => {
    const detail = toMapPlaceView({ ...marker('checkin'), markerId: 2 });
    assert.equal(detail.type, '美食打卡');
    assert.equal(detail.time, '2027-01-01 12:00');
    assert.equal(detail.detail, '真实手动地点 · 手动地点');
    assert.deepEqual(toMapMarkerViews([]), []);
  });
});
