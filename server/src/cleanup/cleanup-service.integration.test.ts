import 'dotenv/config';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { ActivityService } from '../activities/activity-service.js';
import { PostgresActivityRepository } from '../activities/postgres-activity-repository.js';
import { buildApp } from '../app.js';
import { AuthError } from '../auth/errors.js';
import { PostgresUserRepository } from '../auth/postgres-user-repository.js';
import type { AuthUser } from '../auth/types.js';
import { CheckinService } from '../checkins/checkin-service.js';
import { PhotoService } from '../checkins/photo-service.js';
import { PostgresCheckinRepository } from '../checkins/postgres-checkin-repository.js';
import { loadConfig } from '../config.js';
import { DomainError } from '../errors.js';
import { PostgresIdempotencyRepository } from '../idempotency/postgres-idempotency-repository.js';
import type {
  PhotoStorage,
  PhotoUploadRequest,
  StoredObjectMetadata,
} from '../storage/photo-storage.js';
import { TrashService } from '../trash/trash-service.js';
import { PostgresTrashRepository } from '../trash/postgres-trash-repository.js';
import { PostgresTripRepository } from '../trips/postgres-trip-repository.js';
import { TripService } from '../trips/trip-service.js';
import { CleanupService } from './cleanup-service.js';
import { PostgresCleanupRepository } from './postgres-cleanup-repository.js';
import type { CleanupFailureLog } from './types.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL 必须配置，到期清理真实数据库测试不允许跳过');
}

class FaultInjectedPhotoStorage implements PhotoStorage {
  readonly bucket = 'cleanup-test-bucket';
  readonly maxPhotoBytes = 2 * 1024 * 1024;
  readonly objects = new Set<string>();
  readonly attempts: string[] = [];
  readonly failures = new Map<string, number>();
  beforeRemove?: (objectKey: string) => Promise<void>;

  async createUploadUrl(input: PhotoUploadRequest) {
    return {
      photoId: input.photoId,
      objectKey: `unused/${input.photoId}`,
      uploadUrl: 'https://storage.invalid/upload',
      expiresAt: '2027-01-01T00:00:00Z',
    };
  }

  async head(objectKey: string): Promise<StoredObjectMetadata | null> {
    return this.objects.has(objectKey) ? { sizeBytes: 100, mimeType: 'image/jpeg' } : null;
  }

  async createDownloadUrl(objectKey: string): Promise<string> {
    return `https://storage.invalid/${objectKey}`;
  }

  async remove(objectKey: string): Promise<void> {
    await this.beforeRemove?.(objectKey);
    this.attempts.push(objectKey);
    const remaining = this.failures.get(objectKey) ?? 0;
    if (remaining > 0) {
      this.failures.set(objectKey, remaining - 1);
      throw new DomainError(
        'DEPENDENCY_UNAVAILABLE',
        `原始外部响应 ${objectKey} https://storage.invalid/?token=secret&key=secret`,
        503,
      );
    }
    this.objects.delete(objectKey);
  }
}

interface Fixture {
  tripId: string;
  dayId: string;
  placeId: string;
}

describe('30 天到期清理 PostgreSQL 集成', () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 8 });
  const users = new PostgresUserRepository(pool);
  const tripRepository = new PostgresTripRepository(pool);
  const trips = new TripService(tripRepository);
  const checkinRepository = new PostgresCheckinRepository(pool);
  const storage = new FaultInjectedPhotoStorage();
  const cleanupRepository = new PostgresCleanupRepository(pool);
  const failureLogs: CleanupFailureLog[] = [];
  const cleanup = new CleanupService(cleanupRepository, storage, {
    retryBaseSeconds: 0,
    retryMaxSeconds: 3600,
    logger: {
      error(event) {
        failureLogs.push(event);
      },
      warn() {},
    },
  });
  const authenticatedUsers = new Map<string, AuthUser>();
  let app: FastifyInstance;
  let owner: AuthUser;

  before(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }), {
      authenticator: {
        async authenticate(token) {
          const user = authenticatedUsers.get(token);
          if (!user) throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
          return {
            sessionId: 'eae7c76f-4270-454f-a0a0-e67453cbec64',
            familyId: '8e30f4a5-153d-49b9-85ea-a988aa0b991d',
            user,
          };
        },
      },
      tripService: trips,
      activityService: new ActivityService(new PostgresActivityRepository(pool)),
      checkinService: new CheckinService(
        checkinRepository,
        new PostgresIdempotencyRepository(pool),
        storage,
      ),
      photoService: new PhotoService(
        checkinRepository,
        new PostgresIdempotencyRepository(pool),
        storage,
      ),
      trashService: new TrashService(new PostgresTrashRepository(pool)),
    });
  });

  beforeEach(async () => {
    await pool.query('DROP TRIGGER IF EXISTS cleanup_fail_photo_db ON checkin_photos');
    await pool.query('DROP FUNCTION IF EXISTS cleanup_fail_photo_db()');
    await pool.query(
      'TRUNCATE cleanup_failures, cleanup_runs, trips, auth_identities, sessions, users RESTART IDENTITY CASCADE',
    );
    owner = await users.findOrCreateWechatUser({ openid: 'cleanup-owner', nickname: '清理所有者' });
    authenticatedUsers.clear();
    authenticatedUsers.set('owner-token', owner);
    storage.objects.clear();
    storage.failures.clear();
    storage.attempts.length = 0;
    storage.beforeRemove = undefined;
    failureLogs.length = 0;
  });

  after(async () => {
    await pool.query(
      'TRUNCATE cleanup_failures, cleanup_runs, trips, auth_identities, sessions, users RESTART IDENTITY CASCADE',
    );
    await app.close();
    await pool.end();
  });

  async function fixture(): Promise<Fixture> {
    const trip = await trips.createTrip(owner.id, {
      name: '到期清理旅行',
      destinationName: '杭州',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
    });
    const day = await pool.query<{ id: string }>(
      'SELECT id FROM trip_days WHERE trip_id = $1 ORDER BY trip_date LIMIT 1',
      [trip.id],
    );
    const place = await pool.query<{ id: string }>(
      `INSERT INTO places (trip_id, source, name, coordinate_system, location, created_by)
       VALUES ($1, 'manual', '清理地点', 'WGS84', ST_GeogFromText('POINT(120 30)'), $2)
       RETURNING id`,
      [trip.id, owner.id],
    );
    return { tripId: trip.id, dayId: day.rows[0].id, placeId: place.rows[0].id };
  }

  async function activity(
    data: Fixture,
    title: string,
    options: { deleted?: boolean; expireSeconds?: number; placeId?: string } = {},
  ): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO activities (
         trip_id, trip_day_id, title, place_id, sort_order, created_by,
         deleted_at, deleted_by, purge_after
       ) VALUES ($1, $2, $3, $4, 0, $5,
         CASE WHEN $6 THEN now() - interval '30 days' ELSE NULL END,
         CASE WHEN $6 THEN $5::uuid ELSE NULL END,
         CASE WHEN $6 THEN now() + make_interval(secs => $7) ELSE NULL END)
       RETURNING id`,
      [
        data.tripId,
        data.dayId,
        title,
        options.placeId === undefined ? data.placeId : options.placeId,
        owner.id,
        options.deleted ?? false,
        options.expireSeconds ?? 0,
      ],
    );
    return result.rows[0].id;
  }

  async function checkin(
    data: Fixture,
    title: string,
    options: { deleted?: boolean; expireSeconds?: number; placeId?: string } = {},
  ): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO checkins (
         trip_id, trip_day_id, type, title, place_id,
         occurred_on, occurred_time_local, occurred_timezone, occurred_at, status, created_by,
         deleted_at, deleted_by, purge_after
       ) VALUES ($1, $2, 'attraction', $3, $4,
         '2026-12-01', '12:00', 'Asia/Shanghai', now(), 'published', $5,
         CASE WHEN $6 THEN now() - interval '30 days' ELSE NULL END,
         CASE WHEN $6 THEN $5::uuid ELSE NULL END,
         CASE WHEN $6 THEN now() + make_interval(secs => $7) ELSE NULL END)
       RETURNING id`,
      [
        data.tripId,
        data.dayId,
        title,
        options.placeId === undefined ? data.placeId : options.placeId,
        owner.id,
        options.deleted ?? false,
        options.expireSeconds ?? 0,
      ],
    );
    return result.rows[0].id;
  }

  async function photo(
    data: Fixture,
    checkinId: string,
    options: {
      deleted?: boolean;
      expireSeconds?: number;
      present?: boolean;
      key?: string;
      sortOrder?: number;
    } = {},
  ): Promise<{ id: string; key: string }> {
    const id = randomUUID();
    const key = options.key ?? `trips/${data.tripId}/checkins/${checkinId}/photos/${id}.jpg`;
    await pool.query(
      `INSERT INTO checkin_photos (
         id, checkin_id, storage_bucket, object_key, mime_type, size_bytes, sort_order, status,
         deleted_at, deleted_by, purge_after
       ) VALUES ($1, $2, $3, $4, 'image/jpeg', 100, $8, 'uploaded',
         CASE WHEN $5 THEN now() - interval '30 days' ELSE NULL END,
         CASE WHEN $5 THEN $6::uuid ELSE NULL END,
         CASE WHEN $5 THEN now() + make_interval(secs => $7) ELSE NULL END)`,
      [
        id,
        checkinId,
        storage.bucket,
        key,
        options.deleted ?? false,
        owner.id,
        options.expireSeconds ?? 0,
        options.sortOrder ?? 0,
      ],
    );
    if (options.present ?? true) storage.objects.add(key);
    return { id, key };
  }

  it('按数据库时间处理到期前、恰到期和到期后内容，任务未跑时普通接口与恢复也不可见', async () => {
    const data = await fixture();
    const activeWithStalePurge = await activity(data, '活跃活动保护');
    await pool.query("UPDATE activities SET purge_after = now() - interval '1 day' WHERE id = $1", [
      activeWithStalePurge,
    ]);
    const before = await activity(data, '到期前活动', {
      deleted: true,
      expireSeconds: 3600,
    });
    const exact = await activity(data, '恰到期活动', { deleted: true, expireSeconds: 0 });
    const after = await activity(data, '到期后活动', { deleted: true, expireSeconds: -1 });
    const expiredCheckin = await checkin(data, '到期打卡', {
      deleted: true,
      expireSeconds: -1,
    });
    const cascadePhoto = await photo(data, expiredCheckin, { present: true });
    const activeCheckin = await checkin(data, '活跃打卡');
    const activePhoto = await photo(data, activeCheckin);
    const independentPhoto = await photo(data, activeCheckin, {
      deleted: true,
      expireSeconds: -1,
    });
    await pool.query("UPDATE trips SET purge_after = now() - interval '1 day' WHERE id = $1", [
      data.tripId,
    ]);
    await pool.query("UPDATE checkins SET purge_after = now() - interval '1 day' WHERE id = $1", [
      activeCheckin,
    ]);
    await pool.query(
      "UPDATE checkin_photos SET purge_after = now() - interval '1 day' WHERE id = $1",
      [activePhoto.id],
    );

    const auth = { authorization: 'Bearer owner-token' };
    const checkinResponse = await app.inject({
      method: 'GET',
      url: `/checkins/${expiredCheckin}`,
      headers: auth,
    });
    assert.equal(checkinResponse.statusCode, 404);
    const activityResponse = await app.inject({
      method: 'PATCH',
      url: `/activities/${exact}`,
      headers: auth,
      payload: { title: '不应更新', version: 1 },
    });
    assert.equal(activityResponse.statusCode, 404);
    const photoResponse = await app.inject({
      method: 'DELETE',
      url: `/checkin-photos/${independentPhoto.id}`,
      headers: auth,
      payload: { checkinVersion: 1 },
    });
    assert.equal(photoResponse.statusCode, 404);
    const restoreResponse = await app.inject({
      method: 'POST',
      url: `/trash/checkin/${expiredCheckin}/restore`,
      headers: auth,
    });
    assert.equal(restoreResponse.statusCode, 404);
    const trashResponse = await app.inject({
      method: 'GET',
      url: `/trips/${data.tripId}/trash?limit=50`,
      headers: auth,
    });
    assert.equal(trashResponse.statusCode, 200);
    assert.ok(!trashResponse.body.includes(exact));
    assert.ok(!trashResponse.body.includes(after));
    assert.ok(trashResponse.body.includes(before));

    const result = await cleanup.run({ trigger: 'manual', batchSize: 20, maxBatches: 2 });
    assert.equal(result.status, 'completed');
    assert.equal(result.failedCount, 0);
    const state = await pool.query<{
      active_kept: boolean;
      before_kept: boolean;
      exact_purged: boolean;
      after_purged: boolean;
      checkin_purged: boolean;
      cascade_purged: boolean;
      active_photo_kept: boolean;
      independent_purged: boolean;
      active_trip_kept: boolean;
      active_checkin_kept: boolean;
    }>(
      `SELECT
         EXISTS (SELECT 1 FROM activities WHERE id = $1) AS active_kept,
         EXISTS (SELECT 1 FROM activities WHERE id = $2) AS before_kept,
         NOT EXISTS (SELECT 1 FROM activities WHERE id = $3) AS exact_purged,
         NOT EXISTS (SELECT 1 FROM activities WHERE id = $4) AS after_purged,
         NOT EXISTS (SELECT 1 FROM checkins WHERE id = $5) AS checkin_purged,
         NOT EXISTS (SELECT 1 FROM checkin_photos WHERE id = $6) AS cascade_purged,
         EXISTS (SELECT 1 FROM checkin_photos WHERE id = $7) AS active_photo_kept,
         NOT EXISTS (SELECT 1 FROM checkin_photos WHERE id = $8) AS independent_purged,
         EXISTS (SELECT 1 FROM trips WHERE id = $9) AS active_trip_kept,
         EXISTS (SELECT 1 FROM checkins WHERE id = $10) AS active_checkin_kept`,
      [
        activeWithStalePurge,
        before,
        exact,
        after,
        expiredCheckin,
        cascadePhoto.id,
        activePhoto.id,
        independentPhoto.id,
        data.tripId,
        activeCheckin,
      ],
    );
    assert.deepEqual(state.rows[0], {
      active_kept: true,
      before_kept: true,
      exact_purged: true,
      after_purged: true,
      checkin_purged: true,
      cascade_purged: true,
      active_photo_kept: true,
      independent_purged: true,
      active_trip_kept: true,
      active_checkin_kept: true,
    });
    assert.equal(storage.objects.has(cascadePhoto.key), false);
    assert.equal(storage.objects.has(independentPhoto.key), false);
    assert.equal(storage.objects.has(activePhoto.key), true);
  });

  it('大小批次可续跑，全局并发互斥且被业务锁占用的行会跳过而非提前记成功', async () => {
    const data = await fixture();
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      ids.push(
        await activity(data, `批处理活动${index}`, { deleted: true, expireSeconds: -index }),
      );
    }
    const first = await cleanup.run({ trigger: 'manual', batchSize: 2, maxBatches: 1 });
    assert.equal(first.batches, 1);
    assert.equal(first.scannedCount, 2);
    assert.equal(first.purgedCount, 2);
    const remaining = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM activities WHERE id = ANY($1::uuid[])',
      [ids],
    );
    assert.equal(remaining.rows[0].count, 3);

    const lockClient = await pool.connect();
    try {
      await lockClient.query('SELECT pg_advisory_lock(1834975846, 52008)');
      const concurrent = await cleanup.run({ trigger: 'scheduled', batchSize: 2, maxBatches: 2 });
      assert.equal(concurrent.status, 'skipped');
      assert.equal(concurrent.purgedCount, 0);
    } finally {
      await lockClient.query('SELECT pg_advisory_unlock(1834975846, 52008)');
      lockClient.release();
    }

    const rowClient = await pool.connect();
    try {
      await rowClient.query('BEGIN');
      await rowClient.query('SELECT id FROM activities WHERE id = $1 FOR UPDATE', [ids[2]]);
      const skipped = await cleanup.run({ trigger: 'manual', batchSize: 1, maxBatches: 3 });
      assert.equal(skipped.purgedCount, 2);
      assert.equal(skipped.skippedCount, 1);
      assert.equal(skipped.batches, 3);
    } finally {
      await rowClient.query('ROLLBACK');
      rowClient.release();
    }
    const continued = await cleanup.run({ trigger: 'manual', batchSize: 2, maxBatches: 3 });
    assert.equal(continued.status, 'completed');
    assert.equal(continued.failedCount, 0);
    const finalCount = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM activities WHERE id = ANY($1::uuid[])',
      [ids],
    );
    assert.equal(finalCount.rows[0].count, 0);
    const runs = await pool.query<{ status: string }>(
      'SELECT status FROM cleanup_runs ORDER BY started_at, id',
    );
    assert.ok(runs.rows.some((row) => row.status === 'skipped'));
    assert.ok(runs.rows.filter((row) => row.status === 'completed').length >= 3);
  });

  it('固定先删对象再删数据库，部分存储失败保留全部 DB，重试对缺失对象幂等收敛', async () => {
    const data = await fixture();
    const checkinId = await checkin(data, '部分失败打卡', {
      deleted: true,
      expireSeconds: -1,
    });
    const first = await photo(data, checkinId, { key: `private/${randomUUID()}/first.jpg` });
    const second = await photo(data, checkinId, {
      key: `private/${randomUUID()}/second.jpg`,
      sortOrder: 1,
    });
    storage.failures.set(second.key, 1);

    const failed = await cleanup.run({ trigger: 'manual', batchSize: 10, maxBatches: 1 });
    assert.equal(failed.status, 'completed_with_errors');
    assert.equal(failed.failedCount, 1);
    assert.equal(storage.objects.has(first.key), false);
    assert.equal(storage.objects.has(second.key), true);
    const beforeRetry = await pool.query(
      `SELECT
         EXISTS (SELECT 1 FROM checkins WHERE id = $1) AS checkin_kept,
         (SELECT count(*)::int FROM checkin_photos WHERE checkin_id = $1) = 2 AS photos_kept`,
      [checkinId],
    );
    assert.deepEqual(beforeRetry.rows[0], { checkin_kept: true, photos_kept: true });
    const failure = await pool.query<{
      object_type: string;
      stage: string;
      error_code: string;
      attempt_count: number;
      last_run_id: string;
    }>(
      `SELECT object_type, stage, error_code, attempt_count, last_run_id
       FROM cleanup_failures WHERE object_id = $1`,
      [checkinId],
    );
    assert.deepEqual(failure.rows[0], {
      object_type: 'checkin',
      stage: 'storage',
      error_code: 'OBJECT_STORAGE_DELETE_FAILED',
      attempt_count: 1,
      last_run_id: failed.runId,
    });

    const retry = await cleanup.run({ trigger: 'manual', batchSize: 10, maxBatches: 1 });
    assert.equal(retry.status, 'completed');
    assert.equal(retry.purgedCount, 1);
    assert.equal(storage.objects.size, 0);
    assert.equal(
      (await pool.query('SELECT count(*)::int AS count FROM checkins WHERE id = $1', [checkinId]))
        .rows[0].count,
      0,
    );
    assert.equal(
      (await pool.query('SELECT count(*)::int AS count FROM cleanup_failures')).rows[0].count,
      0,
    );
    assert.ok(storage.attempts.filter((key) => key === first.key).length >= 2);
    const audits = await pool.query(
      `SELECT action, before, after FROM audit_events
       WHERE object_id = ANY($1::uuid[]) AND action = 'purge' ORDER BY id`,
      [[checkinId, first.id, second.id]],
    );
    assert.equal(audits.rows.length, 3);
    assert.ok(audits.rows.every((row) => row.after.purged === true));
    const serializedAudit = JSON.stringify(audits.rows);
    assert.ok(!serializedAudit.includes(first.key));
    assert.ok(!serializedAudit.includes(second.key));
    assert.ok(!serializedAudit.includes(storage.bucket));
  });

  it('对象删除后数据库失败会回滚 DB 并记录阶段，移除故障后重试完成', async () => {
    const data = await fixture();
    const checkinId = await checkin(data, '数据库失败打卡', {
      deleted: true,
      expireSeconds: -1,
    });
    const target = await photo(data, checkinId);
    await pool.query(
      `CREATE FUNCTION cleanup_fail_photo_db() RETURNS trigger
       LANGUAGE plpgsql AS $$ BEGIN
         RAISE EXCEPTION 'injected DB failure with key % and token secret', OLD.object_key;
       END $$`,
    );
    await pool.query(
      `CREATE TRIGGER cleanup_fail_photo_db BEFORE DELETE ON checkin_photos
       FOR EACH ROW EXECUTE FUNCTION cleanup_fail_photo_db()`,
    );

    const failed = await cleanup.run({ trigger: 'scheduled', batchSize: 5, maxBatches: 1 });
    assert.equal(failed.status, 'completed_with_errors');
    assert.equal(storage.objects.has(target.key), false);
    assert.equal(
      (await pool.query('SELECT count(*)::int AS count FROM checkins WHERE id = $1', [checkinId]))
        .rows[0].count,
      1,
    );
    assert.equal(
      (await pool.query("SELECT count(*)::int AS count FROM audit_events WHERE action = 'purge'"))
        .rows[0].count,
      0,
    );
    const failure = await pool.query<{ stage: string; error_code: string }>(
      'SELECT stage, error_code FROM cleanup_failures WHERE object_id = $1',
      [checkinId],
    );
    assert.deepEqual(failure.rows[0], {
      stage: 'database',
      error_code: 'DATABASE_PURGE_FAILED',
    });
    assert.ok(!JSON.stringify(failureLogs).includes(target.key));
    assert.ok(!JSON.stringify(failureLogs).includes('token'));
    assert.ok(!JSON.stringify(failureLogs).includes('https://'));
    assert.ok(!JSON.stringify(failureLogs).includes('原始外部响应'));

    await pool.query('DROP TRIGGER cleanup_fail_photo_db ON checkin_photos');
    await pool.query('DROP FUNCTION cleanup_fail_photo_db()');
    const retry = await cleanup.run({ trigger: 'manual', batchSize: 5, maxBatches: 1 });
    assert.equal(retry.status, 'completed');
    assert.equal(retry.failedCount, 0);
    assert.equal(
      (await pool.query('SELECT count(*)::int AS count FROM checkins WHERE id = $1', [checkinId]))
        .rows[0].count,
      0,
    );
    assert.equal(
      (await pool.query('SELECT count(*)::int AS count FROM cleanup_failures')).rows[0].count,
      0,
    );
  });

  it('持续失败不阻塞其他对象，退避有界且运行与日志证据可定位、不泄露敏感响应', async () => {
    const data = await fixture();
    const failingCheckin = await checkin(data, '持续失败父打卡');
    const healthyCheckin = await checkin(data, '同批正常父打卡');
    const failing = await photo(data, failingCheckin, {
      deleted: true,
      expireSeconds: -1,
      key: `private/${randomUUID()}/persistent-secret-key.jpg`,
    });
    const healthy = await photo(data, healthyCheckin, {
      deleted: true,
      expireSeconds: -1,
    });
    storage.failures.set(failing.key, 10);
    const interruptedRunId = randomUUID();
    await pool.query(
      `INSERT INTO cleanup_runs (id, trigger_source, status, batch_size, max_batches)
       VALUES ($1, 'scheduled', 'running', 10, 1)`,
      [interruptedRunId],
    );
    const bounded = new CleanupService(cleanupRepository, storage, {
      retryBaseSeconds: 60,
      retryMaxSeconds: 120,
      logger: {
        error(event) {
          failureLogs.push(event);
        },
        warn() {},
      },
    });

    const first = await bounded.run({ trigger: 'scheduled', batchSize: 2, maxBatches: 1 });
    assert.equal(first.status, 'completed_with_errors');
    assert.equal(first.failedCount, 1);
    assert.equal(first.purgedCount, 1);
    assert.equal(storage.objects.has(healthy.key), false);
    assert.equal(
      (await pool.query('SELECT status FROM cleanup_runs WHERE id = $1', [interruptedRunId]))
        .rows[0].status,
      'interrupted',
    );
    const firstFailure = await pool.query<{
      attempt_count: number;
      next_retry_at: string;
      last_run_id: string;
    }>(
      `SELECT attempt_count, next_retry_at, last_run_id FROM cleanup_failures
       WHERE object_type = 'checkin_photo' AND object_id = $1`,
      [failing.id],
    );
    assert.equal(firstFailure.rows[0].attempt_count, 1);
    assert.equal(firstFailure.rows[0].last_run_id, first.runId);
    assert.ok(Date.parse(firstFailure.rows[0].next_retry_at) > Date.now());

    const deferred = await bounded.run({ trigger: 'scheduled', batchSize: 2, maxBatches: 1 });
    assert.equal(deferred.status, 'completed');
    assert.equal(deferred.scannedCount, 0);
    await pool.query('UPDATE cleanup_failures SET next_retry_at = now() WHERE object_id = $1', [
      failing.id,
    ]);
    const second = await bounded.run({ trigger: 'manual', batchSize: 2, maxBatches: 1 });
    assert.equal(second.status, 'completed_with_errors');
    const secondFailure = await pool.query<{
      attempt_count: number;
      next_retry_at: string;
      last_run_id: string;
    }>(
      'SELECT attempt_count, next_retry_at, last_run_id FROM cleanup_failures WHERE object_id = $1',
      [failing.id],
    );
    assert.equal(secondFailure.rows[0].attempt_count, 2);
    assert.equal(secondFailure.rows[0].last_run_id, second.runId);
    assert.ok(Date.parse(secondFailure.rows[0].next_retry_at) > Date.now());
    assert.ok(Date.parse(secondFailure.rows[0].next_retry_at) <= Date.now() + 121_000);
    const logs = JSON.stringify(failureLogs);
    assert.ok(logs.includes(first.runId));
    assert.ok(logs.includes(second.runId));
    assert.ok(logs.includes('OBJECT_STORAGE_DELETE_FAILED'));
    assert.ok(!logs.includes(failing.key));
    assert.ok(!logs.includes('https://'));
    assert.ok(!logs.includes('token'));
    assert.ok(!logs.includes('原始外部响应'));
    assert.ok(
      (await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM cleanup_runs'))
        .rows[0].count >= 4,
    );
  });

  it('共享地点在活跃或其他回收对象仍引用时绝不删除，无引用后才清理', async () => {
    const data = await fixture();
    const activeCheckin = await checkin(data, '活跃引用地点');
    const expiredActivity = await activity(data, '到期活动共享活跃地点', {
      deleted: true,
      expireSeconds: -1,
    });
    const secondPlace = await pool.query<{ id: string }>(
      `INSERT INTO places (trip_id, source, name, coordinate_system, location)
       VALUES ($1, 'manual', '回收对象共享地点', 'WGS84', ST_GeogFromText('POINT(121 31)'))
       RETURNING id`,
      [data.tripId],
    );
    const expiredCheckin = await checkin(data, '到期打卡共享回收地点', {
      deleted: true,
      expireSeconds: -1,
      placeId: secondPlace.rows[0].id,
    });
    const retainedCheckin = await checkin(data, '未到期回收打卡引用地点', {
      deleted: true,
      expireSeconds: 3600,
      placeId: secondPlace.rows[0].id,
    });
    const thirdPlace = await pool.query<{ id: string }>(
      `INSERT INTO places (trip_id, source, name, coordinate_system, location)
       VALUES ($1, 'manual', '最终无引用地点', 'WGS84', ST_GeogFromText('POINT(122 32)'))
       RETURNING id`,
      [data.tripId],
    );
    const orphanActivity = await activity(data, '无引用地点活动', {
      deleted: true,
      expireSeconds: -2,
      placeId: thirdPlace.rows[0].id,
    });
    const orphanCheckin = await checkin(data, '无引用地点打卡', {
      deleted: true,
      expireSeconds: -2,
      placeId: thirdPlace.rows[0].id,
    });

    const result = await cleanup.run({ trigger: 'manual', batchSize: 2, maxBatches: 5 });
    assert.equal(result.status, 'completed');
    const state = await pool.query<{
      active_kept: boolean;
      active_place_kept: boolean;
      recycled_kept: boolean;
      recycled_place_kept: boolean;
      orphan_objects_purged: boolean;
      orphan_place_purged: boolean;
    }>(
      `SELECT
         EXISTS (SELECT 1 FROM checkins WHERE id = $1) AS active_kept,
         EXISTS (SELECT 1 FROM places WHERE id = $2) AS active_place_kept,
         EXISTS (SELECT 1 FROM checkins WHERE id = $3) AS recycled_kept,
         EXISTS (SELECT 1 FROM places WHERE id = $4) AS recycled_place_kept,
         NOT EXISTS (SELECT 1 FROM activities WHERE id = $5)
           AND NOT EXISTS (SELECT 1 FROM checkins WHERE id = $6)
           AND NOT EXISTS (SELECT 1 FROM activities WHERE id = $7)
           AND NOT EXISTS (SELECT 1 FROM checkins WHERE id = $8) AS orphan_objects_purged,
         NOT EXISTS (SELECT 1 FROM places WHERE id = $9) AS orphan_place_purged`,
      [
        activeCheckin,
        data.placeId,
        retainedCheckin,
        secondPlace.rows[0].id,
        expiredActivity,
        expiredCheckin,
        orphanActivity,
        orphanCheckin,
        thirdPlace.rows[0].id,
      ],
    );
    assert.deepEqual(state.rows[0], {
      active_kept: true,
      active_place_kept: true,
      recycled_kept: true,
      recycled_place_kept: true,
      orphan_objects_purged: true,
      orphan_place_purged: true,
    });
  });

  it('整旅行清理覆盖独立与级联照片，权限无残留且白名单审计历史保留', async () => {
    const data = await fixture();
    const member = await users.findOrCreateWechatUser({ openid: 'cleanup-member' });
    const membership = await pool.query<{ id: string }>(
      `INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member') RETURNING id`,
      [data.tripId, member.id],
    );
    await pool.query(
      `INSERT INTO invitations (trip_id, token_hash, inviter_user_id, expires_at)
       VALUES ($1, $2, $3, now() + interval '1 day')`,
      [data.tripId, 'c'.repeat(64), owner.id],
    );
    const cascadeCheckin = await checkin(data, '级联打卡');
    await pool.query('INSERT INTO checkin_companions (checkin_id, membership_id) VALUES ($1, $2)', [
      cascadeCheckin,
      membership.rows[0].id,
    ]);
    const cascadePhoto = await photo(data, cascadeCheckin, {
      key: `private/${randomUUID()}/cascade.jpg`,
    });
    const independentCheckin = await checkin(data, '此前独立删除打卡', {
      deleted: true,
      expireSeconds: 3600,
    });
    const independentPhoto = await photo(data, independentCheckin, {
      deleted: true,
      expireSeconds: 3600,
      key: `private/${randomUUID()}/independent.jpg`,
    });
    const independentActivity = await activity(data, '此前独立删除活动', {
      deleted: true,
      expireSeconds: 3600,
    });
    await trips.deleteTrip(owner.id, data.tripId, 1, 'cleanup-trip-delete');
    await pool.query('UPDATE trips SET purge_after = now() WHERE id = $1', [data.tripId]);
    const auditBefore = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM audit_events WHERE trip_id = $1',
      [data.tripId],
    );
    assert.ok(auditBefore.rows[0].count >= 2);

    const result = await cleanup.run({ trigger: 'scheduled', batchSize: 10, maxBatches: 2 });
    assert.equal(result.status, 'completed');
    assert.equal(result.purgedCount, 1);
    const state = await pool.query<{
      trip_purged: boolean;
      children_purged: boolean;
      permissions_purged: boolean;
      companions_purged: boolean;
      days_purged: boolean;
      places_purged: boolean;
    }>(
      `SELECT
         NOT EXISTS (SELECT 1 FROM trips WHERE id = $1) AS trip_purged,
         NOT EXISTS (SELECT 1 FROM checkins WHERE trip_id = $1)
           AND NOT EXISTS (SELECT 1 FROM activities WHERE trip_id = $1)
           AND NOT EXISTS (SELECT 1 FROM checkin_photos p JOIN checkins c ON c.id = p.checkin_id
                           WHERE c.trip_id = $1) AS children_purged,
         NOT EXISTS (SELECT 1 FROM memberships WHERE trip_id = $1)
           AND NOT EXISTS (SELECT 1 FROM invitations WHERE trip_id = $1) AS permissions_purged,
         NOT EXISTS (SELECT 1 FROM checkin_companions WHERE membership_id = $2) AS companions_purged,
         NOT EXISTS (SELECT 1 FROM trip_days WHERE trip_id = $1) AS days_purged,
         NOT EXISTS (SELECT 1 FROM places WHERE trip_id = $1) AS places_purged`,
      [data.tripId, membership.rows[0].id],
    );
    assert.deepEqual(state.rows[0], {
      trip_purged: true,
      children_purged: true,
      permissions_purged: true,
      companions_purged: true,
      days_purged: true,
      places_purged: true,
    });
    assert.equal(storage.objects.has(cascadePhoto.key), false);
    assert.equal(storage.objects.has(independentPhoto.key), false);
    const audits = await pool.query<{
      count: number;
      purge_count: number;
      detached_count: number;
      serialized: string;
    }>(
      `SELECT count(*)::int AS count,
              count(*) FILTER (WHERE action = 'purge')::int AS purge_count,
              count(*) FILTER (WHERE trip_id IS NULL)::int AS detached_count,
              COALESCE(string_agg(concat_ws(' ', action, before::text, after::text), ' '), '') AS serialized
       FROM audit_events WHERE object_id = ANY($1::uuid[]) OR trip_id = $2`,
      [
        [
          data.tripId,
          cascadeCheckin,
          independentCheckin,
          independentActivity,
          cascadePhoto.id,
          independentPhoto.id,
        ],
        data.tripId,
      ],
    );
    assert.ok(audits.rows[0].count >= auditBefore.rows[0].count + 6);
    assert.ok(audits.rows[0].purge_count >= 6);
    assert.equal(audits.rows[0].detached_count, audits.rows[0].count);
    assert.ok(!audits.rows[0].serialized.includes(cascadePhoto.key));
    assert.ok(!audits.rows[0].serialized.includes(independentPhoto.key));
    assert.ok(!audits.rows[0].serialized.includes(storage.bucket));
  });

  it('对象删除尚未完成时运行保持 running，完成前不记成功且重叠任务安全跳过', async () => {
    const data = await fixture();
    const checkinId = await checkin(data, '运行状态打卡', { deleted: true, expireSeconds: -1 });
    const target = await photo(data, checkinId);
    let notifyEntered!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      notifyEntered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    storage.beforeRemove = async (key) => {
      if (key === target.key) {
        notifyEntered();
        await gate;
      }
    };
    const pending = cleanup.run({ trigger: 'scheduled', batchSize: 5, maxBatches: 1 });
    let runningStatus: string | undefined;
    let finishedAt: unknown = 'unread';
    let overlapStatus: string | undefined;
    try {
      await entered;
      const running = await pool.query<{ status: string; finished_at: unknown }>(
        `SELECT status, finished_at FROM cleanup_runs
         WHERE status = 'running' ORDER BY started_at DESC LIMIT 1`,
      );
      runningStatus = running.rows[0]?.status;
      finishedAt = running.rows[0]?.finished_at;
      const overlap = await cleanup.run({ trigger: 'manual', batchSize: 5, maxBatches: 1 });
      overlapStatus = overlap.status;
    } finally {
      release();
      storage.beforeRemove = undefined;
    }
    const result = await pending;
    assert.equal(runningStatus, 'running');
    assert.equal(finishedAt, null);
    assert.equal(overlapStatus, 'skipped');
    assert.equal(result.status, 'completed');
    assert.equal(result.purgedCount, 1);
    assert.equal(
      (await pool.query('SELECT count(*)::int AS count FROM checkins WHERE id = $1', [checkinId]))
        .rows[0].count,
      0,
    );
  });
});
