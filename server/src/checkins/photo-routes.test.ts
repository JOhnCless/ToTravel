import 'dotenv/config';

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { buildApp } from '../app.js';
import { AuthError } from '../auth/errors.js';
import { PostgresUserRepository } from '../auth/postgres-user-repository.js';
import type { AuthUser } from '../auth/types.js';
import { loadConfig } from '../config.js';
import { DomainError } from '../errors.js';
import { PostgresIdempotencyRepository } from '../idempotency/postgres-idempotency-repository.js';
import type {
  PhotoStorage,
  PhotoUploadRequest,
  StoredObjectMetadata,
} from '../storage/photo-storage.js';
import { PostgresTripRepository } from '../trips/postgres-trip-repository.js';
import { TripService } from '../trips/trip-service.js';
import { CheckinService } from './checkin-service.js';
import { PhotoService } from './photo-service.js';
import { PostgresCheckinRepository } from './postgres-checkin-repository.js';
import type { Checkin, CheckinListPage } from './types.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

class FakePhotoStorage implements PhotoStorage {
  readonly bucket = 'test-private-bucket';
  readonly maxPhotoBytes = 2 * 1024 * 1024;
  readonly objects = new Map<string, StoredObjectMetadata>();
  failSigning = false;

  async createUploadUrl(input: PhotoUploadRequest) {
    if (this.failSigning) throw new DomainError('DEPENDENCY_UNAVAILABLE', '存储不可用', 503);
    const extension =
      input.mimeType === 'image/jpeg' ? 'jpg' : input.mimeType === 'image/png' ? 'png' : 'webp';
    const objectKey = `trips/${input.tripId}/checkins/${input.checkinId}/photos/${input.photoId}.${extension}`;
    return {
      photoId: input.photoId,
      objectKey,
      uploadUrl: `https://storage.test/${objectKey}?signature=temporary`,
      expiresAt: '2027-01-01T00:05:00.000Z',
    };
  }

  async head(objectKey: string) {
    return this.objects.get(objectKey) ?? null;
  }

  async createDownloadUrl(objectKey: string) {
    return `https://storage.test/${objectKey}?readSignature=temporary`;
  }

  async remove(objectKey: string) {
    this.objects.delete(objectKey);
  }
}

describe('照片预签名、确认与发布', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 6 });
  const users = new PostgresUserRepository(pool);
  const trips = new TripService(new PostgresTripRepository(pool));
  const storage = new FakePhotoStorage();
  const repository = new PostgresCheckinRepository(pool);
  const idempotency = new PostgresIdempotencyRepository(pool);
  const checkins = new CheckinService(repository, idempotency, storage);
  const photos = new PhotoService(repository, idempotency, storage);
  const authenticatedUsers = new Map<string, AuthUser>();
  let app: FastifyInstance;
  let owner: AuthUser;
  let outsider: AuthUser;
  let tripId: string;
  let dayId: string;
  let placeId: string;
  let counter = 0;

  before(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }), {
      authenticator: {
        async authenticate(token) {
          const user = authenticatedUsers.get(token);
          if (!user) throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
          return {
            sessionId: 'daf3c522-9db3-426e-9b39-3bd7f122dc9c',
            familyId: 'a3a2dd7c-f3f3-4d9e-b9e7-1b016f5f95d5',
            user,
          };
        },
      },
      checkinService: checkins,
      photoService: photos,
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'photo-owner' });
    outsider = await users.findOrCreateWechatUser({ openid: 'photo-outsider' });
    authenticatedUsers.clear();
    authenticatedUsers.set('owner-token', owner);
    authenticatedUsers.set('outsider-token', outsider);
    const trip = await trips.createTrip(owner.id, {
      name: '照片旅行',
      destinationName: '杭州',
      startDate: '2027-02-01',
      endDate: '2027-02-01',
    });
    tripId = trip.id;
    dayId = (
      await pool.query<{ id: string }>('SELECT id FROM trip_days WHERE trip_id = $1', [tripId])
    ).rows[0].id;
    placeId = (
      await pool.query<{ id: string }>(
        `INSERT INTO places (trip_id, source, name, coordinate_system, location, created_by)
         VALUES ($1, 'manual', '照片地点', 'WGS84', ST_GeogFromText('POINT(120 30)'), $2)
         RETURNING id`,
        [tripId, owner.id],
      )
    ).rows[0].id;
    storage.objects.clear();
    storage.failSigning = false;
    counter = 0;
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  function request(
    token: string,
    method: 'GET' | 'POST',
    url: string,
    payload?: unknown,
    key?: string,
  ) {
    return app.inject({
      method,
      url,
      headers: {
        authorization: `Bearer ${token}`,
        ...(key ? { 'idempotency-key': key } : {}),
      },
      payload: payload as Record<string, unknown> | undefined,
    });
  }

  async function createDraft(token = 'owner-token'): Promise<Checkin> {
    const response = await request(
      token,
      'POST',
      `/trips/${tripId}/checkins`,
      {
        tripDayId: dayId,
        type: 'food',
        title: '照片打卡',
        placeId,
        occurredOn: '2027-02-01',
        occurredTimeLocal: '12:00',
        occurredTimezone: 'Asia/Shanghai',
      },
      `create-${++counter}`,
    );
    assert.equal(response.statusCode, 201, response.body);
    return response.json<Checkin>();
  }

  function files(count = 1) {
    return Array.from({ length: count }, (_, index) => ({
      fileName: `photo-${index}.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: 1024 + index,
    }));
  }

  async function sign(checkinId: string, count = 1, key = `sign-${++counter}`) {
    const response = await request(
      'owner-token',
      'POST',
      `/checkins/${checkinId}/photos/upload-url`,
      { files: files(count) },
      key,
    );
    return response;
  }

  it('签发短时单对象地址并幂等保留照片记录，不返回永久凭据', async () => {
    const checkin = await createDraft();
    const first = await sign(checkin.id, 2, 'same-sign');
    assert.equal(first.statusCode, 200, first.body);
    const targets = first.json<{
      data: { photoId: string; objectKey: string; uploadUrl: string }[];
    }>().data;
    assert.equal(targets.length, 2);
    for (const target of targets) {
      assert.ok(
        target.objectKey.includes(
          `trips/${tripId}/checkins/${checkin.id}/photos/${target.photoId}`,
        ),
      );
      assert.ok(!target.uploadUrl.includes('test-secret'));
    }
    const replay = await sign(checkin.id, 2, 'same-sign');
    assert.deepEqual(replay.json(), first.json());
    const changed = await request(
      'owner-token',
      'POST',
      `/checkins/${checkin.id}/photos/upload-url`,
      { files: files(1) },
      'same-sign',
    );
    assert.equal(changed.statusCode, 409);
    const rows = await pool.query<{ count: number; status: string }>(
      'SELECT count(*)::int AS count, min(status::text) AS status FROM checkin_photos WHERE checkin_id = $1',
      [checkin.id],
    );
    assert.deepEqual(rows.rows[0], { count: 2, status: 'pending' });
    const outside = await request(
      'outsider-token',
      'POST',
      `/checkins/${checkin.id}/photos/upload-url`,
      { files: files() },
      'outside-sign',
    );
    assert.equal(outside.statusCode, 404);
  });

  it('对象缺失和大小不符不发布，部分确认后全部成功才正式发布', async () => {
    const checkin = await createDraft();
    const targets = (await sign(checkin.id, 2)).json<{
      data: { photoId: string; objectKey: string }[];
    }>().data;
    const uploads = targets.map((target, index) => ({
      photoId: target.photoId,
      objectKey: target.objectKey,
      sizeBytes: 1024 + index,
      width: 1200,
      height: 800,
    }));
    const missing = await request(
      'owner-token',
      'POST',
      `/checkins/${checkin.id}/photos/confirm`,
      { uploads: [uploads[0]] },
      'confirm-missing',
    );
    assert.equal(missing.statusCode, 400, missing.body);
    assert.equal(missing.json().error.code, 'UPLOAD_NOT_FOUND', missing.body);

    storage.objects.set(targets[0].objectKey, { sizeBytes: 999, mimeType: 'image/jpeg' });
    const mismatch = await request(
      'owner-token',
      'POST',
      `/checkins/${checkin.id}/photos/confirm`,
      { uploads: [uploads[0]] },
      'confirm-mismatch',
    );
    assert.equal(mismatch.statusCode, 400);
    storage.objects.set(targets[0].objectKey, { sizeBytes: 1024, mimeType: 'image/jpeg' });
    const partial = await request(
      'owner-token',
      'POST',
      `/checkins/${checkin.id}/photos/confirm`,
      { uploads: [uploads[0]] },
      'confirm-partial',
    );
    assert.equal(partial.statusCode, 200, partial.body);
    assert.equal(partial.json<Checkin>().status, 'draft');
    assert.equal(partial.json<Checkin>().version, 1);

    storage.objects.set(targets[1].objectKey, { sizeBytes: 1025, mimeType: 'image/jpeg' });
    const published = await request(
      'owner-token',
      'POST',
      `/checkins/${checkin.id}/photos/confirm`,
      { uploads: [uploads[1]] },
      'confirm-final',
    );
    assert.equal(published.statusCode, 200, published.body);
    assert.equal(published.json<Checkin>().status, 'published');
    assert.equal(published.json<Checkin>().version, 2);
    assert.ok(
      published.json<Checkin>().photos.every((photo) => photo.status === 'uploaded' && photo.url),
    );
    assert.ok(!published.body.includes('objectKey'));
    const photoAudits = await pool.query<{
      before: { status: string; photoCount: number; uploadedPhotoCount: number };
      after: { status: string; photoCount: number; uploadedPhotoCount: number };
      request_id: string;
    }>(
      `SELECT before, after, request_id FROM audit_events
       WHERE object_id = $1 AND action = 'photos_confirm' ORDER BY id`,
      [checkin.id],
    );
    assert.equal(photoAudits.rowCount, 2);
    assert.deepEqual(photoAudits.rows[0].before, {
      status: 'draft',
      photoCount: 2,
      uploadedPhotoCount: 0,
    });
    assert.equal(photoAudits.rows[0].after.uploadedPhotoCount, 1);
    assert.deepEqual(photoAudits.rows[1].before, {
      status: 'draft',
      photoCount: 2,
      uploadedPhotoCount: 1,
    });
    assert.equal(photoAudits.rows[1].after.uploadedPhotoCount, 2);
    assert.ok(photoAudits.rows.every((audit) => audit.request_id.length > 0));
    const replay = await request(
      'owner-token',
      'POST',
      `/checkins/${checkin.id}/photos/confirm`,
      { uploads: [uploads[1]] },
      'confirm-final',
    );
    assert.equal(replay.json<Checkin>().id, checkin.id);
    const count = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM checkin_photos WHERE checkin_id = $1',
      [checkin.id],
    );
    assert.equal(count.rows[0].count, 2);
    const list = await request('owner-token', 'GET', `/trips/${tripId}/checkins`);
    assert.equal(list.json<CheckinListPage>().data.length, 1);
  });

  it('photos_confirm 审计写入失败时回滚照片、打卡和审计变更', async () => {
    const checkin = await createDraft();
    const target = (await sign(checkin.id, 1)).json<{
      data: { photoId: string; objectKey: string }[];
    }>().data[0];
    storage.objects.set(target.objectKey, { sizeBytes: 1024, mimeType: 'image/jpeg' });
    const auditsBefore = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM audit_events WHERE object_id = $1',
      [checkin.id],
    );
    try {
      await pool.query(`
        CREATE FUNCTION photo_routes_fail_photos_confirm_audit() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'injected photos_confirm audit failure';
        END;
        $$;
        CREATE TRIGGER photo_routes_fail_photos_confirm_audit
          BEFORE INSERT ON audit_events FOR EACH ROW
          WHEN (NEW.action = 'photos_confirm')
          EXECUTE FUNCTION photo_routes_fail_photos_confirm_audit();
      `);
      const failed = await request(
        'owner-token',
        'POST',
        `/checkins/${checkin.id}/photos/confirm`,
        {
          uploads: [
            {
              photoId: target.photoId,
              objectKey: target.objectKey,
              sizeBytes: 1024,
              width: 1200,
              height: 800,
            },
          ],
        },
        'confirm-audit-failure',
      );
      assert.equal(failed.statusCode, 500, failed.body);
      assert.equal(failed.json().error.code, 'INTERNAL_ERROR');

      const photo = await pool.query<{
        status: string;
        sizeBytes: number;
        width: number | null;
        height: number | null;
      }>(
        `SELECT status::text AS status, size_bytes::int AS "sizeBytes", width, height
         FROM checkin_photos WHERE id = $1`,
        [target.photoId],
      );
      assert.deepEqual(photo.rows[0], {
        status: 'pending',
        sizeBytes: 1024,
        width: null,
        height: null,
      });
      const state = await pool.query<{ status: string; version: number; unpublished: boolean }>(
        `SELECT status::text AS status, version, published_at IS NULL AS unpublished
         FROM checkins WHERE id = $1`,
        [checkin.id],
      );
      assert.deepEqual(state.rows[0], { status: 'draft', version: 1, unpublished: true });
      const auditsAfter = await pool.query<{ count: number; photosConfirm: number }>(
        `SELECT count(*)::int AS count,
                count(*) FILTER (WHERE action = 'photos_confirm')::int AS "photosConfirm"
         FROM audit_events WHERE object_id = $1`,
        [checkin.id],
      );
      assert.deepEqual(auditsAfter.rows[0], {
        count: auditsBefore.rows[0].count,
        photosConfirm: 0,
      });
    } finally {
      await pool.query(`
        DROP TRIGGER IF EXISTS photo_routes_fail_photos_confirm_audit ON audit_events;
        DROP FUNCTION IF EXISTS photo_routes_fail_photos_confirm_audit();
      `);
    }
  });

  it('拒绝超过 9 张、桶路径注入和跨打卡照片确认', async () => {
    const first = await createDraft();
    const second = await createDraft();
    assert.equal((await sign(first.id, 9)).statusCode, 200);
    const extra = await sign(first.id, 1);
    assert.equal(extra.statusCode, 400);
    const other = (await sign(second.id, 1)).json<{
      data: { photoId: string; objectKey: string }[];
    }>().data[0];
    storage.objects.set(other.objectKey, { sizeBytes: 1024, mimeType: 'image/jpeg' });
    for (const upload of [
      { photoId: other.photoId, objectKey: 'other-bucket/arbitrary.jpg', sizeBytes: 1024 },
      { photoId: other.photoId, objectKey: other.objectKey, sizeBytes: 1024 },
    ]) {
      const response = await request(
        'owner-token',
        'POST',
        `/checkins/${first.id}/photos/confirm`,
        { uploads: [upload] },
        `invalid-confirm-${++counter}`,
      );
      assert.equal(response.statusCode, 400);
    }
    const counts = await pool.query<{ first: number; second: number }>(
      `SELECT
         (SELECT count(*)::int FROM checkin_photos WHERE checkin_id = $1) AS first,
         (SELECT count(*)::int FROM checkin_photos WHERE checkin_id = $2) AS second`,
      [first.id, second.id],
    );
    assert.deepEqual(counts.rows[0], { first: 9, second: 1 });
  });

  it('存储签发失败不残留照片记录，非法 MIME 和大小在签发前拒绝', async () => {
    const checkin = await createDraft();
    storage.failSigning = true;
    const failed = await sign(checkin.id, 1);
    assert.equal(failed.statusCode, 503);
    storage.failSigning = false;
    const invalidMime = await request(
      'owner-token',
      'POST',
      `/checkins/${checkin.id}/photos/upload-url`,
      { files: [{ fileName: 'x.gif', mimeType: 'image/gif', sizeBytes: 100 }] },
      'invalid-mime',
    );
    assert.equal(invalidMime.statusCode, 400);
    const oversized = await request(
      'owner-token',
      'POST',
      `/checkins/${checkin.id}/photos/upload-url`,
      {
        files: [
          { fileName: 'x.jpg', mimeType: 'image/jpeg', sizeBytes: storage.maxPhotoBytes + 1 },
        ],
      },
      'oversized',
    );
    assert.equal(oversized.statusCode, 400);
    const rows = await pool.query('SELECT id FROM checkin_photos WHERE checkin_id = $1', [
      checkin.id,
    ]);
    assert.equal(rows.rowCount, 0);
  });
});
