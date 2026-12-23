import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient, QueryResult } from 'pg';

import type { PhotoStorage } from '../storage/photo-storage.js';
import { CleanupOperationError } from './cleanup-errors.js';
import type {
  CleanupCandidate,
  CleanupFailureRecord,
  CleanupFailureStage,
  CleanupErrorCode,
  CleanupRunOptions,
  CleanupRunRecord,
  CleanupRunStatus,
  CleanupRunSummary,
} from './types.js';

interface CandidateRow {
  object_type: CleanupCandidate['objectType'];
  object_id: string;
  trip_id: string;
}

interface PhotoRow {
  id: string;
  checkin_id: string;
  trip_id: string;
  storage_bucket: string;
  object_key: string;
  status: string;
}

interface CheckinRow {
  id: string;
  trip_id: string;
  trip_day_id: string | null;
  activity_id: string | null;
  place_id: string;
  status: string;
  title: string;
}

interface ActivityRow {
  id: string;
  trip_id: string;
  trip_day_id: string;
  place_id: string | null;
  title: string;
}

interface TripRow {
  id: string;
  name: string;
  destination_name: string;
  start_date: string;
  end_date: string;
}

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

async function inTransaction<T>(client: PoolClient, operation: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    const result = await operation();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function auditPurge(
  client: PoolClient,
  input: {
    tripId: string;
    objectType: CleanupCandidate['objectType'];
    objectId: string;
    before: Record<string, unknown>;
    runId: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events (
       trip_id, actor_user_id, actor_display, action, object_type, object_id,
       before, after, request_id
     ) VALUES ($1, NULL, NULL, 'purge', $2, $3, $4::jsonb,
               jsonb_build_object('purged', true), $5)`,
    [input.tripId, input.objectType, input.objectId, JSON.stringify(input.before), input.runId],
  );
}

function photoBefore(photo: PhotoRow): Record<string, unknown> {
  return { checkinId: photo.checkin_id, status: photo.status };
}

function checkinBefore(checkin: CheckinRow): Record<string, unknown> {
  return {
    tripDayId: checkin.trip_day_id,
    activityId: checkin.activity_id,
    placeId: checkin.place_id,
    status: checkin.status,
    title: checkin.title,
  };
}

function activityBefore(activity: ActivityRow): Record<string, unknown> {
  return {
    tripDayId: activity.trip_day_id,
    placeId: activity.place_id,
    title: activity.title,
  };
}

async function removePhotoObjects(photos: PhotoRow[], storage: PhotoStorage): Promise<void> {
  for (const photo of photos) {
    if (photo.storage_bucket !== storage.bucket) {
      throw new CleanupOperationError('storage', 'STORAGE_BUCKET_MISMATCH');
    }
    try {
      await storage.remove(photo.object_key);
    } catch {
      throw new CleanupOperationError('storage', 'OBJECT_STORAGE_DELETE_FAILED');
    }
  }
}

async function deleteUnreferencedPlaces(client: PoolClient, placeIds: string[]): Promise<void> {
  if (!placeIds.length) return;
  await client.query(
    `DELETE FROM places p
     WHERE p.id = ANY($1::uuid[])
       AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.place_id = p.id)
       AND NOT EXISTS (SELECT 1 FROM checkins c WHERE c.place_id = p.id)`,
    [placeIds],
  );
}

export class PostgresCleanupRepository {
  constructor(private readonly pool: Pool) {}

  async createRun(options: CleanupRunOptions): Promise<CleanupRunRecord> {
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO cleanup_runs (id, trigger_source, status, batch_size, max_batches)
       VALUES ($1, $2, 'running', $3, $4)`,
      [id, options.trigger, options.batchSize, options.maxBatches],
    );
    return { id, ...options };
  }

  async withExclusiveLock<T>(
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }> {
    const client = await this.pool.connect();
    let acquired = false;
    try {
      const locked = await client.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock(1834975846, 52008) AS acquired',
      );
      acquired = locked.rows[0]?.acquired ?? false;
      if (!acquired) return { acquired: false };
      return { acquired: true, value: await operation(client) };
    } finally {
      try {
        if (acquired) await client.query('SELECT pg_advisory_unlock(1834975846, 52008)');
      } finally {
        client.release();
      }
    }
  }

  async markInterruptedRuns(client: PoolClient, currentRunId: string): Promise<void> {
    await client.query(
      `UPDATE cleanup_runs SET status = 'interrupted', finished_at = now()
       WHERE status = 'running' AND id <> $1`,
      [currentRunId],
    );
  }

  async listDueCandidates(
    client: PoolClient,
    limit: number,
    skipped: CleanupCandidate[] = [],
  ): Promise<CleanupCandidate[]> {
    const result: QueryResult<CandidateRow> = await client.query<CandidateRow>(
      `SELECT object_type, object_id, trip_id FROM (
         SELECT 'trip'::text AS object_type, t.id AS object_id, t.id AS trip_id, t.purge_after
         FROM trips t
         WHERE t.deleted_at IS NOT NULL AND t.purge_after <= now()
           AND NOT EXISTS (
             SELECT 1 FROM cleanup_failures f
             WHERE f.object_type = 'trip' AND f.object_id = t.id AND f.next_retry_at > now()
           )
         UNION ALL
         SELECT 'checkin'::text, c.id, c.trip_id, c.purge_after
         FROM checkins c
         WHERE c.deleted_at IS NOT NULL AND c.purge_after <= now()
           AND NOT EXISTS (
             SELECT 1 FROM trips t WHERE t.id = c.trip_id
               AND t.deleted_at IS NOT NULL AND t.purge_after <= now()
           )
           AND NOT EXISTS (
             SELECT 1 FROM cleanup_failures f
             WHERE f.object_type = 'checkin' AND f.object_id = c.id AND f.next_retry_at > now()
           )
         UNION ALL
         SELECT 'activity'::text, a.id, a.trip_id, a.purge_after
         FROM activities a
         WHERE a.deleted_at IS NOT NULL AND a.purge_after <= now()
           AND NOT EXISTS (
             SELECT 1 FROM trips t WHERE t.id = a.trip_id
               AND t.deleted_at IS NOT NULL AND t.purge_after <= now()
           )
           AND NOT EXISTS (
             SELECT 1 FROM cleanup_failures f
             WHERE f.object_type = 'activity' AND f.object_id = a.id AND f.next_retry_at > now()
           )
         UNION ALL
         SELECT 'checkin_photo'::text, p.id, c.trip_id, p.purge_after
         FROM checkin_photos p
         JOIN checkins c ON c.id = p.checkin_id
         WHERE p.deleted_at IS NOT NULL AND p.purge_after <= now()
           AND NOT (c.deleted_at IS NOT NULL AND c.purge_after <= now())
           AND NOT EXISTS (
             SELECT 1 FROM trips t WHERE t.id = c.trip_id
               AND t.deleted_at IS NOT NULL AND t.purge_after <= now()
           )
           AND NOT EXISTS (
             SELECT 1 FROM cleanup_failures f
             WHERE f.object_type = 'checkin_photo' AND f.object_id = p.id AND f.next_retry_at > now()
           )
       ) candidates
       WHERE NOT EXISTS (
         SELECT 1 FROM unnest($2::text[], $3::uuid[]) AS excluded(object_type, object_id)
         WHERE excluded.object_type = candidates.object_type
           AND excluded.object_id = candidates.object_id
       )
       ORDER BY purge_after, object_id
       LIMIT $1`,
      [
        limit,
        skipped.map((candidate) => candidate.objectType),
        skipped.map((candidate) => candidate.objectId),
      ],
    );
    return result.rows.map((row) => ({
      objectType: row.object_type,
      objectId: row.object_id,
      tripId: row.trip_id,
    }));
  }

  async purgeCandidate(
    client: PoolClient,
    candidate: CleanupCandidate,
    storage: PhotoStorage,
    runId: string,
  ): Promise<'purged' | 'skipped'> {
    try {
      return await inTransaction(client, async () => {
        if (candidate.objectType === 'trip') {
          return this.purgeTrip(client, candidate.objectId, storage, runId);
        }
        if (candidate.objectType === 'checkin') {
          return this.purgeCheckin(client, candidate.objectId, storage, runId);
        }
        if (candidate.objectType === 'activity') {
          return this.purgeActivity(client, candidate.objectId, runId);
        }
        return this.purgePhoto(client, candidate.objectId, storage, runId);
      });
    } catch (error) {
      if (error instanceof CleanupOperationError) throw error;
      throw new CleanupOperationError('database', 'DATABASE_PURGE_FAILED');
    }
  }

  private async purgePhoto(
    client: PoolClient,
    photoId: string,
    storage: PhotoStorage,
    runId: string,
  ): Promise<'purged' | 'skipped'> {
    const locked = await client.query<PhotoRow>(
      `SELECT p.id, p.checkin_id, c.trip_id, p.storage_bucket, p.object_key, p.status::text
       FROM checkin_photos p
       JOIN checkins c ON c.id = p.checkin_id
       WHERE p.id = $1 AND p.deleted_at IS NOT NULL AND p.purge_after <= now()
       FOR UPDATE OF p SKIP LOCKED`,
      [photoId],
    );
    const photo = locked.rows[0];
    if (!photo) return 'skipped';
    await removePhotoObjects([photo], storage);
    await auditPurge(client, {
      tripId: photo.trip_id,
      objectType: 'checkin_photo',
      objectId: photo.id,
      before: photoBefore(photo),
      runId,
    });
    await client.query('DELETE FROM checkin_photos WHERE id = $1', [photo.id]);
    await client.query(
      `DELETE FROM cleanup_failures WHERE object_type = 'checkin_photo' AND object_id = $1`,
      [photo.id],
    );
    return 'purged';
  }

  private async purgeActivity(
    client: PoolClient,
    activityId: string,
    runId: string,
  ): Promise<'purged' | 'skipped'> {
    const locked = await client.query<ActivityRow>(
      `SELECT id, trip_id, trip_day_id, place_id, title
       FROM activities
       WHERE id = $1 AND deleted_at IS NOT NULL AND purge_after <= now()
       FOR UPDATE SKIP LOCKED`,
      [activityId],
    );
    const activity = locked.rows[0];
    if (!activity) return 'skipped';
    await auditPurge(client, {
      tripId: activity.trip_id,
      objectType: 'activity',
      objectId: activity.id,
      before: activityBefore(activity),
      runId,
    });
    await client.query('UPDATE checkins SET activity_id = NULL WHERE activity_id = $1', [
      activity.id,
    ]);
    await client.query('DELETE FROM activities WHERE id = $1', [activity.id]);
    await deleteUnreferencedPlaces(client, activity.place_id ? [activity.place_id] : []);
    await client.query(
      `DELETE FROM cleanup_failures WHERE object_type = 'activity' AND object_id = $1`,
      [activity.id],
    );
    return 'purged';
  }

  private async purgeCheckin(
    client: PoolClient,
    checkinId: string,
    storage: PhotoStorage,
    runId: string,
  ): Promise<'purged' | 'skipped'> {
    const locked = await client.query<CheckinRow>(
      `SELECT id, trip_id, trip_day_id, activity_id, place_id, status::text, title
       FROM checkins
       WHERE id = $1 AND deleted_at IS NOT NULL AND purge_after <= now()
       FOR UPDATE SKIP LOCKED`,
      [checkinId],
    );
    const checkin = locked.rows[0];
    if (!checkin) return 'skipped';
    const photos = await client.query<PhotoRow>(
      `SELECT p.id, p.checkin_id, c.trip_id, p.storage_bucket, p.object_key, p.status::text
       FROM checkin_photos p
       JOIN checkins c ON c.id = p.checkin_id
       WHERE p.checkin_id = $1
       ORDER BY p.sort_order, p.id
       FOR UPDATE OF p`,
      [checkin.id],
    );
    await removePhotoObjects(photos.rows, storage);
    for (const photo of photos.rows) {
      await auditPurge(client, {
        tripId: checkin.trip_id,
        objectType: 'checkin_photo',
        objectId: photo.id,
        before: photoBefore(photo),
        runId,
      });
    }
    await auditPurge(client, {
      tripId: checkin.trip_id,
      objectType: 'checkin',
      objectId: checkin.id,
      before: checkinBefore(checkin),
      runId,
    });
    await client.query('DELETE FROM checkin_companions WHERE checkin_id = $1', [checkin.id]);
    await client.query('DELETE FROM checkin_photos WHERE checkin_id = $1', [checkin.id]);
    await client.query('DELETE FROM checkins WHERE id = $1', [checkin.id]);
    await deleteUnreferencedPlaces(client, [checkin.place_id]);
    await client.query(
      `DELETE FROM cleanup_failures
       WHERE (object_type = 'checkin' AND object_id = $1)
          OR (object_type = 'checkin_photo' AND object_id = ANY($2::uuid[]))`,
      [checkin.id, photos.rows.map((photo) => photo.id)],
    );
    return 'purged';
  }

  private async purgeTrip(
    client: PoolClient,
    tripId: string,
    storage: PhotoStorage,
    runId: string,
  ): Promise<'purged' | 'skipped'> {
    const locked = await client.query<TripRow>(
      `SELECT id, name, destination_name, start_date::text AS start_date, end_date::text AS end_date
       FROM trips
       WHERE id = $1 AND deleted_at IS NOT NULL AND purge_after <= now()
       FOR UPDATE SKIP LOCKED`,
      [tripId],
    );
    const trip = locked.rows[0];
    if (!trip) return 'skipped';
    const photos = await client.query<PhotoRow>(
      `SELECT p.id, p.checkin_id, c.trip_id, p.storage_bucket, p.object_key, p.status::text
       FROM checkin_photos p
       JOIN checkins c ON c.id = p.checkin_id
       WHERE c.trip_id = $1
       ORDER BY p.id
       FOR UPDATE OF p`,
      [trip.id],
    );
    const checkins = await client.query<CheckinRow>(
      `SELECT id, trip_id, trip_day_id, activity_id, place_id, status::text, title
       FROM checkins WHERE trip_id = $1 ORDER BY id FOR UPDATE`,
      [trip.id],
    );
    const activities = await client.query<ActivityRow>(
      `SELECT id, trip_id, trip_day_id, place_id, title
       FROM activities WHERE trip_id = $1 ORDER BY id FOR UPDATE`,
      [trip.id],
    );
    await removePhotoObjects(photos.rows, storage);
    for (const photo of photos.rows) {
      await auditPurge(client, {
        tripId: trip.id,
        objectType: 'checkin_photo',
        objectId: photo.id,
        before: photoBefore(photo),
        runId,
      });
    }
    for (const checkin of checkins.rows) {
      await auditPurge(client, {
        tripId: trip.id,
        objectType: 'checkin',
        objectId: checkin.id,
        before: checkinBefore(checkin),
        runId,
      });
    }
    for (const activity of activities.rows) {
      await auditPurge(client, {
        tripId: trip.id,
        objectType: 'activity',
        objectId: activity.id,
        before: activityBefore(activity),
        runId,
      });
    }
    await auditPurge(client, {
      tripId: trip.id,
      objectType: 'trip',
      objectId: trip.id,
      before: {
        name: trip.name,
        destinationName: trip.destination_name,
        startDate: trip.start_date,
        endDate: trip.end_date,
      },
      runId,
    });

    await client.query(
      `DELETE FROM checkin_companions WHERE checkin_id IN (
         SELECT id FROM checkins WHERE trip_id = $1
       )`,
      [trip.id],
    );
    await client.query(
      `DELETE FROM checkin_photos WHERE checkin_id IN (
         SELECT id FROM checkins WHERE trip_id = $1
       )`,
      [trip.id],
    );
    await client.query('DELETE FROM checkins WHERE trip_id = $1', [trip.id]);
    await client.query('DELETE FROM activities WHERE trip_id = $1', [trip.id]);
    await client.query('DELETE FROM trip_days WHERE trip_id = $1', [trip.id]);
    await client.query('DELETE FROM invitations WHERE trip_id = $1', [trip.id]);
    await client.query('DELETE FROM memberships WHERE trip_id = $1', [trip.id]);
    await client.query(
      `DELETE FROM places p WHERE p.trip_id = $1
       AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.place_id = p.id)
       AND NOT EXISTS (SELECT 1 FROM checkins c WHERE c.place_id = p.id)`,
      [trip.id],
    );
    await client.query('DELETE FROM cleanup_failures WHERE trip_id = $1', [trip.id]);
    await client.query('DELETE FROM trips WHERE id = $1', [trip.id]);
    return 'purged';
  }

  async recordFailure(
    client: PoolClient,
    candidate: CleanupCandidate,
    runId: string,
    stage: CleanupFailureStage,
    errorCode: CleanupErrorCode,
    retryBaseSeconds: number,
    retryMaxSeconds: number,
  ): Promise<CleanupFailureRecord> {
    const result = await client.query<{
      attempt_count: number;
      next_retry_at: Date | string;
    }>(
      `INSERT INTO cleanup_failures (
         object_type, object_id, trip_id, stage, error_code,
         attempt_count, next_retry_at, last_run_id
       ) VALUES ($1, $2, $3, $4, $5, 1, now() + make_interval(secs => $6), $7)
       ON CONFLICT (object_type, object_id) DO UPDATE SET
         trip_id = EXCLUDED.trip_id,
         stage = EXCLUDED.stage,
         error_code = EXCLUDED.error_code,
         attempt_count = cleanup_failures.attempt_count + 1,
         next_retry_at = now() + make_interval(
           secs => least(
             $8::double precision,
             $6::double precision * power(2, cleanup_failures.attempt_count)
           )
         ),
         last_run_id = EXCLUDED.last_run_id,
         last_failed_at = now()
       RETURNING attempt_count, next_retry_at`,
      [
        candidate.objectType,
        candidate.objectId,
        candidate.tripId,
        stage,
        errorCode,
        retryBaseSeconds,
        runId,
        retryMaxSeconds,
      ],
    );
    return {
      attemptCount: result.rows[0].attempt_count,
      nextRetryAt: result.rows[0].next_retry_at,
    };
  }

  async finishSkippedRun(run: CleanupRunRecord): Promise<void> {
    await this.finishRun(this.pool, run, 'skipped', {
      scannedCount: 0,
      purgedCount: 0,
      failedCount: 0,
      skippedCount: 0,
    });
  }

  async finishRun(
    queryable: Queryable,
    run: CleanupRunRecord,
    status: CleanupRunStatus,
    summary: Omit<CleanupRunSummary, 'runId' | 'status' | 'batches'>,
  ): Promise<void> {
    await queryable.query(
      `UPDATE cleanup_runs
       SET status = $2, scanned_count = $3, purged_count = $4,
           failed_count = $5, skipped_count = $6, finished_at = now()
       WHERE id = $1`,
      [
        run.id,
        status,
        summary.scannedCount,
        summary.purgedCount,
        summary.failedCount,
        summary.skippedCount,
      ],
    );
  }
}
