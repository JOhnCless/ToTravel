import type { Pool } from 'pg';

import { DomainError } from '../errors.js';
import type {
  TimelineEntryRecord,
  TimelineListFilter,
  TimelineRecordPage,
  TimelineRepository,
  TimelineSource,
} from './types.js';

interface TimelineRow {
  trip_id: string;
  object_id: string;
  source: TimelineSource;
  trip_day_id: string | null;
  activity_id: string | null;
  type: 'food' | 'attraction' | null;
  title: string;
  note: string | null;
  rating: number | null;
  place_id: string | null;
  place_name: string | null;
  place_address: string | null;
  place_source: 'tencent' | 'manual' | null;
  occurred_on: string;
  time_local: string | null;
  start_time: string | null;
  end_time: string | null;
  sort_order: number | null;
  occurred_timezone: string | null;
  occurred_at: string | null;
  cover_object_key: string | null;
}

function toTimelineRecord(row: TimelineRow): TimelineEntryRecord {
  return {
    tripId: row.trip_id,
    objectId: row.object_id,
    source: row.source,
    tripDayId: row.trip_day_id,
    activityId: row.activity_id,
    type: row.type,
    title: row.title,
    note: row.note,
    rating: row.rating,
    placeId: row.place_id,
    placeName: row.place_name,
    placeAddress: row.place_address,
    placeSource: row.place_source,
    occurredOn: row.occurred_on,
    timeLocal: row.time_local,
    startTime: row.start_time,
    endTime: row.end_time,
    sortOrder: row.sort_order,
    occurredTimezone: row.occurred_timezone,
    occurredAt: row.occurred_at,
    coverObjectKey: row.cover_object_key,
  };
}

export class PostgresTimelineRepository implements TimelineRepository {
  constructor(private readonly pool: Pool) {}

  async listTimeline(
    userId: string,
    tripId: string,
    filter: TimelineListFilter,
  ): Promise<TimelineRecordPage> {
    const accessible = await this.pool.query(
      `SELECT t.id FROM trips t
       JOIN memberships m ON m.trip_id = t.id AND m.active
       WHERE t.id = $1 AND m.user_id = $2 AND t.deleted_at IS NULL`,
      [tripId, userId],
    );
    if (!accessible.rowCount) {
      throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);
    }

    const values: unknown[] = [userId, tripId];
    let fromFilter = '';
    let toFilter = '';
    if (filter.from !== undefined) {
      values.push(filter.from);
      fromFilter = `$${values.length}::date`;
    }
    if (filter.to !== undefined) {
      values.push(filter.to);
      toFilter = `$${values.length}::date`;
    }
    const activityDateFilters = `${fromFilter ? ` AND d.trip_date >= ${fromFilter}` : ''}${
      toFilter ? ` AND d.trip_date <= ${toFilter}` : ''
    }`;
    const checkinDateFilters = `${fromFilter ? ` AND c.occurred_on >= ${fromFilter}` : ''}${
      toFilter ? ` AND c.occurred_on <= ${toFilter}` : ''
    }`;

    let cursorFilter = '';
    if (filter.cursor) {
      const cursor = filter.cursor;
      values.push(
        cursor.occurredOn,
        cursor.timeLocal === null ? 1 : 0,
        cursor.timeLocal ?? '00:00:00',
        cursor.source === 'activity' ? 0 : 1,
        cursor.sortOrder === null ? 1 : 0,
        cursor.sortOrder ?? 0,
        cursor.objectId,
      );
      const offset = values.length - 6;
      cursorFilter = ` AND (
        entries.occurred_on,
        CASE WHEN entries.time_local IS NULL THEN 1 ELSE 0 END,
        COALESCE(entries.time_local, '00:00:00'::time),
        entries.source_rank,
        CASE WHEN entries.sort_order IS NULL THEN 1 ELSE 0 END,
        COALESCE(entries.sort_order, 0),
        entries.object_id
      ) > ROW(
        $${offset}::date, $${offset + 1}::integer, $${offset + 2}::time,
        $${offset + 3}::integer, $${offset + 4}::integer, $${offset + 5}::integer,
        $${offset + 6}::uuid
      )`;
    }
    values.push(filter.limit + 1);
    const result = await this.pool.query<TimelineRow>(
      `SELECT entries.trip_id, entries.object_id, entries.source, entries.trip_day_id,
              entries.activity_id, entries.type, entries.title, entries.note, entries.rating,
              entries.place_id, entries.place_name, entries.place_address, entries.place_source,
              entries.occurred_on::text AS occurred_on, entries.time_local::text AS time_local,
              entries.start_time::text AS start_time, entries.end_time::text AS end_time,
              entries.sort_order, entries.occurred_timezone, entries.occurred_at,
              entries.cover_object_key
       FROM (
         SELECT a.trip_id, a.id AS object_id, 'activity' AS source, 0 AS source_rank,
                a.trip_day_id, NULL::uuid AS activity_id, NULL::text AS type,
                a.title, a.note, NULL::integer AS rating,
                p.id AS place_id, p.name AS place_name, p.address AS place_address,
                p.source AS place_source, d.trip_date AS occurred_on,
                a.start_time AS time_local, a.start_time, a.end_time, a.sort_order,
                NULL::text AS occurred_timezone, NULL::text AS occurred_at,
                NULL::text AS cover_object_key
         FROM activities a
         JOIN trip_days d ON d.id = a.trip_day_id AND d.trip_id = a.trip_id
         LEFT JOIN places p ON p.id = a.place_id AND p.trip_id = a.trip_id
         WHERE a.trip_id = $2 AND a.deleted_at IS NULL${activityDateFilters}
         UNION ALL
         SELECT c.trip_id, c.id AS object_id, 'checkin' AS source, 1 AS source_rank,
                linked_day.id AS trip_day_id, linked_activity.id AS activity_id,
                c.type::text AS type, c.title, c.note, c.rating,
                p.id AS place_id, p.name AS place_name, p.address AS place_address,
                p.source AS place_source, c.occurred_on, c.occurred_time_local AS time_local,
                NULL::time AS start_time, NULL::time AS end_time, NULL::integer AS sort_order,
                c.occurred_timezone,
                to_char(c.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
                cover.object_key AS cover_object_key
         FROM checkins c
         JOIN places p ON p.id = c.place_id AND p.trip_id = c.trip_id
         LEFT JOIN trip_days linked_day
           ON linked_day.id = c.trip_day_id AND linked_day.trip_id = c.trip_id
         LEFT JOIN activities linked_activity
           ON linked_activity.id = c.activity_id AND linked_activity.trip_id = c.trip_id
         LEFT JOIN LATERAL (
           SELECT cp.object_key FROM checkin_photos cp
           WHERE cp.checkin_id = c.id AND cp.deleted_at IS NULL AND cp.status = 'uploaded'
           ORDER BY cp.sort_order ASC, cp.id ASC
           LIMIT 1
         ) cover ON TRUE
         WHERE c.trip_id = $2 AND c.status = 'published' AND c.deleted_at IS NULL${checkinDateFilters}
       ) entries
       JOIN trips t ON t.id = entries.trip_id AND t.deleted_at IS NULL
       JOIN memberships m ON m.trip_id = t.id AND m.active AND m.user_id = $1
       WHERE TRUE${cursorFilter}
       ORDER BY entries.occurred_on ASC,
                CASE WHEN entries.time_local IS NULL THEN 1 ELSE 0 END ASC,
                COALESCE(entries.time_local, '00:00:00'::time) ASC,
                entries.source_rank ASC,
                CASE WHEN entries.sort_order IS NULL THEN 1 ELSE 0 END ASC,
                COALESCE(entries.sort_order, 0) ASC,
                entries.object_id ASC
       LIMIT $${values.length}`,
      values,
    );
    return {
      records: result.rows.slice(0, filter.limit).map(toTimelineRecord),
      hasMore: result.rows.length > filter.limit,
    };
  }
}
