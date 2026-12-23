import type { Pool } from 'pg';

import type { TripMapRecord, TripMapRepository } from './types.js';

interface MapRow {
  object_id: string;
  source: 'activity' | 'checkin';
  type: 'food' | 'attraction' | null;
  title: string;
  trip_day_id: string | null;
  place_id: string;
  place_name: string;
  place_source: 'tencent' | 'manual';
  occurred_on: string;
  time_local: string | null;
  occurred_at: Date | null;
  latitude: number;
  longitude: number;
}

export class PostgresMapRepository implements TripMapRepository {
  constructor(private readonly pool: Pool) {}

  async listMarkers(userId: string, tripId: string): Promise<TripMapRecord[] | null> {
    const accessible = await this.pool.query(
      `SELECT t.id FROM trips t
       JOIN memberships m ON m.trip_id = t.id AND m.active
       WHERE t.id = $1 AND m.user_id = $2 AND t.deleted_at IS NULL`,
      [tripId, userId],
    );
    if (!accessible.rowCount) return null;
    const result = await this.pool.query<MapRow>(
      `SELECT object_id, source, type, title, trip_day_id, place_id, place_name,
              place_source, occurred_on, time_local, occurred_at, latitude, longitude,
              sort_order, start_time, stable_id
       FROM (
         SELECT a.id AS object_id, 'activity' AS source, NULL::text AS type, a.title,
                a.trip_day_id, p.id AS place_id, p.name AS place_name, p.source AS place_source,
                d.trip_date::text AS occurred_on, a.start_time::text AS time_local,
                NULL::timestamptz AS occurred_at,
                ST_Y(p.location::geometry) AS latitude, ST_X(p.location::geometry) AS longitude,
                a.sort_order, a.start_time::text AS start_time, a.id AS stable_id
         FROM activities a
         JOIN trip_days d ON d.id = a.trip_day_id
         JOIN places p ON p.id = a.place_id AND p.trip_id = a.trip_id AND p.location IS NOT NULL
         WHERE a.trip_id = $1 AND a.deleted_at IS NULL
         UNION ALL
         SELECT c.id AS object_id, 'checkin' AS source, c.type::text AS type, c.title,
                c.trip_day_id, p.id AS place_id, p.name AS place_name, p.source AS place_source,
                c.occurred_on::text AS occurred_on, c.occurred_time_local::text AS time_local,
                c.occurred_at, ST_Y(p.location::geometry) AS latitude, ST_X(p.location::geometry) AS longitude,
                NULL::integer AS sort_order, c.occurred_at::text AS start_time, c.id AS stable_id
         FROM checkins c
         JOIN places p ON p.id = c.place_id AND p.trip_id = c.trip_id AND p.location IS NOT NULL
         WHERE c.trip_id = $1 AND c.status = 'published' AND c.deleted_at IS NULL
       ) markers
       ORDER BY occurred_on, sort_order NULLS LAST, start_time NULLS LAST, stable_id`,
      [tripId],
    );
    return result.rows.map((row) => ({
      id: `${row.source}:${row.object_id}`,
      objectId: row.object_id,
      source: row.source,
      type: row.type,
      title: row.title,
      tripDayId: row.trip_day_id,
      placeId: row.place_id,
      placeName: row.place_name,
      placeSource: row.place_source,
      occurredOn: row.occurred_on,
      timeLocal: row.time_local,
      occurredAt: row.occurred_at?.toISOString() ?? null,
      coordinateSystem: 'WGS84',
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
    }));
  }
}
