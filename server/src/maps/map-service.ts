import { DomainError } from '../errors.js';
import { wgs84ToGcj02, type Coordinate } from '../places/coordinates.js';
import type { TripMap, TripMapRepository } from './types.js';

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export class MapService {
  constructor(
    private readonly maps: TripMapRepository,
    private readonly convertCoordinate: (point: Coordinate) => Coordinate = wgs84ToGcj02,
  ) {}

  async getTripMap(userId: string, tripId: string): Promise<TripMap> {
    const records = await this.maps.listMarkers(userId, tripId);
    if (!records) throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);

    const converted = records.map(({ occurredAt, ...record }) => ({
      occurredAt,
      marker: {
        ...record,
        ...this.convertCoordinate(record),
        coordinateSystem: 'GCJ-02' as const,
      },
    }));
    const checkins = converted.filter(
      (record): record is (typeof converted)[number] & { occurredAt: string } =>
        record.marker.source === 'checkin' && record.occurredAt !== null,
    );
    checkins.sort(
      (left, right) =>
        Date.parse(left.occurredAt) - Date.parse(right.occurredAt) ||
        compareIds(left.marker.objectId, right.marker.objectId),
    );

    return {
      data: converted.map((record) => record.marker),
      polyline: {
        coordinateSystem: 'GCJ-02',
        isActualTrack: false,
        points: checkins.map(({ occurredAt, marker }) => ({
          id: marker.id,
          objectId: marker.objectId,
          occurredAt,
          latitude: marker.latitude,
          longitude: marker.longitude,
        })),
      },
    };
  }
}
