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
import type { Trip, TripListPage } from './types.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('PostgreSQL 旅行软删除与恢复', { skip: !testDatabaseUrl }, () => {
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
            sessionId: 'eae7c76f-4270-454f-a0a0-e67453cbec64',
            familyId: '8e30f4a5-153d-49b9-85ea-a988aa0b991d',
            user,
          };
        },
      },
      tripService: service,
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'delete-owner-openid' });
    member = await users.findOrCreateWechatUser({ openid: 'delete-member-openid' });
    authenticatedUsers.clear();
    authenticatedUsers.set('owner-token', owner);
    authenticatedUsers.set('member-token', member);
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  async function createTrip(): Promise<Trip> {
    return service.createTrip(owner.id, {
      name: '回收站旅行',
      destinationName: '杭州',
      startDate: '2026-12-01',
      endDate: '2026-12-03',
    });
  }

  function deleteTrip(token: string, tripId: string, version: number) {
    return app.inject({
      method: 'DELETE',
      url: `/trips/${tripId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { version },
    });
  }

  function restoreTrip(token: string, tripId: string) {
    return app.inject({
      method: 'POST',
      url: `/trips/${tripId}/restore`,
      headers: { authorization: `Bearer ${token}` },
    });
  }

  it('删除隐藏旅行并级联内容，恢复保留关系且不误还原旧回收站内容', async () => {
    const trip = await createTrip();
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      trip.id,
      member.id,
    ]);
    const day = await pool.query<{ id: string }>(
      'SELECT id FROM trip_days WHERE trip_id = $1 ORDER BY trip_date LIMIT 1',
      [trip.id],
    );
    const activeActivity = await pool.query<{ id: string }>(
      `INSERT INTO activities (trip_id, trip_day_id, title, sort_order, created_by)
       VALUES ($1, $2, '随旅行删除的活动', 0, $3) RETURNING id`,
      [trip.id, day.rows[0].id, owner.id],
    );
    const oldActivity = await pool.query<{ id: string }>(
      `INSERT INTO activities (
         trip_id, trip_day_id, title, sort_order, created_by,
         deleted_at, deleted_by, purge_after
       ) VALUES ($1, $2, '此前单独删除的活动', 1, $3, now() - interval '1 day', $3,
                 now() + interval '29 days') RETURNING id`,
      [trip.id, day.rows[0].id, owner.id],
    );
    const place = await pool.query<{ id: string }>(
      `INSERT INTO places (source, name, coordinate_system, location)
       VALUES ('manual', '测试地点', 'WGS84', ST_GeogFromText('POINT(120.155 30.274)'))
       RETURNING id`,
    );
    const activeCheckin = await pool.query<{ id: string }>(
      `INSERT INTO checkins (
         trip_id, trip_day_id, type, title, place_id,
         occurred_on, occurred_time_local, occurred_timezone, occurred_at, status, created_by
       ) VALUES ($1, $2, 'attraction', '随旅行删除的打卡', $3,
                 '2026-12-01', '12:00', 'Asia/Shanghai', now(), 'published', $4) RETURNING id`,
      [trip.id, day.rows[0].id, place.rows[0].id, owner.id],
    );
    const oldCheckin = await pool.query<{ id: string }>(
      `INSERT INTO checkins (
         trip_id, trip_day_id, type, title, place_id,
         occurred_on, occurred_time_local, occurred_timezone, occurred_at, status, created_by,
         deleted_at, deleted_by, purge_after
       ) VALUES ($1, $2, 'attraction', '此前单独删除的打卡', $3,
                 '2026-12-01', '13:00', 'Asia/Shanghai', now(), 'published', $4,
                 now() - interval '1 day', $4, now() + interval '29 days') RETURNING id`,
      [trip.id, day.rows[0].id, place.rows[0].id, owner.id],
    );

    const deleted = await deleteTrip('owner-token', trip.id, 1);
    assert.equal(deleted.statusCode, 204, deleted.body);
    const parent = await pool.query<{
      purge_correct: boolean;
      cascade_activity: boolean;
      cascade_checkin: boolean;
    }>(
      `SELECT
         purge_after = deleted_at + interval '30 days' AS purge_correct,
         EXISTS (
           SELECT 1 FROM activities a
           WHERE a.id = $2 AND a.deleted_at = trips.deleted_at
             AND a.deleted_with_trip_at = trips.deleted_at
         ) AS cascade_activity,
         EXISTS (
           SELECT 1 FROM checkins c
           WHERE c.id = $3 AND c.deleted_at = trips.deleted_at
             AND c.deleted_with_trip_at = trips.deleted_at
         ) AS cascade_checkin
       FROM trips WHERE id = $1`,
      [trip.id, activeActivity.rows[0].id, activeCheckin.rows[0].id],
    );
    assert.deepEqual(parent.rows[0], {
      purge_correct: true,
      cascade_activity: true,
      cascade_checkin: true,
    });
    const hidden = await app.inject({
      method: 'GET',
      url: `/trips/${trip.id}`,
      headers: { authorization: 'Bearer owner-token' },
    });
    assert.equal(hidden.statusCode, 404);
    const list = await app.inject({
      method: 'GET',
      url: '/trips',
      headers: { authorization: 'Bearer owner-token' },
    });
    assert.deepEqual(list.json<TripListPage>().data, []);

    const restored = await restoreTrip('owner-token', trip.id);
    assert.equal(restored.statusCode, 200, restored.body);
    assert.equal(restored.json<Trip>().version, 3);
    const state = await pool.query(
      `SELECT
         (SELECT deleted_at IS NULL AND deleted_with_trip_at IS NULL FROM activities WHERE id = $2) AS activity_restored,
         (SELECT deleted_at IS NOT NULL AND deleted_with_trip_at IS NULL FROM activities WHERE id = $3) AS old_activity_kept,
         (SELECT deleted_at IS NULL AND deleted_with_trip_at IS NULL FROM checkins WHERE id = $4) AS checkin_restored,
         (SELECT deleted_at IS NOT NULL AND deleted_with_trip_at IS NULL FROM checkins WHERE id = $5) AS old_checkin_kept,
         (SELECT count(*)::int FROM memberships WHERE trip_id = $1 AND active) AS members,
         (SELECT count(*)::int FROM trip_days WHERE trip_id = $1) AS days`,
      [
        trip.id,
        activeActivity.rows[0].id,
        oldActivity.rows[0].id,
        activeCheckin.rows[0].id,
        oldCheckin.rows[0].id,
      ],
    );
    assert.deepEqual(state.rows[0], {
      activity_restored: true,
      old_activity_kept: true,
      checkin_restored: true,
      old_checkin_kept: true,
      members: 2,
      days: 3,
    });
  });

  it('普通成员不能删除或恢复旅行', async () => {
    const trip = await createTrip();
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      trip.id,
      member.id,
    ]);
    const response = await deleteTrip('member-token', trip.id, 1);
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().error.code, 'FORBIDDEN');
    assert.equal((await service.getTrip(owner.id, trip.id)).version, 1);

    const restored = await restoreTrip('member-token', trip.id);
    assert.equal(restored.statusCode, 403);
    assert.equal(restored.json().error.code, 'FORBIDDEN');
  });

  it('删除携带旧版本返回 409 且不移入回收站', async () => {
    const trip = await createTrip();
    await service.setArchived(owner.id, trip.id, true, 1);
    const conflict = await deleteTrip('owner-token', trip.id, 1);
    assert.equal(conflict.statusCode, 409, conflict.body);
    const body = conflict.json<{ error: { code: string; current: Trip } }>();
    assert.equal(body.error.code, 'VERSION_CONFLICT');
    assert.equal(body.error.current.version, 2);
    assert.equal((await service.getTrip(owner.id, trip.id)).archivedAt !== null, true);
  });

  it('超过恢复期限的旅行不能恢复', async () => {
    const trip = await createTrip();
    assert.equal((await deleteTrip('owner-token', trip.id, 1)).statusCode, 204);
    await pool.query(`UPDATE trips SET purge_after = now() - interval '1 second' WHERE id = $1`, [
      trip.id,
    ]);
    const response = await restoreTrip('owner-token', trip.id);
    assert.equal(response.statusCode, 404);
    assert.equal(response.json().error.code, 'NOT_FOUND');
  });
});
