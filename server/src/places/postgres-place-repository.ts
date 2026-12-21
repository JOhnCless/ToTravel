import type { Pool, PoolClient } from 'pg';

import { DomainError } from '../errors.js';
import type { PersistPlaceInput, Place, PlaceRepository } from './types.js';

interface PlaceRow {
  id: string;
  trip_id: string;
  source: 'tencent' | 'manual';
  source_place_id: string | null;
  name: string;
  address: string | null;
  city: string | null;
  province: string | null;
  latitude: number;
  longitude: number;
  created_at: Date | string;
}

async function lockMemberTrip(client: PoolClient, userId: string, tripId: string): Promise<void> {
  const result = await client.query(
    `SELECT t.id FROM trips t
     JOIN memberships m ON m.trip_id = t.id AND m.active
     WHERE t.id = $1 AND t.deleted_at IS NULL AND m.user_id = $2
     FOR UPDATE OF t`,
    [tripId, userId],
  );
  if (!result.rowCount) throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);
}

function toPlace(row: PlaceRow): Place {
  return {
    id: row.id,
    tripId: row.trip_id,
    source: row.source,
    sourcePlaceId: row.source_place_id,
    name: row.name,
    address: row.address,
    city: row.city,
    province: row.province,
    coordinateSystem: 'WGS84',
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : new Date(row.created_at).toISOString(),
  };
}

const returningPlace = `
  id, trip_id, source, source_place_id, name, address, city, province,
  ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude, created_at
`;

export class PostgresPlaceRepository implements PlaceRepository {
  constructor(private readonly pool: Pool) {}

  async assertTripMember(userId: string, tripId: string): Promise<void> {
    const result = await this.pool.query(
      `SELECT 1 FROM trips t
       JOIN memberships m ON m.trip_id = t.id AND m.active
       WHERE t.id = $1 AND t.deleted_at IS NULL AND m.user_id = $2`,
      [tripId, userId],
    );
    if (!result.rowCount) throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);
  }

  async createPlace(userId: string, input: PersistPlaceInput): Promise<Place> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await lockMemberTrip(client, userId, input.tripId);
      if (input.sourcePlaceId) {
        const existing = await client.query<PlaceRow>(
          `SELECT ${returningPlace} FROM places
           WHERE trip_id = $1 AND source = $2 AND source_place_id = $3`,
          [input.tripId, input.source, input.sourcePlaceId],
        );
        if (existing.rows[0]) {
          await client.query('COMMIT');
          return toPlace(existing.rows[0]);
        }
      }
      const inserted = await client.query<PlaceRow>(
        `INSERT INTO places (
           trip_id, source, source_place_id, name, address, city, province,
           coordinate_system, location, raw_payload, created_by
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, 'WGS84',
           ST_SetSRID(ST_MakePoint($9, $8), 4326)::geography, $10::jsonb, $11
         ) RETURNING ${returningPlace}`,
        [
          input.tripId,
          input.source,
          input.sourcePlaceId ?? null,
          input.name,
          input.address ?? null,
          input.city ?? null,
          input.province ?? null,
          input.latitude,
          input.longitude,
          JSON.stringify({
            sourceCoordinateSystem: input.sourceCoordinateSystem,
            sourceLatitude: input.sourceLatitude,
            sourceLongitude: input.sourceLongitude,
          }),
          userId,
        ],
      );
      await client.query('COMMIT');
      return toPlace(inserted.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
