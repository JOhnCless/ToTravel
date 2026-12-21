import { DomainError } from '../errors.js';
import { wgs84ToGcj02 } from '../places/coordinates.js';
import type { TripMap, TripMapRepository } from './types.js';

export class MapService {
  constructor(private readonly maps: TripMapRepository) {}

  async getTripMap(userId: string, tripId: string): Promise<TripMap> {
    const records = await this.maps.listMarkers(userId, tripId);
    if (!records) throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);
    return {
      data: records.map((record) => ({
        ...record,
        ...wgs84ToGcj02(record),
        coordinateSystem: 'GCJ-02',
      })),
    };
  }
}
