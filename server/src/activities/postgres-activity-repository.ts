import type { Pool, PoolClient } from 'pg';

import { DomainError } from '../errors.js';
import type { Activity } from '../trips/types.js';
import { validateActivityTiming } from './domain.js';
import type { ActivityRepository, CreateActivityInput, UpdateActivityInput } from './types.js';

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
  out_of_range: boolean;
  version: number;
  created_by: string;
  updated_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

const activitySelection = `
  SELECT a.id, a.trip_id, a.trip_day_id, a.title, a.note, a.place_id,
         a.start_time::text AS start_time, a.end_time::text AS end_time,
         a.sort_order, (d.trip_date < t.start_date OR d.trip_date > t.end_date) AS out_of_range,
         a.version, a.created_by, a.updated_by, a.created_at, a.updated_at
  FROM activities a
  JOIN trips t ON t.id = a.trip_id
  JOIN trip_days d ON d.id = a.trip_day_id
`;

function isoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toActivity(row: ActivityRow): Activity {
  return {
    id: row.id,
    tripId: row.trip_id,
    tripDayId: row.trip_day_id,
    title: row.title,
    note: row.note,
    placeId: row.place_id,
    startTime: row.start_time,
    endTime: row.end_time,
    sortOrder: row.sort_order,
    outOfRange: row.out_of_range,
    version: row.version,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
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

async function findActivity(client: PoolClient, activityId: string): Promise<Activity> {
  const result = await client.query<ActivityRow>(`${activitySelection} WHERE a.id = $1`, [
    activityId,
  ]);
  if (!result.rows[0]) throw new DomainError('NOT_FOUND', '活动不存在', 404);
  return toActivity(result.rows[0]);
}

async function lockMemberDay(
  client: PoolClient,
  userId: string,
  tripId: string,
  tripDayId: string,
): Promise<void> {
  const result = await client.query(
    `SELECT d.id
     FROM trips t
     JOIN memberships m ON m.trip_id = t.id AND m.active
     JOIN trip_days d ON d.trip_id = t.id
     WHERE t.id = $1 AND m.user_id = $2 AND d.id = $3 AND t.deleted_at IS NULL
     FOR UPDATE OF t, d`,
    [tripId, userId, tripDayId],
  );
  if (!result.rowCount) throw new DomainError('NOT_FOUND', '行程日不存在或不可见', 404);
}

async function assertPlaceInTrip(
  client: PoolClient,
  tripId: string,
  placeId: string | null | undefined,
): Promise<void> {
  if (!placeId) return;
  const place = await client.query(`SELECT 1 FROM places WHERE id = $1 AND trip_id = $2`, [
    placeId,
    tripId,
  ]);
  if (!place.rowCount) throw new DomainError('INVALID_REQUEST', '地点不属于当前旅行', 400);
}

async function audit(
  client: PoolClient,
  tripId: string,
  actorId: string,
  action: string,
  objectType: 'activity' | 'trip_day',
  objectId: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  requestId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events (
       trip_id, actor_user_id, actor_display, action, object_type, object_id, before, after, request_id
     )
     SELECT $1, $2, jsonb_build_object('nickname', nickname, 'avatarUrl', avatar_url),
            $3, $4, $5, $6::jsonb, $7::jsonb, $8
     FROM users WHERE id = $2`,
    [
      tripId,
      actorId,
      action,
      objectType,
      objectId,
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null,
      requestId,
    ],
  );
}

function activitySummary(activity: Activity): Record<string, unknown> {
  return {
    tripDayId: activity.tripDayId,
    title: activity.title,
    note: activity.note,
    placeId: activity.placeId,
    startTime: activity.startTime,
    endTime: activity.endTime,
    sortOrder: activity.sortOrder,
    version: activity.version,
  };
}

export class PostgresActivityRepository implements ActivityRepository {
  constructor(private readonly pool: Pool) {}

  async createActivity(
    userId: string,
    tripId: string,
    input: CreateActivityInput,
    requestId: string,
  ): Promise<Activity> {
    return inTransaction(this.pool, async (client) => {
      await lockMemberDay(client, userId, tripId, input.tripDayId);
      await assertPlaceInTrip(client, tripId, input.placeId);
      const order = await client.query<{ next_order: number }>(
        `SELECT COALESCE(max(sort_order) + 1, 0)::int AS next_order
         FROM activities WHERE trip_day_id = $1 AND deleted_at IS NULL`,
        [input.tripDayId],
      );
      const created = await client.query<{ id: string }>(
        `INSERT INTO activities (
           trip_id, trip_day_id, title, note, place_id, start_time, end_time,
           sort_order, created_by, updated_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id`,
        [
          tripId,
          input.tripDayId,
          input.title,
          input.note ?? null,
          input.placeId ?? null,
          input.startTime ?? null,
          input.endTime ?? null,
          order.rows[0].next_order,
          userId,
        ],
      );
      const activity = await findActivity(client, created.rows[0].id);
      await audit(
        client,
        tripId,
        userId,
        'create',
        'activity',
        activity.id,
        null,
        activitySummary(activity),
        requestId,
      );
      return activity;
    });
  }

  async updateActivity(
    userId: string,
    activityId: string,
    input: UpdateActivityInput,
    requestId: string,
  ): Promise<Activity> {
    return inTransaction(this.pool, async (client) => {
      const locked = await client.query<ActivityRow>(
        `${activitySelection}
         JOIN memberships m ON m.trip_id = t.id AND m.active
         WHERE a.id = $1 AND m.user_id = $2 AND t.deleted_at IS NULL AND a.deleted_at IS NULL
         FOR UPDATE OF a, t, d`,
        [activityId, userId],
      );
      if (!locked.rows[0]) throw new DomainError('NOT_FOUND', '活动不存在或不可见', 404);
      const current = toActivity(locked.rows[0]);
      if (current.version !== input.version) {
        throw new DomainError('VERSION_CONFLICT', '活动已被他人修改，请查看最新内容', 409, current);
      }
      const startTime = input.startTime === undefined ? current.startTime : input.startTime;
      const endTime = input.endTime === undefined ? current.endTime : input.endTime;
      validateActivityTiming(startTime, endTime);
      await assertPlaceInTrip(client, current.tripId, input.placeId);
      await client.query(
        `UPDATE activities
         SET title = $2, note = $3, place_id = $4, start_time = $5, end_time = $6,
             version = version + 1, updated_at = now(), updated_by = $7
         WHERE id = $1`,
        [
          activityId,
          input.title ?? current.title,
          input.note === undefined ? current.note : input.note,
          input.placeId === undefined ? current.placeId : input.placeId,
          startTime,
          endTime,
          userId,
        ],
      );
      const updated = await findActivity(client, activityId);
      await audit(
        client,
        current.tripId,
        userId,
        'update',
        'activity',
        activityId,
        activitySummary(current),
        activitySummary(updated),
        requestId,
      );
      return updated;
    });
  }

  async deleteActivity(
    userId: string,
    activityId: string,
    version: number,
    requestId: string,
  ): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      const locked = await client.query<ActivityRow>(
        `${activitySelection}
         JOIN memberships m ON m.trip_id = t.id AND m.active
         WHERE a.id = $1 AND m.user_id = $2 AND t.deleted_at IS NULL AND a.deleted_at IS NULL
         FOR UPDATE OF a, t, d`,
        [activityId, userId],
      );
      if (!locked.rows[0]) throw new DomainError('NOT_FOUND', '活动不存在或不可见', 404);
      const current = toActivity(locked.rows[0]);
      if (current.version !== version) {
        throw new DomainError('VERSION_CONFLICT', '活动已被他人修改，请查看最新内容', 409, current);
      }
      await client.query(
        `UPDATE activities
         SET deleted_at = now(), deleted_by = $2, purge_after = now() + interval '30 days',
             deleted_with_trip_at = NULL, version = version + 1, updated_at = now(), updated_by = $2
         WHERE id = $1`,
        [activityId, userId],
      );
      await audit(
        client,
        current.tripId,
        userId,
        'delete',
        'activity',
        activityId,
        activitySummary(current),
        { deleted: true },
        requestId,
      );
    });
  }

  async reorderActivities(
    userId: string,
    tripId: string,
    tripDayId: string,
    activityIds: string[],
    requestId: string,
  ): Promise<Activity[]> {
    return inTransaction(this.pool, async (client) => {
      await lockMemberDay(client, userId, tripId, tripDayId);
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM activities WHERE trip_id = $1 AND trip_day_id = $2 AND deleted_at IS NULL ORDER BY sort_order, id FOR UPDATE`,
        [tripId, tripDayId],
      );
      const previousIds = existing.rows.map((row) => row.id);
      const currentIds = [...previousIds].sort();
      const requestedIds = [...activityIds].sort();
      const valid =
        currentIds.length === requestedIds.length &&
        new Set(activityIds).size === activityIds.length &&
        currentIds.every((id, index) => id === requestedIds[index]);
      if (!valid) {
        throw new DomainError(
          'INVALID_REQUEST',
          '排序必须包含当日全部未删除活动，且不能重复或跨日',
          400,
        );
      }
      await client.query(
        `UPDATE activities a
         SET sort_order = requested.sort_order, version = a.version + 1,
             updated_at = now(), updated_by = $3
         FROM unnest($1::uuid[], $2::int[]) AS requested(id, sort_order)
         WHERE a.id = requested.id AND a.trip_id = $4 AND a.trip_day_id = $5 AND a.deleted_at IS NULL`,
        [activityIds, activityIds.map((_, index) => index), userId, tripId, tripDayId],
      );
      await audit(
        client,
        tripId,
        userId,
        'reorder',
        'trip_day',
        tripDayId,
        { activityIds: previousIds },
        { activityIds },
        requestId,
      );
      const result = await client.query<ActivityRow>(
        `${activitySelection} WHERE a.trip_id = $1 AND a.trip_day_id = $2 AND a.deleted_at IS NULL
         ORDER BY a.sort_order, a.id`,
        [tripId, tripDayId],
      );
      return result.rows.map(toActivity);
    });
  }
}
