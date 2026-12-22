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
import { PostgresIdempotencyRepository } from '../idempotency/postgres-idempotency-repository.js';
import { PostgresTripRepository } from '../trips/postgres-trip-repository.js';
import { TripService } from '../trips/trip-service.js';
import { CheckinService } from './checkin-service.js';
import { PostgresCheckinRepository } from './postgres-checkin-repository.js';
import type { Checkin } from './types.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('打卡编辑、照片删除与级联软删除', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 8 });
  const users = new PostgresUserRepository(pool);
  const tripRepository = new PostgresTripRepository(pool);
  const trips = new TripService(tripRepository);
  const repository = new PostgresCheckinRepository(pool);
  const checkins = new CheckinService(repository, new PostgresIdempotencyRepository(pool));
  const authenticatedUsers = new Map<string, AuthUser>();
  let app: FastifyInstance;
  let owner: AuthUser;
  let member: AuthUser;
  let removed: AuthUser;
  let tripId: string;
  let tripVersion: number;
  let dayId: string;
  let placeId: string;
  let otherPlaceId: string;
  let ownerMembershipId: string;
  let memberMembershipId: string;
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
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'maintenance-owner', nickname: '所有者' });
    member = await users.findOrCreateWechatUser({ openid: 'maintenance-member', nickname: '成员' });
    removed = await users.findOrCreateWechatUser({ openid: 'maintenance-removed' });
    authenticatedUsers.clear();
    authenticatedUsers.set('owner-token', owner);
    authenticatedUsers.set('member-token', member);
    authenticatedUsers.set('removed-token', removed);
    const trip = await trips.createTrip(owner.id, {
      name: '编辑旅行',
      destinationName: '杭州',
      startDate: '2027-02-01',
      endDate: '2027-02-02',
    });
    tripId = trip.id;
    tripVersion = trip.version;
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      tripId,
      member.id,
    ]);
    await pool.query(
      `INSERT INTO memberships (trip_id, user_id, role, active, left_at)
       VALUES ($1, $2, 'member', false, now())`,
      [tripId, removed.id],
    );
    const memberships = await pool.query<{ id: string; user_id: string }>(
      'SELECT id, user_id FROM memberships WHERE trip_id = $1',
      [tripId],
    );
    ownerMembershipId = memberships.rows.find((row) => row.user_id === owner.id)!.id;
    memberMembershipId = memberships.rows.find((row) => row.user_id === member.id)!.id;
    dayId = (
      await pool.query<{ id: string }>(
        'SELECT id FROM trip_days WHERE trip_id = $1 ORDER BY trip_date LIMIT 1',
        [tripId],
      )
    ).rows[0].id;
    placeId = (
      await pool.query<{ id: string }>(
        `INSERT INTO places (trip_id, source, name, coordinate_system, location, created_by)
         VALUES ($1, 'manual', '原地点', 'WGS84', ST_GeogFromText('POINT(120 30)'), $2)
         RETURNING id`,
        [tripId, owner.id],
      )
    ).rows[0].id;
    const otherTrip = await trips.createTrip(owner.id, {
      name: '另一旅行',
      destinationName: '上海',
      startDate: '2027-03-01',
      endDate: '2027-03-01',
    });
    otherPlaceId = (
      await pool.query<{ id: string }>(
        `INSERT INTO places (trip_id, source, name, coordinate_system, location, created_by)
         VALUES ($1, 'manual', '跨旅行地点', 'WGS84', ST_GeogFromText('POINT(121 31)'), $2)
         RETURNING id`,
        [otherTrip.id, owner.id],
      )
    ).rows[0].id;
    counter = 0;
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  function request(
    token: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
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

  async function create(status: 'draft' | 'published' = 'published', photos = 1): Promise<Checkin> {
    const created = await request(
      'owner-token',
      'POST',
      `/trips/${tripId}/checkins`,
      {
        tripDayId: dayId,
        type: 'food',
        title: '原标题',
        note: '原笔记',
        rating: 4,
        placeId,
        occurredOn: '2027-02-01',
        occurredTimeLocal: '12:00',
        occurredTimezone: 'Asia/Shanghai',
        companionMembershipIds: [ownerMembershipId],
      },
      `maintenance-create-${++counter}`,
    );
    assert.equal(created.statusCode, 201, created.body);
    const checkin = created.json<Checkin>();
    for (let index = 0; index < photos; index += 1) {
      await pool.query(
        `INSERT INTO checkin_photos (
           checkin_id, storage_bucket, object_key, mime_type, size_bytes, sort_order, status
         ) VALUES ($1, 'private', $2, 'image/jpeg', 1024, $3, 'uploaded')`,
        [checkin.id, `trips/${tripId}/checkins/${checkin.id}/photos/${index}.jpg`, index],
      );
    }
    if (status === 'published') {
      await pool.query(
        `UPDATE checkins SET status = 'published', published_at = now() WHERE id = $1`,
        [checkin.id],
      );
    }
    return (await request('owner-token', 'GET', `/checkins/${checkin.id}`)).json<Checkin>();
  }

  it('成员合并编辑并写白名单审计，旧版本和跨旅行关联不能覆盖最新内容', async () => {
    const checkin = await create();
    const updated = await request('member-token', 'PATCH', `/checkins/${checkin.id}`, {
      title: '  新标题  ',
      note: null,
      rating: null,
      occurredTimeLocal: '13:45',
      companionMembershipIds: [memberMembershipId],
      version: checkin.version,
    });
    assert.equal(updated.statusCode, 200, updated.body);
    const current = updated.json<Checkin>();
    assert.equal(current.title, '新标题');
    assert.equal(current.note, null);
    assert.equal(current.rating, null);
    assert.equal(current.placeId, placeId);
    assert.equal(current.occurredAt, '2027-02-01T05:45:00.000Z');
    assert.deepEqual(
      current.companions.map((item) => item.membershipId),
      [memberMembershipId],
    );
    assert.equal(current.version, checkin.version + 1);
    const conflict = await request('owner-token', 'PATCH', `/checkins/${checkin.id}`, {
      title: '不应覆盖',
      version: checkin.version,
    });
    assert.equal(conflict.statusCode, 409);
    assert.equal(conflict.json().error.current.title, '新标题');
    const crossTrip = await request('member-token', 'PATCH', `/checkins/${checkin.id}`, {
      placeId: otherPlaceId,
      version: current.version,
    });
    assert.equal(crossTrip.statusCode, 400);
    assert.equal(
      (
        await request('removed-token', 'PATCH', `/checkins/${checkin.id}`, {
          title: '不可见',
          version: current.version,
        })
      ).statusCode,
      404,
    );
    const audit = await pool.query<{
      before: { title: string };
      after: { title: string; companionMembershipIds: string[] };
      actor_display: { nickname: string };
    }>(
      `SELECT before, after, actor_display FROM audit_events
       WHERE object_id = $1 AND action = 'update' ORDER BY id DESC LIMIT 1`,
      [checkin.id],
    );
    assert.equal(audit.rows[0].before.title, '原标题');
    assert.equal(audit.rows[0].after.title, '新标题');
    assert.deepEqual(audit.rows[0].after.companionMembershipIds, [memberMembershipId]);
    assert.equal(audit.rows[0].actor_display.nickname, '成员');
    assert.ok(!JSON.stringify(audit.rows[0]).includes('object_key'));
    assert.ok(!JSON.stringify(audit.rows[0]).includes('storage_bucket'));
  });

  it('两名有效成员基于同一版本并发编辑时仅一个写入成功', async () => {
    const checkin = await create();
    const updates = [
      { token: 'owner-token', title: '所有者并发修改' },
      { token: 'member-token', title: '成员并发修改' },
    ] as const;

    const responses = await Promise.all(
      updates.map(({ token, title }) =>
        request(token, 'PATCH', `/checkins/${checkin.id}`, {
          title,
          version: checkin.version,
        }),
      ),
    );

    assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 409]);
    const winnerIndex = responses.findIndex((response) => response.statusCode === 200);
    const loserIndex = responses.findIndex((response) => response.statusCode === 409);
    const winner = responses[winnerIndex].json<Checkin>();
    const conflict = responses[loserIndex].json<{ error: { code: string; current: Checkin } }>();
    assert.equal(winner.title, updates[winnerIndex].title);
    assert.equal(winner.version, checkin.version + 1);
    assert.equal(conflict.error.code, 'VERSION_CONFLICT');
    assert.deepEqual(conflict.error.current, winner);

    const stored = await pool.query<{ title: string; version: number; updated_by: string }>(
      'SELECT title, version, updated_by FROM checkins WHERE id = $1',
      [checkin.id],
    );
    assert.deepEqual(stored.rows[0], {
      title: winner.title,
      version: winner.version,
      updated_by: winner.updatedBy,
    });
    assert.notEqual(stored.rows[0].title, updates[loserIndex].title);
    const successfulWrites = responses.filter((response) => response.statusCode === 200).length;
    const audits = await pool.query<{ count: number; actor_user_id: string }>(
      `SELECT count(*)::int AS count, max(actor_user_id::text) AS actor_user_id
       FROM audit_events WHERE object_type = 'checkin' AND object_id = $1 AND action = 'update'`,
      [checkin.id],
    );
    assert.equal(audits.rows[0].count, successfulWrites);
    assert.equal(audits.rows[0].actor_user_id, winner.updatedBy);
  });

  it('删除打卡校验版本，30 天软删除且保留照片物理记录', async () => {
    const checkin = await create('published', 2);
    assert.equal(
      (await request('member-token', 'DELETE', `/checkins/${checkin.id}`, { version: 999 }))
        .statusCode,
      409,
    );
    const deleted = await request('member-token', 'DELETE', `/checkins/${checkin.id}`, {
      version: checkin.version,
    });
    assert.equal(deleted.statusCode, 204, deleted.body);
    assert.equal((await request('owner-token', 'GET', `/checkins/${checkin.id}`)).statusCode, 404);
    const rows = await pool.query<{ deleted: number; photos: number; purge_days: number }>(
      `SELECT
         (SELECT count(*)::int FROM checkins WHERE id = $1 AND deleted_at IS NOT NULL
           AND deleted_with_trip_at IS NULL) AS deleted,
         (SELECT count(*)::int FROM checkin_photos WHERE checkin_id = $1
           AND deleted_at IS NOT NULL AND deleted_with_checkin_at IS NOT NULL) AS photos,
         (SELECT extract(day FROM purge_after - deleted_at)::int FROM checkins WHERE id = $1) AS purge_days`,
      [checkin.id],
    );
    assert.deepEqual(rows.rows[0], { deleted: 1, photos: 2, purge_days: 30 });
    const audit = await pool.query(
      `SELECT action FROM audit_events WHERE object_id = $1 AND action = 'delete'`,
      [checkin.id],
    );
    assert.equal(audit.rowCount, 1);
  });

  it('正式打卡不能删除最后一张已上传照片，草稿可删除且照片变化递增版本', async () => {
    const published = await create('published', 2);
    const photoId = published.photos[0].id;
    const result = await request('member-token', 'DELETE', `/checkin-photos/${photoId}`, {
      checkinVersion: published.version,
    });
    assert.equal(result.statusCode, 200, result.body);
    const current = result.json<Checkin>();
    assert.equal(current.photos.length, 1);
    assert.equal(current.version, published.version + 1);
    const last = await request(
      'member-token',
      'DELETE',
      `/checkin-photos/${current.photos[0].id}`,
      {
        checkinVersion: current.version,
      },
    );
    assert.equal(last.statusCode, 400);
    assert.equal(last.json().error.code, 'LAST_PHOTO_REQUIRED');
    const draft = await create('draft', 1);
    const draftResult = await request(
      'member-token',
      'DELETE',
      `/checkin-photos/${draft.photos[0].id}`,
      {
        checkinVersion: draft.version,
      },
    );
    assert.equal(draftResult.statusCode, 200, draftResult.body);
    assert.equal(draftResult.json<Checkin>().photos.length, 0);
    const audit = await pool.query(
      `SELECT before, after FROM audit_events WHERE object_id = $1 AND action = 'photo_delete'`,
      [published.id],
    );
    assert.equal(audit.rows[0].before.photoCount, 2);
    assert.equal(audit.rows[0].after.photoCount, 1);
  });

  it('旅行删除与恢复只还原当次级联内容，不误还原独立删除的照片或打卡', async () => {
    const retained = await create('published', 2);
    const independentlyDeletedPhoto = retained.photos[0];
    const afterPhoto = await repository.deletePhoto(
      member.id,
      independentlyDeletedPhoto.id,
      retained.version,
      'independent-photo',
    );
    assert.equal(afterPhoto.photos.length, 1);
    const independentlyDeletedCheckin = await create('published', 1);
    await repository.deleteCheckin(
      member.id,
      independentlyDeletedCheckin.id,
      independentlyDeletedCheckin.version,
      'independent-checkin',
    );
    assert.equal(
      (await tripRepository.deleteTrip(owner.id, tripId, tripVersion)).status,
      'deleted',
    );
    assert.equal((await tripRepository.restoreTrip(owner.id, tripId)).status, 'updated');
    const restored = await repository.findById(owner.id, retained.id);
    assert.equal(restored?.photos.length, 1);
    assert.equal(await repository.findById(owner.id, independentlyDeletedCheckin.id), null);
    const photoStates = await pool.query<{ id: string; deleted_at: Date | null }>(
      'SELECT id, deleted_at FROM checkin_photos WHERE checkin_id = $1 ORDER BY sort_order',
      [retained.id],
    );
    assert.equal(
      photoStates.rows.find((row) => row.id === independentlyDeletedPhoto.id)?.deleted_at !== null,
      true,
    );
  });
});
