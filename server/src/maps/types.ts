export interface TripMapMarker {
  id: string;
  objectId: string;
  source: 'activity' | 'checkin';
  type: 'food' | 'attraction' | null;
  title: string;
  tripDayId: string | null;
  placeId: string;
  placeName: string;
  placeSource: 'tencent' | 'manual';
  occurredOn: string;
  timeLocal: string | null;
  coordinateSystem: 'GCJ-02';
  latitude: number;
  longitude: number;
}

export interface TripMapPolylinePoint {
  id: string;
  objectId: string;
  occurredAt: string;
  latitude: number;
  longitude: number;
}

export interface TripMap {
  data: TripMapMarker[];
  polyline: {
    coordinateSystem: 'GCJ-02';
    isActualTrack: false;
    points: TripMapPolylinePoint[];
  };
}

export interface TripMapRecord extends Omit<TripMapMarker, 'coordinateSystem'> {
  coordinateSystem: 'WGS84';
  occurredAt: string | null;
}

export interface TripMapRepository {
  listMarkers(userId: string, tripId: string): Promise<TripMapRecord[] | null>;
}
