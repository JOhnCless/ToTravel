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

export interface TripMap {
  data: TripMapMarker[];
}

export interface TripMapRecord extends Omit<TripMapMarker, 'coordinateSystem'> {
  coordinateSystem: 'WGS84';
}

export interface TripMapRepository {
  listMarkers(userId: string, tripId: string): Promise<TripMapRecord[] | null>;
}
