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
import { PostgresTripRepository } from './postgres-trip-repository.js';
import { TripService } from './trip-service.js';
import type { Trip, TripDay, TripUpdateResult } from './types.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('PostgreSQL 旅行编辑与乐观锁', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 3 });
  const users = new PostgresUserRepository(pool);
  const repository = new PostgresTripRepository(pool);
  const service = new TripService(
    repository,
    'Asia/Shanghai',
    () => new Date('2026-12-20T04:00:00.000Z'),
  );
  let app: FastifyInstance;
  let owner: AuthUser;
  let member: AuthUser;
  const authenticatedUsers = new Map<string, AuthUser>();

  before(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }), {
      authenticator: {
        async authenticate(token) {
          const user = authenticatedUsers.get(token);
          if (!user) {
            throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
          }
          return {
            sessionId: '3a4514a2-58c1-4b98-a62e-d70a5419d623',
            familyId: 'deff5c29-a786-474c-9309-90a1426d5d89',
            user,
          };
        },
      },
      tripService: service,
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'update-owner-openid' });
    member = await users.findOrCreateWechatUser({ openid: 'update-member-openid' });
    authenticatedUsers.clear();
    authenticatedUsers.set('owner-token', owner);
    authenticatedUsers.set('member-token', member);
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  async function createTrip(startDate = '2026-12-01', endDate = '2026-12-05'): Promise<Trip> {
    return service.createTrip(owner.id, {
      name: '原始旅行',
      destinationName: '杭州',
      startDate,
      endDate,
    });
  }

  async function addMember(tripId: string): Promise<void> {
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      tripId,
      member.id,
    ]);
  }

  function patchTrip(token: string, tripId: string, payload: unknown) {
    return app.inject({
      method: 'PATCH',
      url: `/trips/${tripId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: payload as Record<string, unknown>,
    });
  }

  it('成员缩短日期时保留活动并报告超范围日期，恢复后重新纳入', async () => {
    const trip = await createTrip();
    await addMember(trip.id);
    const days = await pool.query<{ id: string; trip_date: string }>(
      `SELECT id, trip_date::text AS trip_date FROM trip_days
       WHERE trip_id = $1 AND (trip_date = '2026-12-01' OR trip_date = '2026-12-05')`,
      [trip.id],
    );
    for (const day of days.rows) {
      await pool.query(
        `INSERT INTO activities (trip_id, trip_day_id, title, sort_order, created_by)
         VALUES ($1, $2, $3, 0, $4)`,
        [trip.id, day.id, `活动-${day.trip_date}`, owner.id],
      );
    }

    const shortened = await patchTrip('member-token', trip.id, {
      name: '缩短后的旅行',
      startDate: '2026-12-02',
      endDate: '2026-12-04',
      version: 1,
    });
    assert.equal(shortened.statusCode, 200, shortened.body);
    const shortenedTrip = shortened.json<TripUpdateResult>();
    assert.equal(shortenedTrip.version, 2);
    assert.deepEqual(shortenedTrip.outOfRangeDays, ['2026-12-01', '2026-12-05']);
    assert.equal(shortenedTrip.name, '缩短后的旅行');
    const remaining = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM trip_days WHERE trip_id = $1) AS days,
         (SELECT count(*)::int FROM activities WHERE trip_id = $1 AND deleted_at IS NULL) AS activities`,
      [trip.id],
    );
    assert.deepEqual(remaining.rows[0], { days: 5, activities: 2 });

    const itinerary = await app.inject({
      method: 'GET',
      url: `/trips/${trip.id}/days`,
      headers: { authorization: 'Bearer member-token' },
    });
    assert.equal(itinerary.statusCode, 200, itinerary.body);
    const shortenedDays = itinerary.json<TripDay[]>();
    assert.equal(shortenedDays.length, 5);
    assert.deepEqual(
      shortenedDays.filter((day) => day.outOfRange).map((day) => day.date),
      ['2026-12-01', '2026-12-05'],
    );
    assert.deepEqual(
      shortenedDays
        .flatMap((day) => day.activities)
        .map((activity) => ({ title: activity.title, outOfRange: activity.outOfRange })),
      [
        { title: '活动-2026-12-01', outOfRange: true },
        { title: '活动-2026-12-05', outOfRange: true },
      ],
    );

    const restored = await patchTrip('owner-token', trip.id, {
      startDate: '2026-12-01',
      endDate: '2026-12-05',
      version: 2,
    });
    assert.equal(restored.statusCode, 200, restored.body);
    const restoredTrip = restored.json<TripUpdateResult>();
    assert.equal(restoredTrip.version, 3);
    assert.equal('outOfRangeDays' in restoredTrip, false);
    const restoredDays = await pool.query<{ count: number; activities: number }>(
      `SELECT
         (SELECT count(*)::int FROM trip_days WHERE trip_id = $1) AS count,
         (SELECT count(*)::int FROM activities WHERE trip_id = $1 AND deleted_at IS NULL) AS activities`,
      [trip.id],
    );
    assert.deepEqual(restoredDays.rows[0], { count: 5, activities: 2 });
  });

  it('扩展日期只新增缺失行程日，不产生重复日期', async () => {
    const trip = await createTrip('2026-12-03', '2026-12-03');
    const expanded = await patchTrip('owner-token', trip.id, {
      startDate: '2026-12-01',
      endDate: '2026-12-04',
      version: 1,
    });
    assert.equal(expanded.statusCode, 200, expanded.body);
    const days = await pool.query<{ trip_date: string }>(
      'SELECT trip_date::text AS trip_date FROM trip_days WHERE trip_id = $1 ORDER BY trip_date',
      [trip.id],
    );
    assert.deepEqual(
      days.rows.map((day) => day.trip_date),
      ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'],
    );
  });

  it('旧版本更新返回 409 和最新对象，不覆盖他人修改', async () => {
    const trip = await createTrip();
    await addMember(trip.id);
    const first = await patchTrip('owner-token', trip.id, {
      name: '所有者刚保存的名称',
      version: 1,
    });
    assert.equal(first.statusCode, 200, first.body);

    const conflict = await patchTrip('member-token', trip.id, {
      name: '旧页面不应覆盖',
      version: 1,
    });
    assert.equal(conflict.statusCode, 409, conflict.body);
    const body = conflict.json<{
      error: { code: string; current: Trip };
    }>();
    assert.equal(body.error.code, 'VERSION_CONFLICT');
    assert.equal(body.error.current.name, '所有者刚保存的名称');
    assert.equal(body.error.current.version, 2);
    const current = await service.getTrip(owner.id, trip.id);
    assert.equal(current.name, '所有者刚保存的名称');
    assert.equal(current.version, 2);
  });

  it('非成员编辑统一返回 404', async () => {
    const trip = await createTrip();
    const response = await patchTrip('member-token', trip.id, {
      name: '越权修改',
      version: 1,
    });
    assert.equal(response.statusCode, 404);
    assert.equal(response.json().error.code, 'NOT_FOUND');
    const days = await app.inject({
      method: 'GET',
      url: `/trips/${trip.id}/days`,
      headers: { authorization: 'Bearer member-token' },
    });
    assert.equal(days.statusCode, 404);
    assert.equal(days.json().error.code, 'NOT_FOUND');
    assert.equal((await service.getTrip(owner.id, trip.id)).name, '原始旅行');
  });
});
