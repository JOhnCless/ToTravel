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
import type { Activity, Trip, TripDay } from '../trips/types.js';
import { ActivityService } from './activity-service.js';
import { PostgresActivityRepository } from './postgres-activity-repository.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('活动维护、乐观锁与原子排序', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 12 });
  const users = new PostgresUserRepository(pool);
  const tripService = new TripService(new PostgresTripRepository(pool));
  const activityService = new ActivityService(new PostgresActivityRepository(pool));
  const authenticatedUsers = new Map<string, AuthUser>();
  let app: FastifyInstance;
  let owner: AuthUser;
  let member: AuthUser;
  let outsider: AuthUser;
  let trip: Trip;
  let days: { id: string; trip_date: string }[];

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
      tripService,
      activityService,
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'activity-owner' });
    member = await users.findOrCreateWechatUser({ openid: 'activity-member' });
    outsider = await users.findOrCreateWechatUser({ openid: 'activity-outsider' });
    authenticatedUsers.clear();
    authenticatedUsers.set('owner-token', owner);
    authenticatedUsers.set('member-token', member);
    authenticatedUsers.set('outsider-token', outsider);
    trip = await tripService.createTrip(owner.id, {
      name: '活动旅行',
      destinationName: '杭州',
      startDate: '2027-02-01',
      endDate: '2027-02-03',
    });
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      trip.id,
      member.id,
    ]);
    days = (
      await pool.query<{ id: string; trip_date: string }>(
        `SELECT id, trip_date::text AS trip_date FROM trip_days WHERE trip_id = $1 ORDER BY trip_date`,
        [trip.id],
      )
    ).rows;
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  function request(
    token: string | null,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown,
  ) {
    return app.inject({
      method,
      url,
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
      payload: payload as Record<string, unknown> | undefined,
    });
  }

  async function createActivity(
    token: string | null = 'owner-token',
    overrides: Record<string, unknown> = {},
  ) {
    return request(token, 'POST', `/trips/${trip.id}/activities`, {
      tripDayId: days[0].id,
      title: '  西湖散步  ',
      note: '  慢走  ',
      startTime: '09:30',
      endTime: '11:00',
      ...overrides,
    });
  }

  it('成员可创建活动，名称规范化、默认顺序和超范围标记正确', async () => {
    const first = await createActivity('member-token');
    assert.equal(first.statusCode, 201, first.body);
    const activity = first.json<Activity>();
    assert.equal(activity.title, '西湖散步');
    assert.equal(activity.note, '慢走');
    assert.equal(activity.sortOrder, 0);
    assert.equal(activity.outOfRange, false);
    assert.equal(activity.version, 1);
    const second = await createActivity('owner-token', {
      title: '第二项',
      startTime: null,
      endTime: null,
    });
    assert.equal(second.statusCode, 201, second.body);
    assert.equal(second.json<Activity>().sortOrder, 1);

    await tripService.updateTrip(owner.id, trip.id, {
      startDate: '2027-02-02',
      endDate: '2027-02-03',
      version: 1,
    });
    const outside = await createActivity('owner-token', { title: '范围外仍保留' });
    assert.equal(outside.statusCode, 201, outside.body);
    assert.equal(outside.json<Activity>().outOfRange, true);
  });

  it('拒绝空标题、非法倒置时间、跨旅行日期地点及非成员访问', async () => {
    for (const overrides of [
      { title: '   ' },
      { startTime: '25:00' },
      { startTime: '12:00', endTime: '11:59' },
      { tripDayId: '00000000-0000-4000-8000-000000000000' },
    ]) {
      const response = await createActivity('owner-token', overrides);
      assert.ok([400, 404].includes(response.statusCode), response.body);
      assert.equal(
        response.json().error.code === 'INVALID_REQUEST' ||
          response.json().error.code === 'NOT_FOUND',
        true,
      );
    }
    const otherTrip = await tripService.createTrip(owner.id, {
      name: '另一旅行',
      destinationName: '北京',
      startDate: '2027-03-01',
      endDate: '2027-03-01',
    });
    const place = await pool.query<{ id: string }>(
      `INSERT INTO places (trip_id, source, name, coordinate_system, location, created_by)
       VALUES ($1, 'manual', '其他旅行地点', 'WGS84', ST_GeogFromText('POINT(116.4 39.9)'), $2) RETURNING id`,
      [otherTrip.id, owner.id],
    );
    const crossPlace = await createActivity('owner-token', { placeId: place.rows[0].id });
    assert.equal(crossPlace.statusCode, 400);
    const outside = await createActivity('outsider-token');
    assert.equal(outside.statusCode, 404);
    assert.equal((await createActivity(null)).statusCode, 401);
    const count = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM activities`,
    );
    assert.equal(count.rows[0].count, 0);
  });

  it('旧版本编辑返回最新对象，合并未修改时间后仍校验倒置', async () => {
    const created = (await createActivity()).json<Activity>();
    const changed = await request('member-token', 'PATCH', `/activities/${created.id}`, {
      title: '成员修改',
      note: null,
      version: 1,
    });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal(changed.json<Activity>().version, 2);
    assert.equal(changed.json<Activity>().note, null);
    const conflict = await request('owner-token', 'PATCH', `/activities/${created.id}`, {
      title: '旧页面覆盖',
      version: 1,
    });
    assert.equal(conflict.statusCode, 409, conflict.body);
    assert.equal(conflict.json().error.code, 'VERSION_CONFLICT');
    assert.equal(conflict.json().error.current.title, '成员修改');
    assert.equal(conflict.json().error.current.version, 2);
    const inverted = await request('member-token', 'PATCH', `/activities/${created.id}`, {
      startTime: '12:00',
      version: 2,
    });
    assert.equal(inverted.statusCode, 400);
    const current = await pool.query<{ title: string; version: number }>(
      `SELECT title, version FROM activities WHERE id = $1`,
      [created.id],
    );
    assert.deepEqual(current.rows[0], { title: '成员修改', version: 2 });
  });

  it('两名有效成员基于同一版本并发编辑时仅一个写入成功', async () => {
    const created = await createActivity('member-token');
    assert.equal(created.statusCode, 201, created.body);
    const activity = created.json<Activity>();
    const updates = [
      { token: 'owner-token', title: '所有者并发修改' },
      { token: 'member-token', title: '成员并发修改' },
    ] as const;

    const responses = await Promise.all(
      updates.map(({ token, title }) =>
        request(token, 'PATCH', `/activities/${activity.id}`, {
          title,
          version: activity.version,
        }),
      ),
    );

    assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 409]);
    const winnerIndex = responses.findIndex((response) => response.statusCode === 200);
    const loserIndex = responses.findIndex((response) => response.statusCode === 409);
    const winner = responses[winnerIndex].json<Activity>();
    const conflict = responses[loserIndex].json<{ error: { code: string; current: Activity } }>();
    assert.equal(winner.title, updates[winnerIndex].title);
    assert.equal(winner.version, activity.version + 1);
    assert.equal(conflict.error.code, 'VERSION_CONFLICT');
    assert.deepEqual(conflict.error.current, winner);

    const stored = await pool.query<{ title: string; version: number; updated_by: string }>(
      'SELECT title, version, updated_by FROM activities WHERE id = $1',
      [activity.id],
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
       FROM audit_events WHERE object_type = 'activity' AND object_id = $1 AND action = 'update'`,
      [activity.id],
    );
    assert.equal(audits.rows[0].count, successfulWrites);
    assert.equal(audits.rows[0].actor_user_id, winner.updatedBy);
  });

  it('删除设置 30 天清理时间和审计，列表隐藏且旅行恢复不会误还原', async () => {
    const activity = (await createActivity()).json<Activity>();
    const conflict = await request('owner-token', 'DELETE', `/activities/${activity.id}`, {
      version: 0,
    });
    assert.equal(conflict.statusCode, 400);
    const removed = await request('member-token', 'DELETE', `/activities/${activity.id}`, {
      version: 1,
    });
    assert.equal(removed.statusCode, 204, removed.body);
    const deleted = await pool.query<{ correct: boolean; independent: boolean; audits: number }>(
      `SELECT purge_after = deleted_at + interval '30 days' AS correct,
              deleted_with_trip_at IS NULL AS independent,
              (SELECT count(*)::int FROM audit_events WHERE object_id = $1 AND action = 'delete') AS audits
       FROM activities WHERE id = $1`,
      [activity.id],
    );
    assert.deepEqual(deleted.rows[0], { correct: true, independent: true, audits: 1 });
    const itinerary = await request('member-token', 'GET', `/trips/${trip.id}/days`);
    assert.equal(itinerary.json<TripDay[]>()[0].activities.length, 0);
    assert.equal(
      (
        await request('member-token', 'PATCH', `/activities/${activity.id}`, {
          title: '不可编辑',
          version: 2,
        })
      ).statusCode,
      404,
    );

    await tripService.deleteTrip(owner.id, trip.id, 1);
    await tripService.restoreTrip(owner.id, trip.id);
    const afterRestore = await pool.query<{ deleted: boolean }>(
      `SELECT deleted_at IS NOT NULL AS deleted FROM activities WHERE id = $1`,
      [activity.id],
    );
    assert.equal(afterRestore.rows[0].deleted, true);
  });

  it('完整排序原子生效，重复缺失额外和跨日 ID 不改变顺序', async () => {
    const activities: Activity[] = [];
    for (const title of ['甲', '乙', '丙']) {
      activities.push(
        (
          await createActivity('owner-token', { title, startTime: null, endTime: null })
        ).json<Activity>(),
      );
    }
    const reversed = [...activities].reverse().map((activity) => activity.id);
    const reordered = await request(
      'member-token',
      'POST',
      `/trips/${trip.id}/activities/reorder`,
      {
        tripDayId: days[0].id,
        activityIds: reversed,
      },
    );
    assert.equal(reordered.statusCode, 200, reordered.body);
    assert.deepEqual(
      reordered.json().data.map((activity: Activity) => activity.id),
      reversed,
    );
    assert.deepEqual(
      reordered.json().data.map((activity: Activity) => activity.sortOrder),
      [0, 1, 2],
    );

    const invalidSets = [
      [activities[0].id, activities[0].id, activities[1].id],
      [activities[0].id, activities[1].id],
      [...activities.map((activity) => activity.id), '00000000-0000-4000-8000-000000000000'],
    ];
    for (const activityIds of invalidSets) {
      const response = await request(
        'owner-token',
        'POST',
        `/trips/${trip.id}/activities/reorder`,
        { tripDayId: days[0].id, activityIds },
      );
      assert.equal(response.statusCode, 400, response.body);
    }
    const crossDay = await request('owner-token', 'POST', `/trips/${trip.id}/activities/reorder`, {
      tripDayId: days[1].id,
      activityIds: activities.map((activity) => activity.id),
    });
    assert.equal(crossDay.statusCode, 400);
    const stored = await pool.query<{ id: string }>(
      `SELECT id FROM activities WHERE trip_day_id = $1 AND deleted_at IS NULL ORDER BY sort_order`,
      [days[0].id],
    );
    assert.deepEqual(
      stored.rows.map((row) => row.id),
      reversed,
    );
  });

  it('并发排序不会留下部分顺序，审计失败时所有排序更新回滚', async () => {
    const activities: Activity[] = [];
    for (const title of ['甲', '乙', '丙']) {
      activities.push(
        (
          await createActivity('owner-token', { title, startTime: null, endTime: null })
        ).json<Activity>(),
      );
    }
    const forward = activities.map((activity) => activity.id);
    const backward = [...forward].reverse();
    const responses = await Promise.all(
      [forward, backward].map((activityIds) =>
        request('owner-token', 'POST', `/trips/${trip.id}/activities/reorder`, {
          tripDayId: days[0].id,
          activityIds,
        }),
      ),
    );
    assert.deepEqual(
      responses.map((response) => response.statusCode),
      [200, 200],
    );
    const finalRows = (
      await pool.query<{ id: string; sort_order: number }>(
        `SELECT id, sort_order FROM activities WHERE trip_day_id = $1 ORDER BY sort_order`,
        [days[0].id],
      )
    ).rows;
    assert.ok(
      [forward, backward].some((expected) =>
        expected.every(
          (id, index) => finalRows[index].id === id && finalRows[index].sort_order === index,
        ),
      ),
    );

    await pool.query(`
      CREATE FUNCTION reject_reorder_audit_test() RETURNS trigger AS $$
      BEGIN IF NEW.action = 'reorder' THEN RAISE EXCEPTION 'forced reorder audit failure'; END IF; RETURN NEW; END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER reject_reorder_audit_test_trigger BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION reject_reorder_audit_test();
    `);
    const before = finalRows.map((row) => row.id);
    try {
      const failed = await request('owner-token', 'POST', `/trips/${trip.id}/activities/reorder`, {
        tripDayId: days[0].id,
        activityIds: [...before].reverse(),
      });
      assert.equal(failed.statusCode, 500);
      const after = (
        await pool.query<{ id: string }>(
          `SELECT id FROM activities WHERE trip_day_id = $1 ORDER BY sort_order`,
          [days[0].id],
        )
      ).rows.map((row) => row.id);
      assert.deepEqual(after, before);
    } finally {
      await pool.query('DROP TRIGGER reject_reorder_audit_test_trigger ON audit_events');
      await pool.query('DROP FUNCTION reject_reorder_audit_test()');
    }
  });

  it('已移除成员不能读取或修改活动', async () => {
    const activity = (await createActivity('member-token')).json<Activity>();
    await pool.query(
      `UPDATE memberships SET active = false, left_at = now() WHERE trip_id = $1 AND user_id = $2`,
      [trip.id, member.id],
    );
    assert.equal(
      (
        await request('member-token', 'PATCH', `/activities/${activity.id}`, {
          title: '越权',
          version: 1,
        })
      ).statusCode,
      404,
    );
    assert.equal(
      (await request('member-token', 'DELETE', `/activities/${activity.id}`, { version: 1 }))
        .statusCode,
      404,
    );
    assert.equal((await createActivity('member-token', { title: '越权新增' })).statusCode, 404);
    assert.equal(
      (
        await request('member-token', 'POST', `/trips/${trip.id}/activities/reorder`, {
          tripDayId: days[0].id,
          activityIds: [activity.id],
        })
      ).statusCode,
      404,
    );
  });
});
