import type { Pool, PoolClient } from 'pg';

import { lockActiveUser } from '../auth/postgres-user-locks.js';
import { listTripDates, type TripInput } from './domain.js';
import type {
  Activity,
  ArchiveTripRecordResult,
  DeleteTripRecordResult,
  RestoreTripRecordResult,
  TripDay,
  TripListFilter,
  TripRecord,
  TripRecordPage,
  TripRepository,
  UpdateTripRecordResult,
} from './types.js';

interface TripRow {
  id: string;
  name: string;
  destination_name: string;
  start_date: string;
  end_date: string;
  archived_at: Date | string | null;
  created_by: string;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
}

interface TripDayRow {
  day_id: string;
  trip_date: string;
  day_out_of_range: boolean;
  activity_id: string | null;
  activity_trip_id: string | null;
  title: string | null;
  note: string | null;
  place_id: string | null;
  start_time: string | null;
  end_time: string | null;
  sort_order: number | null;
  activity_version: number | null;
  activity_created_by: string | null;
  activity_updated_by: string | null;
  activity_created_at: Date | string | null;
  activity_updated_at: Date | string | null;
}

function isoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toTripRecord(row: TripRow): TripRecord {
  return {
    id: row.id,
    name: row.name,
    destinationName: row.destination_name,
    startDate: row.start_date,
    endDate: row.end_date,
    archivedAt: row.archived_at ? isoString(row.archived_at) : null,
    createdBy: row.created_by,
    version: row.version,
    createdAt: isoString(row.created_at),
    updatedAt: isoString(row.updated_at),
  };
}

async function inTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function tripSummary(trip: TripRecord): Record<string, unknown> {
  return {
    name: trip.name,
    destinationName: trip.destinationName,
    startDate: trip.startDate,
    endDate: trip.endDate,
    archivedAt: trip.archivedAt,
    version: trip.version,
  };
}

async function auditTrip(
  client: PoolClient,
  actorId: string,
  action: 'create' | 'update' | 'archive' | 'unarchive' | 'delete' | 'restore',
  trip: TripRecord,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  requestId?: string,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events (
       trip_id, actor_user_id, actor_display, action, object_type, object_id,
       before, after, request_id
     )
     SELECT $1, $2, jsonb_build_object('nickname', nickname, 'avatarUrl', avatar_url),
            $3, 'trip', $1, $4::jsonb, $5::jsonb, $6
     FROM users WHERE id = $2`,
    [
      trip.id,
      actorId,
      action,
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null,
      requestId ?? null,
    ],
  );
}

export class PostgresTripRepository implements TripRepository {
  constructor(private readonly pool: Pool) {}

  async createTrip(ownerId: string, input: TripInput, requestId?: string): Promise<TripRecord> {
    return inTransaction(this.pool, async (client) => {
      await lockActiveUser(client, ownerId);
      const created = await client.query<TripRow>(
        `INSERT INTO trips (name, destination_name, start_date, end_date, created_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, destination_name, start_date::text AS start_date,
                   end_date::text AS end_date, archived_at, created_by, version,
                   created_at, updated_at`,
        [input.name, input.destinationName, input.startDate, input.endDate, ownerId],
      );
      const trip = created.rows[0];
      await client.query(
        `INSERT INTO memberships (trip_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [trip.id, ownerId],
      );
      await client.query(
        `INSERT INTO trip_days (trip_id, trip_date)
         SELECT $1, day FROM unnest($2::date[]) AS days(day)`,
        [trip.id, listTripDates(input.startDate, input.endDate)],
      );
      const record = toTripRecord(trip);
      await auditTrip(client, ownerId, 'create', record, null, tripSummary(record), requestId);
      return record;
    });
  }

  async listTrips(userId: string, filter: TripListFilter): Promise<TripRecordPage> {
    const direction = filter.section === 'active' ? 'ASC' : 'DESC';
    const values: unknown[] = [userId];
    let visibilityFilter = 't.deleted_at IS NULL';
    let sectionFilter = 't.archived_at IS NOT NULL';
    if (filter.section === 'trash') {
      visibilityFilter = `t.deleted_at IS NOT NULL AND t.purge_after > now()`;
      sectionFilter = `m.role = 'owner'`;
    } else if (filter.section !== 'archived') {
      values.push(filter.currentDate);
      sectionFilter =
        filter.section === 'active'
          ? 't.archived_at IS NULL AND t.end_date >= $2'
          : 't.archived_at IS NULL AND t.end_date < $2';
    }
    let cursorFilter = '';
    if (filter.cursor) {
      values.push(filter.cursor.startDate, filter.cursor.id);
      const startDateParameter = values.length - 1;
      const idParameter = values.length;
      const operator = direction === 'ASC' ? '>' : '<';
      cursorFilter = ` AND (
        t.start_date ${operator} $${startDateParameter}
        OR (t.start_date = $${startDateParameter} AND t.id ${operator} $${idParameter})
      )`;
    }
    values.push(filter.limit + 1);
    const result = await this.pool.query<TripRow>(
      `SELECT t.id, t.name, t.destination_name,
              t.start_date::text AS start_date, t.end_date::text AS end_date,
              t.archived_at, t.created_by, t.version, t.created_at, t.updated_at
       FROM trips t
       JOIN memberships m ON m.trip_id = t.id
       WHERE m.user_id = $1 AND m.active AND ${visibilityFilter}
         AND ${sectionFilter}${cursorFilter}
       ORDER BY t.start_date ${direction}, t.id ${direction}
       LIMIT $${values.length}`,
      values,
    );
    return {
      records: result.rows.slice(0, filter.limit).map(toTripRecord),
      hasMore: result.rows.length > filter.limit,
    };
  }

  async listTripDays(userId: string, tripId: string): Promise<TripDay[] | null> {
    const result = await this.pool.query<TripDayRow>(
      `SELECT d.id AS day_id, d.trip_date::text AS trip_date,
              (d.trip_date < t.start_date OR d.trip_date > t.end_date) AS day_out_of_range,
              a.id AS activity_id, a.trip_id AS activity_trip_id, a.title, a.note, a.place_id,
              a.start_time::text AS start_time, a.end_time::text AS end_time, a.sort_order,
              a.version AS activity_version, a.created_by AS activity_created_by,
              a.updated_by AS activity_updated_by,
              a.created_at AS activity_created_at, a.updated_at AS activity_updated_at
       FROM trips t
       JOIN memberships m ON m.trip_id = t.id
       JOIN trip_days d ON d.trip_id = t.id
       LEFT JOIN activities a ON a.trip_day_id = d.id AND a.deleted_at IS NULL
       WHERE m.user_id = $1 AND m.active AND t.id = $2 AND t.deleted_at IS NULL
       ORDER BY d.trip_date ASC, a.sort_order ASC, a.start_time ASC NULLS LAST, a.id ASC`,
      [userId, tripId],
    );
    if (result.rows.length === 0) {
      return null;
    }
    const days = new Map<string, TripDay>();
    for (const row of result.rows) {
      let day = days.get(row.day_id);
      if (!day) {
        day = {
          id: row.day_id,
          date: row.trip_date,
          outOfRange: row.day_out_of_range,
          activities: [],
        };
        days.set(day.id, day);
      }
      if (row.activity_id === null) {
        continue;
      }
      const activity: Activity = {
        id: row.activity_id,
        tripId: row.activity_trip_id!,
        tripDayId: row.day_id,
        title: row.title!,
        note: row.note,
        placeId: row.place_id,
        startTime: row.start_time,
        endTime: row.end_time,
        sortOrder: row.sort_order!,
        outOfRange: row.day_out_of_range,
        version: row.activity_version!,
        createdBy: row.activity_created_by!,
        updatedBy: row.activity_updated_by,
        createdAt: isoString(row.activity_created_at!),
        updatedAt: isoString(row.activity_updated_at!),
      };
      day.activities.push(activity);
    }
    return Array.from(days.values());
  }

  async updateTrip(
    userId: string,
    tripId: string,
    input: TripInput & { version: number },
    requestId?: string,
  ): Promise<UpdateTripRecordResult> {
    return inTransaction(this.pool, async (client) => {
      const existing = await client.query<TripRow>(
        `SELECT t.id, t.name, t.destination_name,
                t.start_date::text AS start_date, t.end_date::text AS end_date,
                t.archived_at, t.created_by, t.version, t.created_at, t.updated_at
         FROM trips t
         JOIN memberships m ON m.trip_id = t.id
         WHERE m.user_id = $1 AND m.active AND t.id = $2 AND t.deleted_at IS NULL
         FOR UPDATE OF t`,
        [userId, tripId],
      );
      const current = existing.rows[0];
      if (!current) {
        return { status: 'not_found' };
      }
      if (current.version !== input.version) {
        return { status: 'conflict', current: toTripRecord(current) };
      }
      const updated = await client.query<TripRow>(
        `UPDATE trips
         SET name = $2, destination_name = $3, start_date = $4, end_date = $5,
             version = version + 1, updated_at = now()
         WHERE id = $1
         RETURNING id, name, destination_name, start_date::text AS start_date,
                   end_date::text AS end_date, archived_at, created_by, version,
                   created_at, updated_at`,
        [tripId, input.name, input.destinationName, input.startDate, input.endDate],
      );
      await client.query(
        `INSERT INTO trip_days (trip_id, trip_date)
         SELECT $1, day FROM unnest($2::date[]) AS days(day)
         ON CONFLICT (trip_id, trip_date) DO NOTHING`,
        [tripId, listTripDates(input.startDate, input.endDate)],
      );
      const outOfRange = await client.query<{ trip_date: string }>(
        `SELECT trip_date::text AS trip_date FROM trip_days
         WHERE trip_id = $1 AND (trip_date < $2 OR trip_date > $3)
         ORDER BY trip_date`,
        [tripId, input.startDate, input.endDate],
      );
      const currentRecord = toTripRecord(current);
      const updatedRecord = toTripRecord(updated.rows[0]);
      await auditTrip(
        client,
        userId,
        'update',
        updatedRecord,
        tripSummary(currentRecord),
        tripSummary(updatedRecord),
        requestId,
      );
      return {
        status: 'updated',
        trip: updatedRecord,
        outOfRangeDays: outOfRange.rows.map((row) => row.trip_date),
      };
    });
  }

  async setArchived(
    userId: string,
    tripId: string,
    archived: boolean,
    version: number,
    requestId?: string,
  ): Promise<ArchiveTripRecordResult> {
    return inTransaction(this.pool, async (client) => {
      const existing = await client.query<TripRow & { role: string }>(
        `SELECT t.id, t.name, t.destination_name,
                t.start_date::text AS start_date, t.end_date::text AS end_date,
                t.archived_at, t.created_by, t.version, t.created_at, t.updated_at,
                m.role
         FROM trips t
         JOIN memberships m ON m.trip_id = t.id
         WHERE m.user_id = $1 AND m.active AND t.id = $2 AND t.deleted_at IS NULL
         FOR UPDATE OF t`,
        [userId, tripId],
      );
      const current = existing.rows[0];
      if (!current) {
        return { status: 'not_found' };
      }
      if (current.role !== 'owner') {
        return { status: 'forbidden' };
      }
      if (current.version !== version) {
        return { status: 'conflict', current: toTripRecord(current) };
      }
      if (Boolean(current.archived_at) === archived) {
        return { status: 'updated', trip: toTripRecord(current) };
      }
      const updated = await client.query<TripRow>(
        `UPDATE trips
         SET archived_at = CASE WHEN $3 THEN now() ELSE NULL END,
             archived_by = CASE WHEN $3 THEN $2::uuid ELSE NULL END,
             version = version + 1, updated_at = now()
         WHERE id = $1
         RETURNING id, name, destination_name, start_date::text AS start_date,
                   end_date::text AS end_date, archived_at, created_by, version,
                   created_at, updated_at`,
        [tripId, userId, archived],
      );
      const currentRecord = toTripRecord(current);
      const updatedRecord = toTripRecord(updated.rows[0]);
      await auditTrip(
        client,
        userId,
        archived ? 'archive' : 'unarchive',
        updatedRecord,
        tripSummary(currentRecord),
        tripSummary(updatedRecord),
        requestId,
      );
      return { status: 'updated', trip: updatedRecord };
    });
  }

  async deleteTrip(
    userId: string,
    tripId: string,
    version: number,
    requestId?: string,
  ): Promise<DeleteTripRecordResult> {
    return inTransaction(this.pool, async (client) => {
      const existing = await client.query<TripRow & { role: string }>(
        `SELECT t.id, t.name, t.destination_name,
                t.start_date::text AS start_date, t.end_date::text AS end_date,
                t.archived_at, t.created_by, t.version, t.created_at, t.updated_at,
                m.role
         FROM trips t
         JOIN memberships m ON m.trip_id = t.id
         WHERE m.user_id = $1 AND m.active AND t.id = $2 AND t.deleted_at IS NULL
         FOR UPDATE OF t`,
        [userId, tripId],
      );
      const current = existing.rows[0];
      if (!current) {
        return { status: 'not_found' };
      }
      if (current.role !== 'owner') {
        return { status: 'forbidden' };
      }
      if (current.version !== version) {
        return { status: 'conflict', current: toTripRecord(current) };
      }
      await client.query(
        `UPDATE trips
         SET deleted_at = now(), deleted_by = $2,
             purge_after = now() + interval '30 days',
             version = version + 1, updated_at = now()
         WHERE id = $1`,
        [tripId, userId],
      );
      await client.query(
        `UPDATE activities a
         SET deleted_at = t.deleted_at, deleted_by = t.deleted_by,
             purge_after = t.purge_after, deleted_with_trip_at = t.deleted_at,
             version = a.version + 1, updated_at = now()
         FROM trips t
         WHERE t.id = $1 AND a.trip_id = t.id AND a.deleted_at IS NULL`,
        [tripId],
      );
      await client.query(
        `UPDATE checkins c
         SET deleted_at = t.deleted_at, deleted_by = t.deleted_by,
             purge_after = t.purge_after, deleted_with_trip_at = t.deleted_at,
             version = c.version + 1, updated_at = now()
         FROM trips t
         WHERE t.id = $1 AND c.trip_id = t.id AND c.deleted_at IS NULL`,
        [tripId],
      );
      await client.query(
        `UPDATE checkin_photos p
         SET deleted_at = c.deleted_at, deleted_by = c.deleted_by,
             purge_after = c.purge_after, deleted_with_checkin_at = c.deleted_at,
             updated_at = now()
         FROM checkins c
         WHERE c.trip_id = $1 AND p.checkin_id = c.id
           AND c.deleted_with_trip_at = c.deleted_at AND p.deleted_at IS NULL`,
        [tripId],
      );
      const currentRecord = toTripRecord(current);
      await auditTrip(
        client,
        userId,
        'delete',
        currentRecord,
        tripSummary(currentRecord),
        { deleted: true },
        requestId,
      );
      return { status: 'deleted' };
    });
  }

  async restoreTrip(
    userId: string,
    tripId: string,
    requestId?: string,
  ): Promise<RestoreTripRecordResult> {
    return inTransaction(this.pool, async (client) => {
      const existing = await client.query<
        TripRow & {
          role: string;
          deleted_at: Date | string | null;
          purge_after: Date | string | null;
          expired: boolean;
        }
      >(
        `SELECT t.id, t.name, t.destination_name,
                t.start_date::text AS start_date, t.end_date::text AS end_date,
                t.archived_at, t.created_by, t.version, t.created_at, t.updated_at,
                t.deleted_at, t.purge_after, m.role,
                (t.purge_after IS NULL OR t.purge_after <= clock_timestamp()) AS expired
         FROM trips t
         JOIN memberships m ON m.trip_id = t.id
         WHERE m.user_id = $1 AND m.active AND t.id = $2
         FOR UPDATE OF t`,
        [userId, tripId],
      );
      const current = existing.rows[0];
      if (!current) {
        return { status: 'not_found' };
      }
      if (current.role !== 'owner') {
        return { status: 'forbidden' };
      }
      if (!current.deleted_at) {
        return { status: 'updated', trip: toTripRecord(current) };
      }
      if (current.expired) {
        return { status: 'not_found' };
      }
      await client.query(
        `UPDATE activities a
         SET deleted_at = NULL, deleted_by = NULL, purge_after = NULL,
             deleted_with_trip_at = NULL, version = a.version + 1, updated_at = now()
         FROM trips t
         WHERE t.id = $1 AND a.trip_id = t.id
           AND a.deleted_at = t.deleted_at AND a.deleted_with_trip_at = t.deleted_at
           AND a.purge_after > clock_timestamp()`,
        [tripId],
      );
      await client.query(
        `UPDATE checkins c
         SET deleted_at = NULL, deleted_by = NULL, purge_after = NULL,
             deleted_with_trip_at = NULL, version = c.version + 1, updated_at = now()
         FROM trips t
         WHERE t.id = $1 AND c.trip_id = t.id
           AND c.deleted_at = t.deleted_at AND c.deleted_with_trip_at = t.deleted_at
           AND c.purge_after > clock_timestamp()`,
        [tripId],
      );
      await client.query(
        `UPDATE checkin_photos p
         SET deleted_at = NULL, deleted_by = NULL, purge_after = NULL,
             deleted_with_checkin_at = NULL, updated_at = now()
         FROM checkins c, trips t
         WHERE t.id = $1 AND c.trip_id = t.id AND p.checkin_id = c.id
           AND c.deleted_at IS NULL AND c.deleted_with_trip_at IS NULL
           AND p.deleted_at = t.deleted_at AND p.deleted_with_checkin_at = t.deleted_at
           AND p.purge_after > clock_timestamp()`,
        [tripId],
      );
      const updated = await client.query<TripRow>(
        `UPDATE trips
         SET deleted_at = NULL, deleted_by = NULL, purge_after = NULL,
             version = version + 1, updated_at = now()
         WHERE id = $1 AND deleted_at IS NOT NULL AND purge_after > clock_timestamp()
         RETURNING id, name, destination_name, start_date::text AS start_date,
                   end_date::text AS end_date, archived_at, created_by, version,
                   created_at, updated_at`,
        [tripId],
      );
      if (!updated.rows[0]) return { status: 'not_found' };
      const updatedRecord = toTripRecord(updated.rows[0]);
      const currentRecord = toTripRecord(current);
      await auditTrip(
        client,
        userId,
        'restore',
        updatedRecord,
        { ...tripSummary(currentRecord), deleted: true },
        tripSummary(updatedRecord),
        requestId,
      );
      return { status: 'updated', trip: updatedRecord };
    });
  }

  async findTripById(userId: string, tripId: string): Promise<TripRecord | null> {
    const result = await this.pool.query<TripRow>(
      `SELECT t.id, t.name, t.destination_name,
              t.start_date::text AS start_date, t.end_date::text AS end_date,
              t.archived_at, t.created_by, t.version, t.created_at, t.updated_at
       FROM trips t
       JOIN memberships m ON m.trip_id = t.id
       WHERE m.user_id = $1 AND m.active AND t.id = $2 AND t.deleted_at IS NULL`,
      [userId, tripId],
    );
    return result.rows[0] ? toTripRecord(result.rows[0]) : null;
  }
}
