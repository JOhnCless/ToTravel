import type { Pool, PoolClient } from 'pg';

import { DomainError } from '../errors.js';
import type {
  TrashItem,
  TrashListFilter,
  TrashListResult,
  TrashObjectType,
  TrashRepository,
  TrashRestoreResult,
  TrashTripEntry,
} from './types.js';

interface TripRow {
  id: string;
  role: string;
  name: string;
  destination_name: string;
  start_date: string;
  end_date: string;
  deleted_at: Date | string | null;
  purge_after: Date | string | null;
  deleted_by: string | null;
  deleted_by_nickname: string | null;
  deleted_by_avatar_url: string | null;
  expired: boolean;
}

interface TrashRow {
  object_type: TrashObjectType;
  object_id: string;
  trip_id: string;
  title: string;
  trip_day_id: string | null;
  activity_id: string | null;
  checkin_type: 'food' | 'attraction' | null;
  status: 'draft' | 'published' | null;
  deleted_at: Date | string;
  purge_after: Date | string;
  deleted_by: string | null;
  deleted_by_nickname: string | null;
  deleted_by_avatar_url: string | null;
}

interface ActivityRow {
  id: string;
  trip_id: string;
  trip_day_id: string;
  title: string;
  note: string | null;
  place_id: string | null;
  start_time: string | null;
  end_time: string | null;
  sort_order: number;
  version: number;
  deleted_at: Date | string | null;
  deleted_with_trip_at: Date | string | null;
  purge_after: Date | string | null;
}

interface CheckinRow {
  id: string;
  trip_id: string;
  trip_day_id: string | null;
  activity_id: string | null;
  type: 'food' | 'attraction';
  status: 'draft' | 'published';
  title: string;
  note: string | null;
  rating: number | null;
  place_id: string;
  occurred_on: string;
  occurred_time_local: string;
  occurred_timezone: string;
  occurred_at: Date | string;
  version: number;
  deleted_at: Date | string | null;
  deleted_with_trip_at: Date | string | null;
  purge_after: Date | string | null;
}

function isoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function deletedBy(row: {
  deleted_by: string | null;
  deleted_by_nickname: string | null;
  deleted_by_avatar_url: string | null;
}) {
  if (!row.deleted_by) return null;
  return {
    id: row.deleted_by,
    nickname: row.deleted_by_nickname ?? '已注销用户',
    avatarUrl: row.deleted_by_avatar_url,
  };
}

function toTrashItem(row: TrashRow): TrashItem {
  return {
    objectType: row.object_type,
    objectId: row.object_id,
    tripId: row.trip_id,
    title: row.title,
    tripDayId: row.trip_day_id,
    activityId: row.activity_id,
    checkinType: row.checkin_type,
    status: row.status,
    deletedAt: isoString(row.deleted_at),
    deletedBy: deletedBy(row),
    purgeAfter: isoString(row.purge_after),
  };
}

async function transaction<T>(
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

async function lockActiveParent(client: PoolClient, userId: string, tripId: string): Promise<void> {
  const parent = await client.query<{
    id: string;
    role: string;
    deleted_at: Date | string | null;
    purge_after: Date | string | null;
  }>(
    `SELECT t.id, m.role, t.deleted_at, t.purge_after
     FROM trips t
     JOIN memberships m ON m.trip_id = t.id AND m.active
     WHERE t.id = $1 AND m.user_id = $2
     FOR UPDATE OF t`,
    [tripId, userId],
  );
  const row = parent.rows[0];
  if (!row) throw new DomainError('NOT_FOUND', '回收站内容不存在或不可见', 404);
  if (row.role !== 'owner') {
    throw new DomainError('FORBIDDEN', '只有旅行所有者可以恢复回收站内容', 403);
  }
  if (row.deleted_at) {
    throw new DomainError('NOT_FOUND', '请先恢复父旅行，再处理其中独立删除的内容', 404);
  }
}

async function auditRestore(
  client: PoolClient,
  userId: string,
  objectType: TrashObjectType,
  objectId: string,
  tripId: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  requestId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events (
       trip_id, actor_user_id, actor_display, action, object_type, object_id,
       before, after, request_id
     )
     SELECT $1, $2, jsonb_build_object('nickname', nickname, 'avatarUrl', avatar_url),
            'restore', $3, $4, $5::jsonb, $6::jsonb, $7
     FROM users WHERE id = $2`,
    [
      tripId,
      userId,
      objectType,
      objectId,
      JSON.stringify(before),
      JSON.stringify(after),
      requestId,
    ],
  );
}

function activitySummary(row: ActivityRow): Record<string, unknown> {
  return {
    tripDayId: row.trip_day_id,
    title: row.title,
    note: row.note,
    placeId: row.place_id,
    startTime: row.start_time,
    endTime: row.end_time,
    sortOrder: row.sort_order,
    version: row.version,
  };
}

function checkinSummary(
  row: CheckinRow,
  companionMembershipIds: string[],
  photoCount: number,
): Record<string, unknown> {
  return {
    tripDayId: row.trip_day_id,
    activityId: row.activity_id,
    type: row.type,
    status: row.status,
    title: row.title,
    note: row.note,
    rating: row.rating,
    placeId: row.place_id,
    occurredOn: row.occurred_on,
    occurredTimeLocal: row.occurred_time_local,
    occurredTimezone: row.occurred_timezone,
    occurredAt: isoString(row.occurred_at),
    companionMembershipIds,
    photoCount,
    version: row.version,
  };
}

export class PostgresTrashRepository implements TrashRepository {
  constructor(private readonly pool: Pool) {}

  async listTrash(
    userId: string,
    tripId: string,
    filter: TrashListFilter,
  ): Promise<TrashListResult> {
    return transaction(this.pool, async (client) => {
      const parent = await client.query<TripRow>(
        `SELECT t.id, m.role, t.name, t.destination_name,
              t.start_date::text AS start_date, t.end_date::text AS end_date,
              t.deleted_at, t.purge_after, t.deleted_by,
              u.nickname AS deleted_by_nickname, u.avatar_url AS deleted_by_avatar_url,
              (t.purge_after IS NULL OR t.purge_after <= now()) AS expired
       FROM trips t
       JOIN memberships m ON m.trip_id = t.id AND m.active
       LEFT JOIN users u ON u.id = t.deleted_by
       WHERE t.id = $1 AND m.user_id = $2
       FOR UPDATE OF t`,
        [tripId, userId],
      );
      const trip = parent.rows[0];
      if (!trip) throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);
      if (trip.role !== 'owner') {
        throw new DomainError('FORBIDDEN', '只有旅行所有者可以查看回收站', 403);
      }
      if (trip.deleted_at) {
        if (trip.expired) {
          throw new DomainError('NOT_FOUND', '旅行不存在或已超过恢复期限', 404);
        }
        const entry: TrashTripEntry = {
          objectType: 'trip',
          objectId: trip.id,
          name: trip.name,
          destinationName: trip.destination_name,
          startDate: trip.start_date,
          endDate: trip.end_date,
          deletedAt: isoString(trip.deleted_at),
          deletedBy: deletedBy(trip),
          purgeAfter: isoString(trip.purge_after!),
        };
        return { trip: entry, records: [], hasMore: false };
      }

      const values: unknown[] = [tripId, filter.objectType || null];
      let cursorFilter = '';
      if (filter.cursor) {
        values.push(filter.cursor.deletedAt, filter.cursor.id);
        cursorFilter = `WHERE deleted_at < $3::timestamptz
        OR (deleted_at = $3::timestamptz AND object_id < $4::uuid)`;
      }
      values.push(filter.limit + 1);
      const result = await client.query<TrashRow>(
        `SELECT * FROM (
         SELECT 'activity'::text AS object_type, a.id AS object_id, a.trip_id, a.title,
                a.trip_day_id, NULL::uuid AS activity_id, NULL::text AS checkin_type,
                NULL::text AS status, a.deleted_at, a.purge_after, a.deleted_by,
                u.nickname AS deleted_by_nickname, u.avatar_url AS deleted_by_avatar_url
         FROM activities a
         LEFT JOIN users u ON u.id = a.deleted_by
         WHERE a.trip_id = $1 AND a.deleted_at IS NOT NULL AND a.purge_after > now()
           AND ($2::text IS NULL OR $2::text = 'activity')
         UNION ALL
         SELECT 'checkin'::text AS object_type, c.id AS object_id, c.trip_id, c.title,
                c.trip_day_id, c.activity_id, c.type::text AS checkin_type,
                c.status::text AS status, c.deleted_at, c.purge_after, c.deleted_by,
                u.nickname AS deleted_by_nickname, u.avatar_url AS deleted_by_avatar_url
         FROM checkins c
         LEFT JOIN users u ON u.id = c.deleted_by
         WHERE c.trip_id = $1 AND c.deleted_at IS NOT NULL AND c.purge_after > now()
           AND ($2::text IS NULL OR $2::text = 'checkin')
       ) entries
       ${cursorFilter}
       ORDER BY deleted_at DESC, object_id DESC
       LIMIT $${values.length}`,
        values,
      );
      return {
        trip: null,
        records: result.rows.slice(0, filter.limit).map(toTrashItem),
        hasMore: result.rows.length > filter.limit,
      };
    });
  }

  restore(
    userId: string,
    objectType: TrashObjectType,
    objectId: string,
    requestId: string,
  ): Promise<TrashRestoreResult> {
    return transaction(this.pool, async (client) => {
      const table = objectType === 'activity' ? 'activities' : 'checkins';
      const located = await client.query<{ trip_id: string }>(
        `SELECT trip_id FROM ${table} WHERE id = $1`,
        [objectId],
      );
      const tripId = located.rows[0]?.trip_id;
      if (!tripId) throw new DomainError('NOT_FOUND', '回收站内容不存在或不可见', 404);
      await lockActiveParent(client, userId, tripId);
      if (objectType === 'activity') {
        return this.restoreActivity(client, userId, objectId, requestId);
      }
      return this.restoreCheckin(client, userId, objectId, requestId);
    });
  }

  private async restoreActivity(
    client: PoolClient,
    userId: string,
    activityId: string,
    requestId: string,
  ): Promise<TrashRestoreResult> {
    const locked = await client.query<ActivityRow>(
      `SELECT id, trip_id, trip_day_id, title, note, place_id,
              start_time::text AS start_time, end_time::text AS end_time,
              sort_order, version, deleted_at, deleted_with_trip_at, purge_after,
              (purge_after IS NULL OR purge_after <= clock_timestamp()) AS expired
       FROM activities WHERE id = $1 FOR UPDATE`,
      [activityId],
    );
    const activity = locked.rows[0] as (ActivityRow & { expired?: boolean }) | undefined;
    if (!activity) throw new DomainError('NOT_FOUND', '活动不存在或不可见', 404);
    if (!activity.deleted_at) {
      return {
        objectType: 'activity',
        objectId: activity.id,
        tripId: activity.trip_id,
        version: activity.version,
      };
    }
    if (activity.deleted_with_trip_at || activity.expired) {
      throw new DomainError('NOT_FOUND', '活动不存在、已随父旅行删除或已超过恢复期限', 404);
    }
    const before = { ...activitySummary(activity), deleted: true };
    const updated = await client.query<{ version: number }>(
      `UPDATE activities
       SET deleted_at = NULL, deleted_by = NULL, purge_after = NULL,
           deleted_with_trip_at = NULL, version = version + 1,
           updated_at = now(), updated_by = $2
       WHERE id = $1 AND deleted_at IS NOT NULL AND purge_after > clock_timestamp()
       RETURNING version`,
      [activityId, userId],
    );
    if (!updated.rows[0]) throw new DomainError('NOT_FOUND', '活动已超过恢复期限', 404);
    const after = { ...activitySummary(activity), version: updated.rows[0].version };
    await auditRestore(
      client,
      userId,
      'activity',
      activity.id,
      activity.trip_id,
      before,
      after,
      requestId,
    );
    return {
      objectType: 'activity',
      objectId: activity.id,
      tripId: activity.trip_id,
      version: updated.rows[0].version,
    };
  }

  private async restoreCheckin(
    client: PoolClient,
    userId: string,
    checkinId: string,
    requestId: string,
  ): Promise<TrashRestoreResult> {
    const locked = await client.query<CheckinRow>(
      `SELECT id, trip_id, trip_day_id, activity_id, type, status, title, note, rating,
              place_id, occurred_on::text AS occurred_on,
              to_char(occurred_time_local, 'HH24:MI') AS occurred_time_local,
              occurred_timezone, occurred_at, version, deleted_at, deleted_with_trip_at,
              purge_after, (purge_after IS NULL OR purge_after <= clock_timestamp()) AS expired
       FROM checkins WHERE id = $1 FOR UPDATE`,
      [checkinId],
    );
    const checkin = locked.rows[0] as (CheckinRow & { expired?: boolean }) | undefined;
    if (!checkin) throw new DomainError('NOT_FOUND', '打卡不存在或不可见', 404);
    if (!checkin.deleted_at) {
      return {
        objectType: 'checkin',
        objectId: checkin.id,
        tripId: checkin.trip_id,
        version: checkin.version,
      };
    }
    if (checkin.deleted_with_trip_at || checkin.expired) {
      throw new DomainError('NOT_FOUND', '打卡不存在、已随父旅行删除或已超过恢复期限', 404);
    }
    const companions = await client.query<{ membership_id: string }>(
      `SELECT membership_id FROM checkin_companions WHERE checkin_id = $1 ORDER BY membership_id`,
      [checkinId],
    );
    const companionIds = companions.rows.map((row) => row.membership_id);
    const oldPhotoCount = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM checkin_photos
       WHERE checkin_id = $1 AND deleted_at IS NULL AND status <> 'purged'`,
      [checkinId],
    );
    const before = {
      ...checkinSummary(checkin, companionIds, oldPhotoCount.rows[0].count),
      deleted: true,
    };
    const restored = await client.query<{ version: number }>(
      `UPDATE checkins
       SET deleted_at = NULL, deleted_by = NULL, purge_after = NULL,
           deleted_with_trip_at = NULL, version = version + 1,
           updated_at = now(), updated_by = $2
       WHERE id = $1 AND deleted_at IS NOT NULL AND purge_after > clock_timestamp()
       RETURNING version`,
      [checkinId, userId],
    );
    if (!restored.rows[0]) throw new DomainError('NOT_FOUND', '打卡已超过恢复期限', 404);
    await client.query(
      `UPDATE checkin_photos p
       SET deleted_at = NULL, deleted_by = NULL, purge_after = NULL,
           deleted_with_checkin_at = NULL, updated_at = now()
       FROM checkins c
       WHERE c.id = $1 AND p.checkin_id = c.id
         AND p.deleted_at = $2::timestamptz
         AND p.deleted_with_checkin_at = $2::timestamptz
         AND p.purge_after > clock_timestamp()`,
      [checkinId, checkin.deleted_at],
    );
    const newPhotoCount = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM checkin_photos
       WHERE checkin_id = $1 AND deleted_at IS NULL AND status <> 'purged'`,
      [checkinId],
    );
    const after = checkinSummary(checkin, companionIds, newPhotoCount.rows[0].count);
    after.version = restored.rows[0].version;
    await auditRestore(
      client,
      userId,
      'checkin',
      checkin.id,
      checkin.trip_id,
      before,
      after,
      requestId,
    );
    return {
      objectType: 'checkin',
      objectId: checkin.id,
      tripId: checkin.trip_id,
      version: restored.rows[0].version,
    };
  }
}
