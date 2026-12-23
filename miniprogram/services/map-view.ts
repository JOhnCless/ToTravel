import type { TripMap, TripMapMarker } from './api';

export interface MapMarkerView extends TripMapMarker {
  markerId: number;
  iconPath: string;
  width: number;
  height: number;
  callout: {
    content: string;
    color: string;
    fontSize: number;
    borderRadius: number;
    padding: number;
    display: 'BYCLICK';
  };
}

export interface MapPolylineView {
  points: { latitude: number; longitude: number }[];
  color: string;
  width: number;
  dottedLine: boolean;
}

export interface MapPlaceView {
  markerId: number;
  name: string;
  type: string;
  time: string;
  detail: string;
}

export function toMapMarkerViews(markers: TripMapMarker[]): MapMarkerView[] {
  return markers.map((marker, index) => ({
    ...marker,
    markerId: index + 1,
    iconPath:
      marker.source === 'activity'
        ? '/assets/map-marker-itinerary.png'
        : '/assets/map-marker-checkin.png',
    width: marker.source === 'activity' ? 24 : 28,
    height: marker.source === 'activity' ? 24 : 28,
    callout: {
      content: `${marker.source === 'activity' ? '行程' : '打卡'} · ${marker.title}`,
      color: marker.source === 'activity' ? '#173b36' : '#9a4e08',
      fontSize: 13,
      borderRadius: 6,
      padding: 8,
      display: 'BYCLICK',
    },
  }));
}

export function toMapPolylineViews(polyline: TripMap['polyline']): MapPolylineView[] {
  if (polyline.points.length < 2) return [];
  return [
    {
      points: polyline.points.map(({ latitude, longitude }) => ({ latitude, longitude })),
      color: '#d97706',
      width: 4,
      dottedLine: true,
    },
  ];
}

export function toMapPathNote(pointCount: number): string {
  if (pointCount >= 2) {
    return '打卡按发生时间排序（相同时间按 ID），虚线仅表示记录顺序，不是实际移动轨迹。';
  }
  if (pointCount === 1) {
    return '只有 1 个有坐标打卡点，不绘制连线；连线也不代表实际移动轨迹。';
  }
  return '暂无可连接的有坐标打卡点；活动、无坐标和未发布内容不参与连线。';
}

export function toMapPlaceView(marker: TripMapMarker & { markerId: number }): MapPlaceView {
  const type =
    marker.source === 'activity' ? '行程地点' : marker.type === 'food' ? '美食打卡' : '景点打卡';
  return {
    markerId: marker.markerId,
    name: marker.title,
    type,
    time: `${marker.occurredOn}${marker.timeLocal ? ` ${marker.timeLocal.slice(0, 5)}` : ''}`,
    detail: `${marker.placeName} · ${marker.placeSource === 'manual' ? '手动地点' : '腾讯地点'}`,
  };
}
