import type { Pool } from 'pg';

import type { StatsDateRange, StatsRepository, TripStats } from './types.js';

interface StatsRow {
  days: number;
  cities: string | number;
  places: string | number;
  checkins: string | number;
  photos: string | number;
  food_checkins: string | number;
}

export class PostgresStatsRepository implements StatsRepository {
  constructor(private readonly pool: Pool) {}

  async getStats(userId: string, tripId: string, range: StatsDateRange): Promise<TripStats | null> {
    const result = await this.pool.query<StatsRow>(
      `WITH accessible_trip AS (
         SELECT t.id, (t.end_date - t.start_date + 1)::integer AS days
         FROM trips t
         JOIN memberships m ON m.trip_id = t.id AND m.user_id = $2 AND m.active
         WHERE t.id = $1 AND t.deleted_at IS NULL
       ),
       activity_places AS (
         SELECT p.id AS place_id, p.city
         FROM accessible_trip t
         JOIN activities a ON a.trip_id = t.id AND a.deleted_at IS NULL
         JOIN trip_days d ON d.id = a.trip_day_id AND d.trip_id = t.id
         JOIN places p ON p.id = a.place_id AND p.trip_id = t.id
         WHERE ($3::date IS NULL OR d.trip_date >= $3::date)
           AND ($4::date IS NULL OR d.trip_date <= $4::date)
       ),
       published_checkins AS (
         SELECT c.id, c.type, p.id AS place_id, p.city
         FROM accessible_trip t
         JOIN checkins c
           ON c.trip_id = t.id AND c.status = 'published' AND c.deleted_at IS NULL
         JOIN places p ON p.id = c.place_id AND p.trip_id = t.id
         WHERE ($3::date IS NULL OR c.occurred_on >= $3::date)
           AND ($4::date IS NULL OR c.occurred_on <= $4::date)
       ),
       counted_places AS (
         SELECT place_id, city FROM activity_places
         UNION ALL
         SELECT place_id, city FROM published_checkins
       ),
       counted_photos AS (
         SELECT cp.id
         FROM published_checkins c
         JOIN checkin_photos cp
           ON cp.checkin_id = c.id AND cp.status = 'uploaded' AND cp.deleted_at IS NULL
       )
       SELECT t.days,
              (SELECT count(DISTINCT lower(btrim(normalize(city, NFKC))))
                 FROM counted_places
                WHERE city IS NOT NULL AND btrim(normalize(city, NFKC)) <> '') AS cities,
              (SELECT count(DISTINCT place_id) FROM counted_places) AS places,
              (SELECT count(*) FROM published_checkins) AS checkins,
              (SELECT count(*) FROM counted_photos) AS photos,
              (SELECT count(*) FROM published_checkins WHERE type = 'food') AS food_checkins
       FROM accessible_trip t`,
      [tripId, userId, range.from ?? null, range.to ?? null],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      days: Number(row.days),
      cities: Number(row.cities),
      places: Number(row.places),
      checkins: Number(row.checkins),
      photos: Number(row.photos),
      foodCheckins: Number(row.food_checkins),
    };
  }
}
