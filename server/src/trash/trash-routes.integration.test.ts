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
import { PostgresTripRepository } from '../trips/postgres-trip-repository.js';
import { TripService } from '../trips/trip-service.js';
import type { TripListPage } from '../trips/types.js';
import { PostgresTrashRepository } from './postgres-trash-repository.js';
import { TrashService } from './trash-service.js';
import type { TrashObjectType, TrashPage } from './types.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL 必须配置，回收站真实数据库测试不允许跳过');
}

describe('回收站聚合与恢复 PostgreSQL 集成', () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 6 });
  const users = new PostgresUserRepository(pool);
  const tripRepository = new PostgresTripRepository(pool);
  const trips = new TripService(tripRepository);
  const authenticatedUsers = new Map<string, AuthUser>();
  let app: FastifyInstance;
  let owner: AuthUser;
  let member: AuthUser;
  let pending: AuthUser;
  let outsider: AuthUser;
  let removed: AuthUser;
  let tripId: string;
  let dayId: string;
  let placeId: string;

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
      trashService: new TrashService(new PostgresTrashRepository(pool)),
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'trash-owner', nickname: '删除者甲' });
    member = await users.findOrCreateWechatUser({ openid: 'trash-member', nickname: '普通成员' });
    pending = await users.findOrCreateWechatUser({ openid: 'trash-pending' });
    outsider = await users.findOrCreateWechatUser({ openid: 'trash-outsider' });
    removed = await users.findOrCreateWechatUser({ openid: 'trash-removed' });
    authenticatedUsers.clear();
    for (const [token, user] of [
      ['owner-token', owner],
      ['member-token', member],
      ['pending-token', pending],
      ['outsider-token', outsider],
      ['removed-token', removed],
    ] as const) {
      authenticatedUsers.set(token, user);
    }
    const trip = await trips.createTrip(owner.id, {
      name: '回收站旅行',
      destinationName: '杭州',
      startDate: '2026-12-20',
      endDate: '2026-12-22',
    });
    tripId = trip.id;
    dayId = (
      await pool.query<{ id: string }>(
        'SELECT id FROM trip_days WHERE trip_id = $1 ORDER BY trip_date LIMIT 1',
        [tripId],
      )
    ).rows[0].id;
    placeId = (
      await pool.query<{ id: string }>(
        `INSERT INTO places (trip_id, source, name, coordinate_system, location)
         VALUES ($1, 'manual', '回收站地点', 'WGS84', ST_GeogFromText('POINT(120.155 30.274)'))
         RETURNING id`,
        [tripId],
      )
    ).rows[0].id;
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      tripId,
      member.id,
    ]);
    await pool.query(
      `INSERT INTO memberships (trip_id, user_id, role, active, left_at)
       VALUES ($1, $2, 'member', false, now())`,
      [tripId, removed.id],
    );
    await pool.query(
      `INSERT INTO invitations (trip_id, token_hash, inviter_user_id, applicant_user_id, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
      [tripId, 'b'.repeat(64), owner.id, pending.id],
    );
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  function getTrash(token: string | undefined, query = '', requestedTripId = tripId) {
    return app.inject({
      method: 'GET',
      url: `/trips/${requestedTripId}/trash${query ? `?${query}` : ''}`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  function restore(
    token: string | undefined,
    objectType: string,
    objectId: string,
    requestId?: string,
  ) {
    return app.inject({
      method: 'POST',
      url: `/trash/${objectType}/${objectId}/restore`,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(requestId ? { 'x-request-id': requestId } : {}),
      },
    });
  }

  function restoreTrip(token: string, requestedTripId = tripId, requestId?: string) {
    return app.inject({
      method: 'POST',
      url: `/trips/${requestedTripId}/restore`,
      headers: {
        authorization: `Bearer ${token}`,
        ...(requestId ? { 'x-request-id': requestId } : {}),
      },
    });
  }

  async function createActivity(title: string): Promise<string> {
    return (
      await pool.query<{ id: string }>(
        `INSERT INTO activities (
           trip_id, trip_day_id, title, note, place_id, start_time, end_time, sort_order, created_by
         ) VALUES ($1, $2, $3, '原备注', $4, '09:00', '10:00', 7, $5) RETURNING id`,
        [tripId, dayId, title, placeId, owner.id],
      )
    ).rows[0].id;
  }

  async function createCheckin(
    title: string,
    status: 'draft' | 'published' = 'published',
  ): Promise<string> {
    return (
      await pool.query<{ id: string }>(
        `INSERT INTO checkins (
           trip_id, trip_day_id, type, title, note, rating, place_id,
           occurred_on, occurred_time_local, occurred_timezone, occurred_at, status, created_by
         ) VALUES ($1, $2, 'attraction', $3, '打卡备注', 5, $4,
                   '2026-12-20', '12:30', 'Asia/Shanghai', '2026-12-20T04:30:00Z', $5, $6)
         RETURNING id`,
        [tripId, dayId, title, placeId, status, owner.id],
      )
    ).rows[0].id;
  }

  async function softDelete(
    objectType: TrashObjectType,
    objectId: string,
    at = '2026-12-21T08:00:00Z',
  ) {
    const table = objectType === 'activity' ? 'activities' : 'checkins';
    await pool.query(
      `UPDATE ${table}
       SET deleted_at = $2::timestamptz, deleted_by = $3,
           purge_after = '2027-01-20T08:00:00Z', deleted_with_trip_at = NULL
       WHERE id = $1`,
      [objectId, at, owner.id],
    );
  }

  it('聚合活动与打卡，相同删除时间跨页稳定且字段白名单、类型筛选和到期隐藏生效', async () => {
    const firstActivity = await createActivity('活动甲');
    const secondActivity = await createActivity('活动乙');
    const checkinId = await createCheckin('打卡甲', 'draft');
    const expiredId = await createActivity('已到期活动');
    for (const id of [firstActivity, secondActivity]) await softDelete('activity', id);
    await softDelete('checkin', checkinId);
    await softDelete('activity', expiredId);
    await pool.query(
      `UPDATE activities SET purge_after = now() - interval '1 second' WHERE id = $1`,
      [expiredId],
    );

    const ids: string[] = [];
    let cursor: string | null = null;
    let firstCursor: string | null = null;
    do {
      const query = new URLSearchParams({ limit: '1' });
      if (cursor) query.set('cursor', cursor);
      const response = await getTrash('owner-token', query.toString());
      assert.equal(response.statusCode, 200, response.body);
      const page = response.json<TrashPage>();
      assert.equal(page.trip, null);
      assert.equal(page.data.length, 1);
      const item = page.data[0];
      ids.push(item.objectId);
      assert.deepEqual(Object.keys(item).sort(), [
        'activityId',
        'checkinType',
        'deletedAt',
        'deletedBy',
        'objectId',
        'objectType',
        'purgeAfter',
        'status',
        'title',
        'tripDayId',
        'tripId',
      ]);
      assert.deepEqual(item.deletedBy, {
        id: owner.id,
        nickname: '删除者甲',
        avatarUrl: null,
      });
      assert.ok(!response.body.includes('objectKey'));
      assert.ok(!response.body.includes('storage'));
      assert.ok(!response.body.includes('token'));
      cursor = page.page.nextCursor;
      if (!firstCursor) firstCursor = cursor;
      if (!page.page.hasMore) assert.equal(cursor, null);
    } while (cursor);
    assert.equal(ids.length, 3);
    assert.equal(new Set(ids).size, 3);
    assert.equal(ids.includes(expiredId), false);

    const activities = await getTrash('owner-token', 'objectType=activity&limit=50');
    assert.deepEqual(
      activities.json<TrashPage>().data.map((item) => item.objectType),
      ['activity', 'activity'],
    );
    const checkins = await getTrash('owner-token', 'objectType=checkin');
    assert.deepEqual(
      checkins.json<TrashPage>().data.map((item) => item.objectId),
      [checkinId],
    );
    assert.equal((await getTrash('owner-token', 'cursor=not-a-cursor')).statusCode, 400);
    assert.equal((await getTrash('owner-token', 'objectType=trip')).statusCode, 400);
    const mismatched = await getTrash(
      'owner-token',
      `cursor=${encodeURIComponent(firstCursor ?? '')}&objectType=checkin`,
    );
    assert.equal(mismatched.statusCode, 400);
  });

  it('不混入其他旅行内容，已删除父旅行只返回可恢复的旅行入口并进入旅行回收站列表', async () => {
    const other = await trips.createTrip(owner.id, {
      name: '另一旅行',
      destinationName: '上海',
      startDate: '2026-12-20',
      endDate: '2026-12-20',
    });
    const otherDay = await pool.query<{ id: string }>(
      'SELECT id FROM trip_days WHERE trip_id = $1',
      [other.id],
    );
    const otherActivity = await pool.query<{ id: string }>(
      `INSERT INTO activities (
         trip_id, trip_day_id, title, sort_order, created_by, deleted_at, deleted_by, purge_after
       ) VALUES ($1, $2, '其他旅行活动', 0, $3, now(), $3, now() + interval '30 days') RETURNING id`,
      [other.id, otherDay.rows[0].id, owner.id],
    );
    assert.equal((await getTrash('owner-token')).json<TrashPage>().data.length, 0);
    assert.equal(
      (await getTrash('owner-token', '', other.id)).json<TrashPage>().data[0].objectId,
      otherActivity.rows[0].id,
    );
    assert.equal(
      (await restore('member-token', 'activity', otherActivity.rows[0].id)).statusCode,
      404,
    );
    assert.equal(
      (await restore('owner-token', 'activity', otherActivity.rows[0].id)).statusCode,
      200,
    );

    await trips.deleteTrip(owner.id, tripId, 1, 'delete-trip-request');
    const deleted = await getTrash('owner-token');
    assert.equal(deleted.statusCode, 200, deleted.body);
    const body = deleted.json<TrashPage>();
    assert.equal(body.trip?.objectType, 'trip');
    assert.equal(body.trip?.objectId, tripId);
    assert.equal(body.trip?.name, '回收站旅行');
    assert.deepEqual(body.data, []);
    const list = await app.inject({
      method: 'GET',
      url: '/trips?section=trash',
      headers: { authorization: 'Bearer owner-token' },
    });
    assert.deepEqual(
      list.json<TripListPage>().data.map((trip) => trip.id),
      [tripId],
    );
    const memberList = await app.inject({
      method: 'GET',
      url: '/trips?section=trash',
      headers: { authorization: 'Bearer member-token' },
    });
    assert.deepEqual(memberList.json<TripListPage>().data, []);

    await pool.query(`UPDATE trips SET purge_after = now() WHERE id = $1`, [tripId]);
    assert.equal((await getTrash('owner-token')).statusCode, 404);
    const expiredList = await app.inject({
      method: 'GET',
      url: '/trips?section=trash',
      headers: { authorization: 'Bearer owner-token' },
    });
    assert.deepEqual(expiredList.json<TripListPage>().data, []);
  });

  it('活动恢复保留原行程日和字段，不连带独立打卡，重复请求幂等且只写一次白名单审计', async () => {
    const activityId = await createActivity('待恢复活动');
    const checkinId = await createCheckin('独立删除打卡');
    await softDelete('activity', activityId);
    await softDelete('checkin', checkinId);

    const responses = await Promise.all([
      restore('owner-token', 'activity', activityId, 'activity-restore-request'),
      restore('owner-token', 'activity', activityId, 'activity-restore-duplicate'),
    ]);
    for (const response of responses) assert.equal(response.statusCode, 200, response.body);
    const state = await pool.query(
      `SELECT a.trip_day_id = $2 AS same_day, a.title = '待恢复活动' AS same_title,
              a.note = '原备注' AS same_note, a.place_id = $3 AS same_place,
              a.start_time = '09:00' AS same_start, a.end_time = '10:00' AS same_end,
              a.sort_order = 7 AS same_sort, a.deleted_at IS NULL AS activity_restored,
              a.version = 2 AS version_incremented,
              EXISTS (SELECT 1 FROM checkins WHERE id = $4 AND deleted_at IS NOT NULL) AS checkin_kept
       FROM activities a WHERE a.id = $1`,
      [activityId, dayId, placeId, checkinId],
    );
    assert.deepEqual(state.rows[0], {
      same_day: true,
      same_title: true,
      same_note: true,
      same_place: true,
      same_start: true,
      same_end: true,
      same_sort: true,
      activity_restored: true,
      version_incremented: true,
      checkin_kept: true,
    });
    const events = await pool.query(
      `SELECT action, request_id, before, after FROM audit_events
       WHERE object_type = 'activity' AND object_id = $1 AND action = 'restore'`,
      [activityId],
    );
    assert.equal(events.rows.length, 1);
    assert.equal(typeof events.rows[0].request_id, 'string');
    assert.ok(events.rows[0].request_id.length > 0);
    assert.equal(events.rows[0].before.deleted, true);
    assert.deepEqual(Object.keys(events.rows[0].after).sort(), [
      'endTime',
      'note',
      'placeId',
      'sortOrder',
      'startTime',
      'title',
      'tripDayId',
      'version',
    ]);
    assert.equal((await getTrash('owner-token')).json<TrashPage>().data.length, 1);
  });

  it('打卡恢复精确保留状态、关系、同伴和本轮级联照片，独立删除照片保持删除', async () => {
    const activityId = await createActivity('关联活动');
    const checkinId = await createCheckin('待恢复打卡');
    await pool.query('UPDATE checkins SET activity_id = $2 WHERE id = $1', [checkinId, activityId]);
    const membership = await pool.query<{ id: string }>(
      'SELECT id FROM memberships WHERE trip_id = $1 AND user_id = $2',
      [tripId, member.id],
    );
    await pool.query('INSERT INTO checkin_companions (checkin_id, membership_id) VALUES ($1, $2)', [
      checkinId,
      membership.rows[0].id,
    ]);
    const deletedAt = '2026-12-21T08:00:00Z';
    await softDelete('checkin', checkinId, deletedAt);
    const cascadePhoto = await pool.query<{ id: string }>(
      `INSERT INTO checkin_photos (
         checkin_id, storage_bucket, object_key, mime_type, size_bytes, sort_order, status,
         deleted_at, deleted_by, purge_after, deleted_with_checkin_at
       ) VALUES ($1, 'private-bucket', 'must-not-leak-cascade', 'image/jpeg', 100, 0, 'uploaded',
                 $2::timestamptz, $3, '2027-01-20T08:00:00Z', $2::timestamptz) RETURNING id`,
      [checkinId, deletedAt, owner.id],
    );
    const independentPhoto = await pool.query<{ id: string }>(
      `INSERT INTO checkin_photos (
         checkin_id, storage_bucket, object_key, mime_type, size_bytes, sort_order, status,
         deleted_at, deleted_by, purge_after, deleted_with_checkin_at
       ) VALUES ($1, 'private-bucket', 'must-not-leak-independent', 'image/jpeg', 100, 1, 'uploaded',
                 '2026-12-20T08:00:00Z', $2, '2027-01-19T08:00:00Z', NULL) RETURNING id`,
      [checkinId, owner.id],
    );
    const restored = await restore('owner-token', 'checkin', checkinId, 'checkin-restore-request');
    assert.equal(restored.statusCode, 200, restored.body);
    assert.equal(restored.json().version, 2);
    assert.equal(restored.json().tripId, tripId);
    const duplicates = await Promise.all([
      restore('owner-token', 'checkin', checkinId),
      restore('owner-token', 'checkin', checkinId),
    ]);
    assert.deepEqual(
      duplicates.map((response) => response.statusCode),
      [200, 200],
    );
    assert.ok(duplicates.every((response) => response.json().version === 2));
    const state = await pool.query(
      `SELECT c.status = 'published' AS status_kept, c.activity_id = $2 AS activity_kept,
              c.trip_day_id = $3 AS day_kept, c.place_id = $4 AS place_kept,
              c.deleted_at IS NULL AS restored,
              (SELECT count(*)::int FROM checkin_companions WHERE checkin_id = c.id) = 1 AS companions_kept,
              (SELECT deleted_at IS NULL FROM checkin_photos WHERE id = $5) AS cascade_restored,
              (SELECT deleted_at IS NOT NULL FROM checkin_photos WHERE id = $6) AS independent_kept
       FROM checkins c WHERE c.id = $1`,
      [checkinId, activityId, dayId, placeId, cascadePhoto.rows[0].id, independentPhoto.rows[0].id],
    );
    assert.deepEqual(state.rows[0], {
      status_kept: true,
      activity_kept: true,
      day_kept: true,
      place_kept: true,
      restored: true,
      companions_kept: true,
      cascade_restored: true,
      independent_kept: true,
    });
    const audit = await pool.query(
      `SELECT actor_display, before, after, request_id FROM audit_events
       WHERE object_type = 'checkin' AND object_id = $1 AND action = 'restore'`,
      [checkinId],
    );
    assert.equal(audit.rows.length, 1);
    assert.equal(audit.rows[0].actor_display.nickname, '删除者甲');
    assert.equal(typeof audit.rows[0].request_id, 'string');
    assert.ok(audit.rows[0].request_id.length > 0);
    assert.deepEqual(audit.rows[0].after.companionMembershipIds, [membership.rows[0].id]);
    assert.equal(audit.rows[0].after.photoCount, 1);
    assert.ok(!JSON.stringify(audit.rows[0]).includes('must-not-leak'));
    assert.ok(!restored.body.includes('must-not-leak'));
  });

  it('草稿打卡可恢复；到期、父旅行已删和非法类型均拒绝且不改变数据', async () => {
    const draftId = await createCheckin('草稿打卡', 'draft');
    await softDelete('checkin', draftId);
    assert.equal((await restore('owner-token', 'checkin', draftId)).statusCode, 200);
    assert.equal(
      (await pool.query('SELECT status FROM checkins WHERE id = $1', [draftId])).rows[0].status,
      'draft',
    );

    const expiredId = await createCheckin('到期打卡');
    await softDelete('checkin', expiredId);
    await pool.query(`UPDATE checkins SET purge_after = now() WHERE id = $1`, [expiredId]);
    assert.equal((await restore('owner-token', 'checkin', expiredId)).statusCode, 404);
    assert.equal(
      (
        await pool.query('SELECT deleted_at IS NOT NULL AS deleted FROM checkins WHERE id = $1', [
          expiredId,
        ])
      ).rows[0].deleted,
      true,
    );

    const expiredActivityId = await createActivity('到期活动');
    await softDelete('activity', expiredActivityId);
    await pool.query(`UPDATE activities SET purge_after = now() WHERE id = $1`, [
      expiredActivityId,
    ]);
    assert.equal((await restore('owner-token', 'activity', expiredActivityId)).statusCode, 404);

    const cascadedId = await createActivity('随父旅行删除');
    const cascadedCheckinId = await createCheckin('随父旅行打卡');
    await trips.deleteTrip(owner.id, tripId, 1);
    assert.equal((await restore('owner-token', 'activity', cascadedId)).statusCode, 404);
    for (const [objectType, objectId] of [
      ['activity', cascadedId],
      ['checkin', cascadedCheckinId],
      ['trip', tripId],
    ] as const) {
      const path = objectType === 'trip' ? null : objectType;
      assert.equal(
        path
          ? (await restore('member-token', path, objectId)).statusCode
          : (await restoreTrip('member-token', objectId)).statusCode,
        403,
      );
      assert.equal(
        path
          ? (await restore('outsider-token', path, objectId)).statusCode
          : (await restoreTrip('outsider-token', objectId)).statusCode,
        404,
      );
      assert.equal(
        path
          ? (await restore(undefined, path, objectId)).statusCode
          : (await app.inject({ method: 'POST', url: `/trips/${objectId}/restore` })).statusCode,
        401,
      );
    }
    assert.equal((await restore('owner-token', 'trip', tripId)).statusCode, 400);
    assert.equal((await restore('owner-token', 'activity', 'not-a-uuid')).statusCode, 400);
  });

  it('所有者权限矩阵实时生效：成员、待审批、非成员、已移除、注销会话和未登录均不能读取或恢复', async () => {
    const activityId = await createActivity('权限活动');
    const checkinId = await createCheckin('权限打卡');
    await softDelete('activity', activityId);
    await softDelete('checkin', checkinId);
    assert.equal((await getTrash('owner-token')).statusCode, 200);
    assert.equal((await getTrash('member-token')).statusCode, 403);
    for (const [objectType, objectId] of [
      ['activity', activityId],
      ['checkin', checkinId],
    ] as const) {
      assert.equal((await restore('member-token', objectType, objectId)).statusCode, 403);
      for (const token of ['pending-token', 'outsider-token', 'removed-token']) {
        assert.equal((await restore(token, objectType, objectId)).statusCode, 404, token);
      }
      assert.equal((await restore(undefined, objectType, objectId)).statusCode, 401);
    }
    assert.equal((await restoreTrip('member-token')).statusCode, 403);
    for (const token of ['pending-token', 'outsider-token', 'removed-token']) {
      assert.equal((await getTrash(token)).statusCode, 404, token);
      assert.equal((await restoreTrip(token)).statusCode, 404, token);
    }
    assert.equal((await getTrash(undefined)).statusCode, 401);
    assert.equal(
      (await app.inject({ method: 'POST', url: `/trips/${tripId}/restore` })).statusCode,
      401,
    );

    authenticatedUsers.delete('owner-token');
    assert.equal((await getTrash('owner-token')).statusCode, 401);
    authenticatedUsers.set('owner-token', owner);
    await pool.query(
      'UPDATE memberships SET active = false, left_at = now() WHERE trip_id = $1 AND user_id = $2',
      [tripId, owner.id],
    );
    assert.equal((await getTrash('owner-token')).statusCode, 404);
    assert.equal((await restore('owner-token', 'activity', activityId)).statusCode, 404);
    assert.equal((await restore('owner-token', 'checkin', checkinId)).statusCode, 404);
    assert.equal((await restoreTrip('owner-token')).statusCode, 404);
    assert.equal(
      (
        await pool.query('SELECT deleted_at IS NOT NULL AS deleted FROM activities WHERE id = $1', [
          activityId,
        ])
      ).rows[0].deleted,
      true,
    );
  });

  it('复用旅行恢复接口，两轮删除恢复只处理当轮级联内容并保留独立删除、成员、行程日和审计', async () => {
    const independentActivity = await createActivity('独立删除活动');
    const cascadeActivity = await createActivity('两轮级联活动');
    const checkinId = await createCheckin('两轮级联打卡');
    await softDelete('activity', independentActivity);
    const photo = await pool.query<{ id: string }>(
      `INSERT INTO checkin_photos (
         checkin_id, storage_bucket, object_key, mime_type, size_bytes, sort_order, status
       ) VALUES ($1, 'bucket', 'private-key', 'image/jpeg', 100, 0, 'uploaded') RETURNING id`,
      [checkinId],
    );

    await trips.deleteTrip(owner.id, tripId, 1, 'round-one-delete');
    assert.equal((await restoreTrip('owner-token', tripId, 'round-one-restore')).statusCode, 200);
    let state = await pool.query(
      `SELECT
         (SELECT deleted_at IS NULL FROM activities WHERE id = $2) AS cascade_restored,
         (SELECT deleted_at IS NOT NULL FROM activities WHERE id = $3) AS independent_kept,
         (SELECT deleted_at IS NULL FROM checkins WHERE id = $4) AS checkin_restored,
         (SELECT deleted_at IS NULL FROM checkin_photos WHERE id = $5) AS photo_restored,
         (SELECT count(*)::int FROM memberships WHERE trip_id = $1 AND active) = 2 AS members_kept,
         (SELECT count(*)::int FROM trip_days WHERE trip_id = $1) = 3 AS days_kept`,
      [tripId, cascadeActivity, independentActivity, checkinId, photo.rows[0].id],
    );
    assert.deepEqual(state.rows[0], {
      cascade_restored: true,
      independent_kept: true,
      checkin_restored: true,
      photo_restored: true,
      members_kept: true,
      days_kept: true,
    });

    await trips.deleteTrip(owner.id, tripId, 3, 'round-two-delete');
    assert.equal((await restoreTrip('owner-token', tripId, 'round-two-restore')).statusCode, 200);
    state = await pool.query(
      `SELECT
         (SELECT deleted_at IS NULL AND deleted_with_trip_at IS NULL FROM activities WHERE id = $2) AS cascade_restored,
         (SELECT deleted_at IS NOT NULL AND deleted_with_trip_at IS NULL FROM activities WHERE id = $3) AS independent_kept,
         (SELECT deleted_at IS NULL AND deleted_with_trip_at IS NULL FROM checkins WHERE id = $4) AS checkin_restored,
         (SELECT deleted_at IS NULL AND deleted_with_checkin_at IS NULL FROM checkin_photos WHERE id = $5) AS photo_restored,
         (SELECT count(*)::int FROM memberships WHERE trip_id = $1 AND active) = 2 AS members_kept,
         (SELECT count(*)::int FROM trip_days WHERE trip_id = $1) = 3 AS days_kept`,
      [tripId, cascadeActivity, independentActivity, checkinId, photo.rows[0].id],
    );
    assert.deepEqual(state.rows[0], {
      cascade_restored: true,
      independent_kept: true,
      checkin_restored: true,
      photo_restored: true,
      members_kept: true,
      days_kept: true,
    });
    const audit = await pool.query(
      `SELECT request_id, before, after FROM audit_events
       WHERE object_type = 'trip' AND object_id = $1 AND action = 'restore' ORDER BY id`,
      [tripId],
    );
    assert.equal(audit.rows.length, 2);
    assert.ok(audit.rows.every((row) => typeof row.request_id === 'string' && row.request_id));
    assert.notEqual(audit.rows[0].request_id, audit.rows[1].request_id);
    assert.equal(audit.rows[0].before.deleted, true);
    assert.equal(audit.rows[0].after.name, '回收站旅行');
    assert.ok(!JSON.stringify(audit.rows).includes('private-key'));

    assert.equal((await restoreTrip('owner-token')).statusCode, 200);
    assert.equal(
      (
        await pool.query(
          `SELECT count(*)::int AS count FROM audit_events WHERE object_id = $1 AND action = 'restore'`,
          [tripId],
        )
      ).rows[0].count,
      2,
    );
    await trips.deleteTrip(owner.id, tripId, 5);
    await pool.query(`UPDATE trips SET purge_after = clock_timestamp() WHERE id = $1`, [tripId]);
    assert.equal((await restoreTrip('owner-token')).statusCode, 404);
  });
});
