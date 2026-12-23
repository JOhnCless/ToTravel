import type { Pool, PoolClient } from 'pg';

import { lockActiveUser } from '../auth/postgres-user-locks.js';
import { DomainError } from '../errors.js';
import type {
  Checkin,
  CheckinAccessContext,
  CheckinCompanion,
  CheckinListFilter,
  CheckinListResult,
  CheckinPhoto,
  CheckinRepository,
  ConfirmPhotoUpload,
  PreparedPhotoUpload,
  ValidatedCheckinDraftInput,
} from './types.js';

interface CheckinRow {
  id: string;
  trip_id: string;
  trip_day_id: string | null;
  activity_id: string | null;
  type: Checkin['type'];
  status: Checkin['status'];
  title: string;
  note: string | null;
  rating: number | null;
  place_id: string;
  occurred_on: string;
  occurred_time_local: string;
  occurred_timezone: string;
  occurred_at: Date | string;
  version: number;
  created_by: string;
  updated_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  companions: unknown;
  photos: unknown;
}

const checkinSelection = `
  SELECT c.id, c.trip_id, c.trip_day_id, c.activity_id, c.type, c.status,
         c.title, c.note, c.rating, c.place_id, c.occurred_on::text AS occurred_on,
         to_char(c.occurred_time_local, 'HH24:MI') AS occurred_time_local,
         c.occurred_timezone, c.occurred_at, c.version, c.created_by, c.updated_by,
         c.created_at, c.updated_at,
         COALESCE(companion_data.items, '[]'::json) AS companions,
         COALESCE(photo_data.items, '[]'::json) AS photos
  FROM checkins c
  JOIN trips t ON t.id = c.trip_id
  JOIN memberships viewer ON viewer.trip_id = t.id AND viewer.active
  LEFT JOIN LATERAL (
    SELECT json_agg(
      json_build_object(
        'membershipId', m.id, 'userId', u.id, 'nickname', u.nickname, 'avatarUrl', u.avatar_url
      ) ORDER BY m.id
    ) AS items
    FROM checkin_companions cc
    JOIN memberships m ON m.id = cc.membership_id
    JOIN users u ON u.id = m.user_id
    WHERE cc.checkin_id = c.id
  ) companion_data ON TRUE
  LEFT JOIN LATERAL (
    SELECT json_agg(
      json_build_object(
        'id', p.id, 'mimeType', p.mime_type, 'sizeBytes', p.size_bytes,
        'width', p.width, 'height', p.height, 'sortOrder', p.sort_order, 'status', p.status
      ) ORDER BY p.sort_order, p.id
    ) AS items
    FROM checkin_photos p
    WHERE p.checkin_id = c.id AND p.status <> 'purged' AND p.deleted_at IS NULL
  ) photo_data ON TRUE
`;

function isoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toCheckin(row: CheckinRow): Checkin {
  const companions = (Array.isArray(row.companions) ? row.companions : []) as CheckinCompanion[];
  const photos = (Array.isArray(row.photos) ? row.photos : []) as CheckinPhoto[];
  return {
    id: row.id,
    tripId: row.trip_id,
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
    photos: photos.map((photo) => ({ ...photo, sizeBytes: Number(photo.sizeBytes) })),
    companions,
    version: row.version,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: isoString(row.created_at),
    updatedAt: isoString(row.updated_at),
  };
}

async function findCheckin(
  queryable: Pool | PoolClient,
  userId: string,
  checkinId: string,
): Promise<Checkin | null> {
  const result = await queryable.query<CheckinRow>(
    `${checkinSelection}
     WHERE c.id = $1 AND viewer.user_id = $2
       AND t.deleted_at IS NULL AND c.deleted_at IS NULL`,
    [checkinId, userId],
  );
  return result.rows[0] ? toCheckin(result.rows[0]) : null;
}

function checkinSummary(checkin: Checkin): Record<string, unknown> {
  return {
    tripDayId: checkin.tripDayId,
    activityId: checkin.activityId,
    type: checkin.type,
    status: checkin.status,
    title: checkin.title,
    note: checkin.note,
    rating: checkin.rating,
    placeId: checkin.placeId,
    occurredOn: checkin.occurredOn,
    occurredTimeLocal: checkin.occurredTimeLocal,
    occurredTimezone: checkin.occurredTimezone,
    occurredAt: checkin.occurredAt,
    companionMembershipIds: checkin.companions.map((companion) => companion.membershipId),
    photoCount: checkin.photos.length,
    version: checkin.version,
  };
}

async function auditCreate(
  client: PoolClient,
  userId: string,
  checkin: Checkin,
  requestId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events (
       trip_id, actor_user_id, actor_display, action, object_type, object_id, before, after, request_id
     )
     SELECT $1, $2, jsonb_build_object('nickname', nickname, 'avatarUrl', avatar_url),
            'create', 'checkin', $3, NULL, $4::jsonb, $5
     FROM users WHERE id = $2`,
    [checkin.tripId, userId, checkin.id, JSON.stringify(checkinSummary(checkin)), requestId],
  );
}

async function validateCheckinRelations(
  client: PoolClient,
  tripId: string,
  input: ValidatedCheckinDraftInput,
  companionMembershipIds: string[],
): Promise<string | null> {
  const place = await client.query('SELECT id FROM places WHERE id = $1 AND trip_id = $2', [
    input.placeId,
    tripId,
  ]);
  if (!place.rowCount) throw new DomainError('INVALID_REQUEST', '地点不属于当前旅行', 400);
  let tripDayId = input.tripDayId ?? null;
  if (tripDayId) {
    const day = await client.query('SELECT id FROM trip_days WHERE id = $1 AND trip_id = $2', [
      tripDayId,
      tripId,
    ]);
    if (!day.rowCount) throw new DomainError('INVALID_REQUEST', '行程日不属于当前旅行', 400);
  }
  if (input.activityId) {
    const activity = await client.query<{ trip_day_id: string }>(
      `SELECT trip_day_id FROM activities
       WHERE id = $1 AND trip_id = $2 AND deleted_at IS NULL`,
      [input.activityId, tripId],
    );
    const activityDayId = activity.rows[0]?.trip_day_id;
    if (!activityDayId) throw new DomainError('INVALID_REQUEST', '活动不属于当前旅行或已删除', 400);
    if (tripDayId && tripDayId !== activityDayId) {
      throw new DomainError('INVALID_REQUEST', '活动不属于所选行程日', 400);
    }
    tripDayId = activityDayId;
  }
  if (companionMembershipIds.length) {
    const companions = await client.query(
      `SELECT id FROM memberships
       WHERE trip_id = $2 AND active AND id = ANY($1::uuid[])`,
      [companionMembershipIds, tripId],
    );
    if (companions.rowCount !== companionMembershipIds.length) {
      throw new DomainError('INVALID_REQUEST', '同伴必须是当前旅行的有效成员', 400);
    }
  }
  return tripDayId;
}

async function auditChange(
  client: PoolClient,
  userId: string,
  tripId: string,
  action: string,
  checkinId: string,
  before: Checkin,
  after: Checkin,
  requestId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events (
       trip_id, actor_user_id, actor_display, action, object_type, object_id, before, after, request_id
     ) SELECT $1, $2, jsonb_build_object('nickname', nickname, 'avatarUrl', avatar_url),
       $3, 'checkin', $4, $5::jsonb, $6::jsonb, $7 FROM users WHERE id = $2`,
    [
      tripId,
      userId,
      action,
      checkinId,
      JSON.stringify(checkinSummary(before)),
      JSON.stringify(checkinSummary(after)),
      requestId,
    ],
  );
}

export class PostgresCheckinRepository implements CheckinRepository {
  constructor(private readonly pool: Pool) {}

  async assertTripVisible(userId: string, tripId: string): Promise<void> {
    const result = await this.pool.query(
      `SELECT t.id FROM trips t
       JOIN memberships m ON m.trip_id = t.id AND m.active
       WHERE t.id = $1 AND m.user_id = $2 AND t.deleted_at IS NULL`,
      [tripId, userId],
    );
    if (!result.rowCount) throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);
  }

  async findAccessContext(userId: string, checkinId: string): Promise<CheckinAccessContext | null> {
    const result = await this.pool.query<{
      id: string;
      trip_id: string;
      status: Checkin['status'];
    }>(
      `SELECT c.id, c.trip_id, c.status
       FROM checkins c
       JOIN trips t ON t.id = c.trip_id AND t.deleted_at IS NULL
       JOIN memberships m ON m.trip_id = t.id AND m.active
       WHERE c.id = $1 AND m.user_id = $2 AND c.deleted_at IS NULL`,
      [checkinId, userId],
    );
    const row = result.rows[0];
    return row ? { id: row.id, tripId: row.trip_id, status: row.status } : null;
  }

  async createDraft(
    client: PoolClient,
    userId: string,
    tripId: string,
    input: ValidatedCheckinDraftInput,
    companionMembershipIds: string[],
    requestId: string,
  ): Promise<Checkin> {
    await lockActiveUser(client, userId);
    const accessible = await client.query(
      `SELECT t.id
       FROM trips t
       JOIN memberships m ON m.trip_id = t.id AND m.active
       WHERE t.id = $1 AND m.user_id = $2 AND t.deleted_at IS NULL
       FOR UPDATE OF t`,
      [tripId, userId],
    );
    if (!accessible.rowCount) throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);

    const place = await client.query('SELECT id FROM places WHERE id = $1 AND trip_id = $2', [
      input.placeId,
      tripId,
    ]);
    if (!place.rowCount) throw new DomainError('INVALID_REQUEST', '地点不属于当前旅行', 400);

    let effectiveTripDayId = input.tripDayId ?? null;
    if (effectiveTripDayId) {
      const day = await client.query('SELECT id FROM trip_days WHERE id = $1 AND trip_id = $2', [
        effectiveTripDayId,
        tripId,
      ]);
      if (!day.rowCount) throw new DomainError('INVALID_REQUEST', '行程日不属于当前旅行', 400);
    }

    if (input.activityId) {
      const activity = await client.query<{ trip_day_id: string }>(
        `SELECT trip_day_id FROM activities
         WHERE id = $1 AND trip_id = $2 AND deleted_at IS NULL`,
        [input.activityId, tripId],
      );
      const activityDayId = activity.rows[0]?.trip_day_id;
      if (!activityDayId)
        throw new DomainError('INVALID_REQUEST', '活动不属于当前旅行或已删除', 400);
      if (effectiveTripDayId && effectiveTripDayId !== activityDayId) {
        throw new DomainError('INVALID_REQUEST', '活动不属于所选行程日', 400);
      }
      effectiveTripDayId = activityDayId;
    }

    if (companionMembershipIds.length > 0) {
      const companions = await client.query(
        `SELECT id FROM memberships
         WHERE trip_id = $2 AND active AND id = ANY($1::uuid[])`,
        [companionMembershipIds, tripId],
      );
      if (companions.rowCount !== companionMembershipIds.length) {
        throw new DomainError('INVALID_REQUEST', '同伴必须是当前旅行的有效成员', 400);
      }
    }

    const created = await client.query<{ id: string }>(
      `INSERT INTO checkins (
         trip_id, trip_day_id, activity_id, type, title, note, rating, place_id,
         occurred_on, occurred_time_local, occurred_timezone, occurred_at, status,
         created_by, updated_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)
       RETURNING id`,
      [
        tripId,
        effectiveTripDayId,
        input.activityId ?? null,
        input.type,
        input.title,
        input.note ?? null,
        input.rating ?? null,
        input.placeId,
        input.occurredOn,
        input.occurredTimeLocal,
        input.occurredTimezone,
        input.occurredAt,
        input.status,
        userId,
      ],
    );
    const checkinId = created.rows[0].id;
    if (companionMembershipIds.length > 0) {
      await client.query(
        `INSERT INTO checkin_companions (checkin_id, membership_id)
         SELECT $1, membership_id FROM unnest($2::uuid[]) AS membership_id`,
        [checkinId, companionMembershipIds],
      );
    }
    const checkin = await findCheckin(client, userId, checkinId);
    if (!checkin) throw new Error('新建打卡无法读取');
    await auditCreate(client, userId, checkin, requestId);
    return checkin;
  }

  findById(userId: string, checkinId: string): Promise<Checkin | null> {
    return findCheckin(this.pool, userId, checkinId);
  }

  async listPublished(
    userId: string,
    tripId: string,
    filter: CheckinListFilter,
  ): Promise<CheckinListResult> {
    await this.assertTripVisible(userId, tripId);

    const values: unknown[] = [userId, tripId];
    let cursorFilter = '';
    if (filter.cursor) {
      values.push(filter.cursor.occurredAt, filter.cursor.id);
      cursorFilter = `AND (
        c.occurred_at < $3 OR (c.occurred_at = $3 AND c.id < $4)
      )`;
    }
    values.push(filter.limit + 1);
    const result = await this.pool.query<CheckinRow>(
      `${checkinSelection}
       WHERE viewer.user_id = $1 AND t.id = $2
         AND t.deleted_at IS NULL AND c.deleted_at IS NULL AND c.status = 'published'
         ${cursorFilter}
       ORDER BY c.occurred_at DESC, c.id DESC
       LIMIT $${values.length}`,
      values,
    );
    return {
      records: result.rows.slice(0, filter.limit).map(toCheckin),
      hasMore: result.rows.length > filter.limit,
    };
  }

  async updateCheckin(
    userId: string,
    checkinId: string,
    input: ValidatedCheckinDraftInput,
    companionMembershipIds: string[],
    version: number,
    requestId: string,
  ): Promise<Checkin> {
    return this.transaction(async (client) => {
      const locked = await client.query(
        `SELECT c.id FROM checkins c
         JOIN trips t ON t.id = c.trip_id AND t.deleted_at IS NULL
         JOIN memberships m ON m.trip_id = t.id AND m.active
         WHERE c.id = $1 AND m.user_id = $2 AND c.deleted_at IS NULL
         FOR UPDATE OF c, t`,
        [checkinId, userId],
      );
      if (!locked.rowCount) throw new DomainError('NOT_FOUND', '打卡不存在或不可见', 404);
      const before = await findCheckin(client, userId, checkinId);
      if (!before) throw new DomainError('NOT_FOUND', '打卡不存在或不可见', 404);
      if (before.version !== version) {
        throw new DomainError('VERSION_CONFLICT', '打卡已被其他成员修改', 409, before);
      }
      const tripDayId = await validateCheckinRelations(
        client,
        before.tripId,
        input,
        companionMembershipIds,
      );
      await client.query(
        `UPDATE checkins SET
           trip_day_id = $3, activity_id = $4, type = $5, title = $6, note = $7,
           rating = $8, place_id = $9, occurred_on = $10, occurred_time_local = $11,
           occurred_timezone = $12, occurred_at = $13,
           version = version + 1, updated_at = now(), updated_by = $2
         WHERE id = $1`,
        [
          checkinId,
          userId,
          tripDayId,
          input.activityId,
          input.type,
          input.title,
          input.note,
          input.rating,
          input.placeId,
          input.occurredOn,
          input.occurredTimeLocal,
          input.occurredTimezone,
          input.occurredAt,
        ],
      );
      await client.query('DELETE FROM checkin_companions WHERE checkin_id = $1', [checkinId]);
      if (companionMembershipIds.length) {
        await client.query(
          `INSERT INTO checkin_companions (checkin_id, membership_id)
           SELECT $1, id FROM memberships WHERE id = ANY($2::uuid[])`,
          [checkinId, companionMembershipIds],
        );
      }
      const after = await findCheckin(client, userId, checkinId);
      if (!after) throw new Error('更新后的打卡无法读取');
      await auditChange(
        client,
        userId,
        after.tripId,
        'update',
        checkinId,
        before,
        after,
        requestId,
      );
      return after;
    });
  }

  async deleteCheckin(
    userId: string,
    checkinId: string,
    version: number,
    requestId: string,
  ): Promise<void> {
    return this.transaction(async (client) => {
      const locked = await client.query(
        `SELECT c.id FROM checkins c
         JOIN trips t ON t.id = c.trip_id AND t.deleted_at IS NULL
         JOIN memberships m ON m.trip_id = t.id AND m.active
         WHERE c.id = $1 AND m.user_id = $2 AND c.deleted_at IS NULL
         FOR UPDATE OF c, t`,
        [checkinId, userId],
      );
      if (!locked.rowCount) throw new DomainError('NOT_FOUND', '打卡不存在或不可见', 404);
      const before = await findCheckin(client, userId, checkinId);
      if (!before) throw new DomainError('NOT_FOUND', '打卡不存在或不可见', 404);
      if (before.version !== version) {
        throw new DomainError('VERSION_CONFLICT', '打卡已被其他成员修改', 409, before);
      }
      await client.query(
        `UPDATE checkins SET deleted_at = now(), deleted_by = $2,
           purge_after = now() + interval '30 days', deleted_with_trip_at = NULL,
           version = version + 1, updated_at = now(), updated_by = $2 WHERE id = $1`,
        [checkinId, userId],
      );
      await client.query(
        `UPDATE checkin_photos SET deleted_at = now(), deleted_by = $2,
           purge_after = now() + interval '30 days', deleted_with_checkin_at = now(),
           updated_at = now()
         WHERE checkin_id = $1 AND deleted_at IS NULL`,
        [checkinId, userId],
      );
      const after = {
        ...checkinSummary(before),
        deleted: true,
        version: version + 1,
      };
      await client.query(
        `INSERT INTO audit_events (
           trip_id, actor_user_id, actor_display, action, object_type, object_id, before, after, request_id
         ) SELECT $1, $2, jsonb_build_object('nickname', nickname, 'avatarUrl', avatar_url),
           'delete', 'checkin', $3, $4::jsonb, $5::jsonb, $6 FROM users WHERE id = $2`,
        [
          before.tripId,
          userId,
          checkinId,
          JSON.stringify(checkinSummary(before)),
          JSON.stringify(after),
          requestId,
        ],
      );
    });
  }

  async deletePhoto(
    userId: string,
    photoId: string,
    checkinVersion: number,
    requestId: string,
  ): Promise<Checkin> {
    return this.transaction(async (client) => {
      const locked = await client.query<{
        checkin_id: string;
        trip_id: string;
        status: Checkin['status'];
        photo_status: CheckinPhoto['status'];
        uploaded_count: number;
      }>(
        `SELECT c.id AS checkin_id, c.trip_id, c.status, p.status AS photo_status,
           (SELECT count(*)::int FROM checkin_photos other
            WHERE other.checkin_id = c.id AND other.deleted_at IS NULL AND other.status = 'uploaded') AS uploaded_count
         FROM checkin_photos p
         JOIN checkins c ON c.id = p.checkin_id AND c.deleted_at IS NULL
         JOIN trips t ON t.id = c.trip_id AND t.deleted_at IS NULL
         JOIN memberships m ON m.trip_id = t.id AND m.active
         WHERE p.id = $1 AND m.user_id = $2 AND p.deleted_at IS NULL
         FOR UPDATE OF p, c, t`,
        [photoId, userId],
      );
      const photo = locked.rows[0];
      if (!photo) throw new DomainError('NOT_FOUND', '照片不存在或不可见', 404);
      const before = await findCheckin(client, userId, photo.checkin_id);
      if (!before) throw new DomainError('NOT_FOUND', '打卡不存在或不可见', 404);
      if (before.version !== checkinVersion) {
        throw new DomainError('VERSION_CONFLICT', '打卡已被其他成员修改', 409, before);
      }
      if (
        photo.status === 'published' &&
        photo.photo_status === 'uploaded' &&
        photo.uploaded_count <= 1
      ) {
        throw new DomainError('LAST_PHOTO_REQUIRED', '正式打卡至少保留一张已上传照片', 400, before);
      }
      await client.query(
        `UPDATE checkin_photos SET deleted_at = now(), deleted_by = $2,
           purge_after = now() + interval '30 days', deleted_with_checkin_at = NULL,
           updated_at = now() WHERE id = $1 AND deleted_at IS NULL`,
        [photoId, userId],
      );
      await client.query(
        `UPDATE checkins SET version = version + 1, updated_at = now(), updated_by = $2
         WHERE id = $1`,
        [photo.checkin_id, userId],
      );
      const after = await findCheckin(client, userId, photo.checkin_id);
      if (!after) throw new Error('删除照片后的打卡无法读取');
      await auditChange(
        client,
        userId,
        after.tripId,
        'photo_delete',
        after.id,
        before,
        after,
        requestId,
      );
      return after;
    });
  }

  private async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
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

  async createPhotoUploads(
    client: PoolClient,
    userId: string,
    checkinId: string,
    bucket: string,
    uploads: PreparedPhotoUpload[],
  ): Promise<void> {
    const locked = await client.query<{ trip_id: string }>(
      `SELECT c.trip_id FROM checkins c
       JOIN trips t ON t.id = c.trip_id AND t.deleted_at IS NULL
       JOIN memberships m ON m.trip_id = t.id AND m.active
       WHERE c.id = $1 AND m.user_id = $2 AND c.deleted_at IS NULL
       FOR UPDATE OF c, t`,
      [checkinId, userId],
    );
    if (!locked.rowCount) throw new DomainError('NOT_FOUND', '打卡不存在或不可见', 404);
    const existing = await client.query<{ count: number; next_order: number }>(
      `SELECT count(*)::int AS count, COALESCE(max(sort_order) + 1, 0)::int AS next_order
       FROM checkin_photos WHERE checkin_id = $1 AND deleted_at IS NULL`,
      [checkinId],
    );
    const current = existing.rows[0];
    if (current.count + uploads.length > 9) {
      throw new DomainError('INVALID_REQUEST', '每条打卡最多保存 9 张照片', 400);
    }
    for (const [index, upload] of uploads.entries()) {
      await client.query(
        `INSERT INTO checkin_photos (
           id, checkin_id, storage_bucket, object_key, mime_type, size_bytes, sort_order, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')`,
        [
          upload.photoId,
          checkinId,
          bucket,
          upload.objectKey,
          upload.mimeType,
          upload.sizeBytes,
          current.next_order + index,
        ],
      );
    }
  }

  async confirmPhotoUploads(
    client: PoolClient,
    userId: string,
    checkinId: string,
    uploads: ConfirmPhotoUpload[],
    head: (objectKey: string) => Promise<{ sizeBytes: number; mimeType: string | null } | null>,
    requestId: string,
  ): Promise<Checkin> {
    const locked = await client.query<{ status: Checkin['status'] }>(
      `SELECT c.status FROM checkins c
       JOIN trips t ON t.id = c.trip_id AND t.deleted_at IS NULL
       JOIN memberships m ON m.trip_id = t.id AND m.active
       WHERE c.id = $1 AND m.user_id = $2 AND c.deleted_at IS NULL
       FOR UPDATE OF c, t`,
      [checkinId, userId],
    );
    const checkinState = locked.rows[0];
    if (!checkinState) throw new DomainError('NOT_FOUND', '打卡不存在或不可见', 404);
    const photos = await client.query<{
      id: string;
      object_key: string;
      mime_type: string;
      size_bytes: number;
      status: CheckinPhoto['status'];
    }>(
      `SELECT id, object_key, mime_type, size_bytes, status
       FROM checkin_photos WHERE checkin_id = $1 AND deleted_at IS NULL
       ORDER BY sort_order, id FOR UPDATE`,
      [checkinId],
    );
    const byId = new Map(photos.rows.map((photo) => [photo.id, photo]));
    for (const upload of uploads) {
      const photo = byId.get(upload.photoId);
      if (!photo || photo.object_key !== upload.objectKey) {
        throw new DomainError('INVALID_REQUEST', '照片不属于当前打卡或对象键不匹配', 400);
      }
      const metadata = await head(photo.object_key);
      if (!metadata) throw new DomainError('UPLOAD_NOT_FOUND', '照片对象尚未上传成功', 400);
      if (
        metadata.sizeBytes !== upload.sizeBytes ||
        Number(photo.size_bytes) !== upload.sizeBytes ||
        metadata.mimeType !== photo.mime_type
      ) {
        throw new DomainError('INVALID_REQUEST', '照片大小或类型与上传记录不一致', 400);
      }
      if (
        (upload.width !== undefined && (!Number.isInteger(upload.width) || upload.width < 1)) ||
        (upload.height !== undefined && (!Number.isInteger(upload.height) || upload.height < 1))
      ) {
        throw new DomainError('INVALID_REQUEST', '照片尺寸必须是正整数', 400);
      }
    }
    for (const upload of uploads) {
      await client.query(
        `UPDATE checkin_photos
         SET status = 'uploaded', width = $3, height = $4, updated_at = now()
         WHERE id = $1 AND checkin_id = $2 AND deleted_at IS NULL`,
        [upload.photoId, checkinId, upload.width ?? null, upload.height ?? null],
      );
    }
    const confirmed = new Set(uploads.map((upload) => upload.photoId));
    const previousUploadedCount = photos.rows.filter((photo) => photo.status === 'uploaded').length;
    const uploadedCount = photos.rows.filter(
      (photo) => photo.status === 'uploaded' || confirmed.has(photo.id),
    ).length;
    const allUploaded = uploadedCount === photos.rows.length;
    let status = checkinState.status;
    if (status === 'draft' && photos.rows.length >= 1 && photos.rows.length <= 9 && allUploaded) {
      status = 'published';
      await client.query(
        `UPDATE checkins
         SET status = 'published', published_at = COALESCE(published_at, now()),
             version = version + 1, updated_at = now(), updated_by = $2
         WHERE id = $1`,
        [checkinId, userId],
      );
    }
    await client.query(
      `INSERT INTO audit_events (
         trip_id, actor_user_id, actor_display, action, object_type, object_id, before, after, request_id
       )
       SELECT c.trip_id, $2, jsonb_build_object('nickname', nickname, 'avatarUrl', avatar_url),
              'photos_confirm', 'checkin', c.id,
              jsonb_build_object(
                'status', $4::text, 'photoCount', $5::int, 'uploadedPhotoCount', $6::int
              ),
              jsonb_build_object(
                'status', $7::text, 'photoIds', $8::jsonb,
                'photoCount', $9::int, 'uploadedPhotoCount', $10::int
              ), $3
       FROM checkins c JOIN users u ON u.id = $2 WHERE c.id = $1`,
      [
        checkinId,
        userId,
        requestId,
        checkinState.status,
        photos.rows.length,
        previousUploadedCount,
        status,
        JSON.stringify(uploads.map((upload) => upload.photoId)),
        photos.rows.length,
        uploadedCount,
      ],
    );
    const checkin = await findCheckin(client, userId, checkinId);
    if (!checkin) throw new Error('确认后的打卡无法读取');
    return checkin;
  }
}
