import 'dotenv/config';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
import type { Trip } from '../trips/types.js';
import { CheckinService } from './checkin-service.js';
import { PostgresCheckinRepository } from './postgres-checkin-repository.js';
import type { Checkin, CheckinListPage } from './types.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('打卡草稿、详情与正式分页列表', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 8 });
  const users = new PostgresUserRepository(pool);
  const trips = new TripService(new PostgresTripRepository(pool));
  const checkins = new CheckinService(
    new PostgresCheckinRepository(pool),
    new PostgresIdempotencyRepository(pool),
  );
  const authenticatedUsers = new Map<string, AuthUser>();
  let app: FastifyInstance;
  let owner: AuthUser;
  let member: AuthUser;
  let removed: AuthUser;
  let outsider: AuthUser;
  let pending: AuthUser;
  let trip: Trip;
  let days: { id: string; trip_date: string }[];
  let placeId: string;
  let ownerMembershipId: string;
  let memberMembershipId: string;
  let removedMembershipId: string;
  let keyCounter = 0;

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
    owner = await users.findOrCreateWechatUser({ openid: 'checkin-owner', nickname: '所有者' });
    member = await users.findOrCreateWechatUser({ openid: 'checkin-member', nickname: '成员甲' });
    removed = await users.findOrCreateWechatUser({ openid: 'checkin-removed' });
    outsider = await users.findOrCreateWechatUser({ openid: 'checkin-outsider' });
    pending = await users.findOrCreateWechatUser({ openid: 'checkin-pending' });
    authenticatedUsers.clear();
    for (const [token, user] of [
      ['owner-token', owner],
      ['member-token', member],
      ['removed-token', removed],
      ['outsider-token', outsider],
      ['pending-token', pending],
    ] as const) {
      authenticatedUsers.set(token, user);
    }
    trip = await trips.createTrip(owner.id, {
      name: '打卡旅行',
      destinationName: '杭州',
      startDate: '2027-02-01',
      endDate: '2027-02-03',
    });
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      trip.id,
      member.id,
    ]);
    await pool.query(
      `INSERT INTO memberships (trip_id, user_id, role, active, left_at)
       VALUES ($1, $2, 'member', false, now())`,
      [trip.id, removed.id],
    );
    const memberships = await pool.query<{ id: string; user_id: string }>(
      'SELECT id, user_id FROM memberships WHERE trip_id = $1',
      [trip.id],
    );
    ownerMembershipId = memberships.rows.find((row) => row.user_id === owner.id)!.id;
    memberMembershipId = memberships.rows.find((row) => row.user_id === member.id)!.id;
    removedMembershipId = memberships.rows.find((row) => row.user_id === removed.id)!.id;
    days = (
      await pool.query<{ id: string; trip_date: string }>(
        `SELECT id, trip_date::text AS trip_date FROM trip_days WHERE trip_id = $1 ORDER BY trip_date`,
        [trip.id],
      )
    ).rows;
    const place = await pool.query<{ id: string }>(
      `INSERT INTO places (trip_id, source, name, coordinate_system, location, created_by)
       VALUES ($1, 'manual', '西湖', 'WGS84', ST_GeogFromText('POINT(120.155 30.274)'), $2)
       RETURNING id`,
      [trip.id, owner.id],
    );
    placeId = place.rows[0].id;
    keyCounter = 0;
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  function request(
    token: string | null,
    method: 'GET' | 'POST',
    url: string,
    payload?: unknown,
    key?: string,
  ) {
    return app.inject({
      method,
      url,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
      },
      payload: payload as Record<string, unknown> | undefined,
    });
  }

  function input(overrides: Record<string, unknown> = {}) {
    return {
      tripDayId: days[0].id,
      type: 'attraction',
      title: '  西湖晨练  ',
      note: '  日出  ',
      rating: 5,
      placeId,
      occurredOn: '2027-02-01',
      occurredTimeLocal: '08:30',
      occurredTimezone: 'Asia/Shanghai',
      companionMembershipIds: [memberMembershipId],
      ...overrides,
    };
  }

  function createCheckin(
    token: string | null = 'owner-token',
    overrides: Record<string, unknown> = {},
    key = `checkin-key-${++keyCounter}`,
    withKey = true,
  ) {
    return request(
      token,
      'POST',
      `/trips/${trip.id}/checkins`,
      input(overrides),
      withKey ? key : undefined,
    );
  }

  async function publish(checkinId: string): Promise<void> {
    await pool.query(`UPDATE checkins SET status = 'published' WHERE id = $1`, [checkinId]);
    await pool.query(
      `INSERT INTO checkin_photos (
         checkin_id, storage_bucket, object_key, mime_type, size_bytes, sort_order, status
       ) VALUES ($1, 'local-test', $2, 'image/jpeg', 1024, 0, 'uploaded')`,
      [checkinId, `trips/${trip.id}/checkins/${checkinId}/${randomUUID()}.jpg`],
    );
  }

  it('有效成员可创建规范草稿，旅行成员可查看详情且响应字段白名单化', async () => {
    const created = await createCheckin('member-token');
    assert.equal(created.statusCode, 201, created.body);
    const checkin = created.json<Checkin>();
    assert.equal(checkin.status, 'draft');
    assert.equal(checkin.title, '西湖晨练');
    assert.equal(checkin.note, '日出');
    assert.equal(checkin.occurredAt, '2027-02-01T00:30:00.000Z');
    assert.equal(checkin.occurredTimeLocal, '08:30');
    assert.equal(checkin.createdBy, member.id);
    assert.deepEqual(checkin.photos, []);
    assert.equal(checkin.companions.length, 1);
    assert.deepEqual(checkin.companions[0], {
      membershipId: memberMembershipId,
      userId: member.id,
      nickname: '成员甲',
      avatarUrl: null,
    });
    assert.deepEqual(
      Object.keys(checkin).sort(),
      [
        'activityId',
        'companions',
        'createdAt',
        'createdBy',
        'id',
        'note',
        'occurredAt',
        'occurredOn',
        'occurredTimeLocal',
        'occurredTimezone',
        'photos',
        'placeId',
        'rating',
        'status',
        'title',
        'tripDayId',
        'tripId',
        'type',
        'updatedAt',
        'updatedBy',
        'version',
      ].sort(),
    );
    assert.ok(!created.body.includes('storageBucket'));
    assert.ok(!created.body.includes('objectKey'));

    for (const token of ['owner-token', 'member-token']) {
      const detail = await request(token, 'GET', `/checkins/${checkin.id}`);
      assert.equal(detail.statusCode, 200, detail.body);
      assert.equal(detail.json<Checkin>().id, checkin.id);
    }
    for (const token of ['removed-token', 'outsider-token', 'pending-token']) {
      const detail = await request(token, 'GET', `/checkins/${checkin.id}`);
      assert.equal(detail.statusCode, 404);
      assert.equal(detail.json().error.code, 'NOT_FOUND');
      assert.ok(!detail.body.includes('西湖晨练'));
    }
    const audits = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM audit_events
       WHERE object_type = 'checkin' AND object_id = $1 AND action = 'create'`,
      [checkin.id],
    );
    assert.equal(audits.rows[0].count, 1);
  });

  it('重复创建复用首次结果，同键不同内容返回 409，缺失键返回 400', async () => {
    const first = await createCheckin('owner-token', {}, 'repeat-create');
    const replay = await createCheckin('owner-token', {}, 'repeat-create');
    assert.equal(first.statusCode, 201, first.body);
    assert.equal(replay.statusCode, 201, replay.body);
    assert.equal(replay.json<Checkin>().id, first.json<Checkin>().id);
    assert.deepEqual(replay.json<Checkin>(), first.json<Checkin>());
    const changed = await createCheckin('owner-token', { title: '不同内容' }, 'repeat-create');
    assert.equal(changed.statusCode, 409);
    assert.equal(changed.json().error.code, 'IDEMPOTENCY_KEY_REUSED');
    const missing = await createCheckin('owner-token', {}, 'unused', false);
    assert.equal(missing.statusCode, 400);
    const count = await pool.query<{ checkins: number; audits: number }>(
      `SELECT (SELECT count(*)::int FROM checkins) AS checkins,
              (SELECT count(*)::int FROM audit_events WHERE object_type = 'checkin') AS audits`,
    );
    assert.deepEqual(count.rows[0], { checkins: 1, audits: 1 });
  });

  it('成员被移除或旅行被删除后，重放旧幂等键也不能读取首次结果', async () => {
    const created = await createCheckin('member-token', {}, 'removed-member-replay');
    assert.equal(created.statusCode, 201, created.body);
    await pool.query('UPDATE memberships SET active = false, left_at = now() WHERE id = $1', [
      memberMembershipId,
    ]);
    const removedReplay = await createCheckin('member-token', {}, 'removed-member-replay');
    assert.equal(removedReplay.statusCode, 404);
    assert.ok(!removedReplay.body.includes('西湖晨练'));

    const ownerCreated = await createCheckin(
      'owner-token',
      { companionMembershipIds: [] },
      'deleted-trip-replay',
    );
    assert.equal(ownerCreated.statusCode, 201, ownerCreated.body);
    await trips.deleteTrip(owner.id, trip.id, 1);
    const deletedReplay = await createCheckin('owner-token', {}, 'deleted-trip-replay');
    assert.equal(deletedReplay.statusCode, 404);
    assert.ok(!deletedReplay.body.includes('西湖晨练'));
  });

  it('支持独立美食打卡，关联活动时继承行程日并拒绝日期不匹配', async () => {
    const independent = await createCheckin('owner-token', {
      tripDayId: null,
      activityId: null,
      type: 'food',
      title: '楼外楼',
    });
    assert.equal(independent.statusCode, 201, independent.body);
    assert.equal(independent.json<Checkin>().tripDayId, null);
    assert.equal(independent.json<Checkin>().type, 'food');

    const activity = await pool.query<{ id: string }>(
      `INSERT INTO activities (trip_id, trip_day_id, title, sort_order, created_by)
       VALUES ($1, $2, '西湖游船', 0, $3) RETURNING id`,
      [trip.id, days[0].id, owner.id],
    );
    const linked = await createCheckin('member-token', {
      tripDayId: undefined,
      activityId: activity.rows[0].id,
    });
    assert.equal(linked.statusCode, 201, linked.body);
    assert.equal(linked.json<Checkin>().tripDayId, days[0].id);
    assert.equal(linked.json<Checkin>().activityId, activity.rows[0].id);
    const mismatch = await createCheckin('owner-token', {
      tripDayId: days[1].id,
      activityId: activity.rows[0].id,
    });
    assert.equal(mismatch.statusCode, 400);
  });

  it('拒绝跨旅行地点、行程日、活动以及无效或重复同伴', async () => {
    const otherTrip = await trips.createTrip(owner.id, {
      name: '另一旅行',
      destinationName: '北京',
      startDate: '2027-03-01',
      endDate: '2027-03-01',
    });
    const otherDay = await pool.query<{ id: string }>(
      'SELECT id FROM trip_days WHERE trip_id = $1',
      [otherTrip.id],
    );
    const otherPlace = await pool.query<{ id: string }>(
      `INSERT INTO places (trip_id, source, name, coordinate_system, location, created_by)
       VALUES ($1, 'manual', '其他地点', 'WGS84', ST_GeogFromText('POINT(116.4 39.9)'), $2)
       RETURNING id`,
      [otherTrip.id, owner.id],
    );
    const otherActivity = await pool.query<{ id: string }>(
      `INSERT INTO activities (trip_id, trip_day_id, title, sort_order, created_by)
       VALUES ($1, $2, '其他活动', 0, $3) RETURNING id`,
      [otherTrip.id, otherDay.rows[0].id, owner.id],
    );
    const otherMembership = await pool.query<{ id: string }>(
      'SELECT id FROM memberships WHERE trip_id = $1 AND user_id = $2',
      [otherTrip.id, owner.id],
    );
    for (const overrides of [
      { placeId: otherPlace.rows[0].id },
      { tripDayId: otherDay.rows[0].id },
      { activityId: otherActivity.rows[0].id },
      { companionMembershipIds: [otherMembership.rows[0].id] },
      { companionMembershipIds: [removedMembershipId] },
      { companionMembershipIds: [memberMembershipId, memberMembershipId] },
    ]) {
      const response = await createCheckin('owner-token', overrides);
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.json().error.code, 'INVALID_REQUEST');
    }
    const count = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM checkins',
    );
    assert.equal(count.rows[0].count, 0);
    assert.ok(ownerMembershipId);
  });

  it('非成员、待审批者和已移除成员不能创建或列表，未登录返回 401', async () => {
    for (const token of ['removed-token', 'outsider-token', 'pending-token']) {
      const created = await createCheckin(token);
      assert.equal(created.statusCode, 404);
      assert.equal(created.json().error.code, 'NOT_FOUND');
      const listed = await request(token, 'GET', `/trips/${trip.id}/checkins`);
      assert.equal(listed.statusCode, 404);
    }
    assert.equal((await createCheckin(null)).statusCode, 401);
    assert.equal((await request(null, 'GET', `/trips/${trip.id}/checkins`)).statusCode, 401);
    const count = await pool.query('SELECT id FROM checkins');
    assert.equal(count.rowCount, 0);
  });

  it('正式列表排除草稿，按时间稳定游标分页且不泄露对象键', async () => {
    const checkinIds: string[] = [];
    for (const [title, time] of [
      ['八点', '08:00'],
      ['九点', '09:00'],
      ['十点', '10:00'],
      ['草稿', '12:00'],
    ] as const) {
      const response = await createCheckin('owner-token', { title, occurredTimeLocal: time });
      assert.equal(response.statusCode, 201, response.body);
      const id = response.json<Checkin>().id;
      if (title !== '草稿') {
        await publish(id);
        checkinIds.push(id);
      }
    }
    const first = await request('member-token', 'GET', `/trips/${trip.id}/checkins?limit=2`);
    assert.equal(first.statusCode, 200, first.body);
    const firstPage = first.json<CheckinListPage>();
    assert.deepEqual(
      firstPage.data.map((checkin) => checkin.title),
      ['十点', '九点'],
    );
    assert.equal(firstPage.page.hasMore, true);
    assert.ok(firstPage.page.nextCursor);
    assert.equal(firstPage.data[0].photos.length, 1);
    assert.ok(!first.body.includes('objectKey'));
    assert.ok(!first.body.includes('local-test'));

    const newer = await createCheckin('owner-token', {
      title: '十一点',
      occurredTimeLocal: '11:00',
    });
    await publish(newer.json<Checkin>().id);
    const second = await request(
      'member-token',
      'GET',
      `/trips/${trip.id}/checkins?limit=2&cursor=${encodeURIComponent(firstPage.page.nextCursor!)}`,
    );
    const secondPage = second.json<CheckinListPage>();
    assert.deepEqual(
      secondPage.data.map((checkin) => checkin.title),
      ['八点'],
    );
    assert.equal(secondPage.page.hasMore, false);
    assert.equal(secondPage.page.nextCursor, null);
    assert.equal(checkinIds.length, 3);
  });

  it('无效游标、跨用户或跨旅行游标及非法分页参数均返回 400', async () => {
    for (const time of ['08:00', '09:00']) {
      const created = await createCheckin('owner-token', { occurredTimeLocal: time });
      await publish(created.json<Checkin>().id);
    }
    const page = (
      await request('owner-token', 'GET', `/trips/${trip.id}/checkins?limit=1`)
    ).json<CheckinListPage>();
    const cursor = page.page.nextCursor!;
    assert.equal(
      (
        await request(
          'member-token',
          'GET',
          `/trips/${trip.id}/checkins?cursor=${encodeURIComponent(cursor)}`,
        )
      ).statusCode,
      400,
    );
    const otherTrip = await trips.createTrip(owner.id, {
      name: '空列表旅行',
      destinationName: '上海',
      startDate: '2027-04-01',
      endDate: '2027-04-01',
    });
    assert.equal(
      (
        await request(
          'owner-token',
          'GET',
          `/trips/${otherTrip.id}/checkins?cursor=${encodeURIComponent(cursor)}`,
        )
      ).statusCode,
      400,
    );
    for (const query of ['cursor=not-a-cursor', 'limit=0', 'limit=51', 'limit=abc']) {
      const response = await request('owner-token', 'GET', `/trips/${trip.id}/checkins?${query}`);
      assert.equal(response.statusCode, 400);
    }
    const empty = await request('owner-token', 'GET', `/trips/${otherTrip.id}/checkins`);
    assert.deepEqual(empty.json<CheckinListPage>(), {
      data: [],
      page: { nextCursor: null, hasMore: false },
    });
  });

  it('路由拒绝非法类型、评分、时间、客户端标准时间和草稿状态注入', async () => {
    for (const overrides of [
      { type: 'hotel' },
      { rating: 0 },
      { rating: 1.5 },
      { occurredOn: '2027-02-30' },
      { occurredTimeLocal: '25:00' },
      { occurredTimezone: '+08:00' },
      { occurredAt: '2027-02-01T00:30:00.000Z' },
      { status: 'published' },
    ]) {
      const response = await createCheckin('owner-token', overrides);
      assert.equal(response.statusCode, 400, response.body);
    }
    const count = await pool.query('SELECT id FROM checkins');
    assert.equal(count.rowCount, 0);
  });
});
