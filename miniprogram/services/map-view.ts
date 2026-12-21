import type { TripMapMarker } from './api';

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
