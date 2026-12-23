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
import { PostgresTripRepository } from '../trips/postgres-trip-repository.js';
import { TripService } from '../trips/trip-service.js';
import { PostgresStatsRepository } from './postgres-stats-repository.js';
import { StatsService } from './stats-service.js';
import type { TripStats } from './types.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

interface CheckinSeed {
  tripId?: string;
  placeId: string;
  type?: 'food' | 'attraction';
  occurredOn?: string;
  occurredAt?: string;
  status?: 'draft' | 'published';
  deleted?: boolean;
}

describe('旅行统计 PostgreSQL 固定数据集与路由集成', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 6 });
  const users = new PostgresUserRepository(pool);
  const trips = new TripService(new PostgresTripRepository(pool));
  const authenticatedUsers = new Map<string, AuthUser>();
  let app: FastifyInstance;
  let owner: AuthUser;
  let member: AuthUser;
  let pending: AuthUser;
  let outsider: AuthUser;
  let removed: AuthUser;
  let tripId: string;
  let otherTripId: string;
  let statsQueries = 0;

  before(async () => {
    const boundQuery = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
    const countingPool = {
      query: (...args: unknown[]) => {
        statsQueries += 1;
        return boundQuery(...args);
      },
    } as unknown as pg.Pool;
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }), {
      authenticator: {
        async authenticate(token) {
          if (token === 'cancelled-token') {
            throw new AuthError('FORBIDDEN', '账号已注销，不能继续访问', 403);
          }
          const user = authenticatedUsers.get(token);
          if (!user) throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
          return {
            sessionId: 'f9ea3750-5c8f-4e21-a68c-bf84a09b9c5f',
            familyId: 'f209d711-1298-4a4b-a1ba-e9a64f4125e7',
            user,
          };
        },
      },
      statsService: new StatsService(new PostgresStatsRepository(countingPool)),
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'stats-owner' });
    member = await users.findOrCreateWechatUser({ openid: 'stats-member' });
    pending = await users.findOrCreateWechatUser({ openid: 'stats-pending' });
    outsider = await users.findOrCreateWechatUser({ openid: 'stats-outsider' });
    removed = await users.findOrCreateWechatUser({ openid: 'stats-removed' });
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
    tripId = (
      await trips.createTrip(owner.id, {
        name: '统计固定旅行',
        destinationName: '杭州',
        startDate: '2027-03-01',
        endDate: '2027-03-03',
      })
    ).id;
    otherTripId = (
      await trips.createTrip(owner.id, {
        name: '隔离旅行',
        destinationName: '北京',
        startDate: '2027-03-01',
        endDate: '2027-03-01',
      })
    ).id;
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
      [tripId, 'c'.repeat(64), owner.id, pending.id],
    );
    await seedFixedDataset();
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  async function insertPlace(targetTripId: string, name: string, city: string | null) {
    return (
      await pool.query<{ id: string }>(
        `INSERT INTO places (trip_id, source, name, city, coordinate_system, location, created_by)
         VALUES ($1, 'manual', $2, $3, 'WGS84', ST_GeogFromText('POINT(120.155 30.274)'), $4)
         RETURNING id`,
        [targetTripId, name, city, owner.id],
      )
    ).rows[0].id;
  }

  async function addActivity(
    date: string,
    placeId: string | null,
    options: { tripId?: string; deleted?: boolean } = {},
  ) {
    const targetTripId = options.tripId ?? tripId;
    const day = (
      await pool.query<{ id: string }>(
        'SELECT id FROM trip_days WHERE trip_id = $1 AND trip_date = $2',
        [targetTripId, date],
      )
    ).rows[0];
    await pool.query(
      `INSERT INTO activities (trip_id, trip_day_id, title, place_id, sort_order, created_by, deleted_at)
       VALUES ($1, $2, '统计活动', $3, 0, $4, $5)`,
      [targetTripId, day.id, placeId, owner.id, options.deleted ? new Date() : null],
    );
  }

  async function addCheckin(seed: CheckinSeed): Promise<string> {
    const targetTripId = seed.tripId ?? tripId;
    const occurredOn = seed.occurredOn ?? '2027-03-01';
    return (
      await pool.query<{ id: string }>(
        `INSERT INTO checkins (
           trip_id, type, status, title, place_id, occurred_on, occurred_time_local,
           occurred_timezone, occurred_at, created_by, deleted_at
         ) VALUES ($1, $2, $3, '统计打卡', $4, $5, '23:30', 'America/Los_Angeles',
                   $6::timestamptz, $7, $8)
         RETURNING id`,
        [
          targetTripId,
          seed.type ?? 'attraction',
          seed.status ?? 'published',
          seed.placeId,
          occurredOn,
          seed.occurredAt ?? '2027-03-02T07:30:00Z',
          owner.id,
          seed.deleted ? new Date() : null,
        ],
      )
    ).rows[0].id;
  }

  async function addPhoto(
    checkinId: string,
    status: 'pending' | 'uploaded' | 'failed' | 'purged' = 'uploaded',
    deleted = false,
  ) {
    await pool.query(
      `INSERT INTO checkin_photos (
         checkin_id, storage_bucket, object_key, mime_type, size_bytes, sort_order, status, deleted_at
       ) VALUES ($1, 'private-stats-secret', $2, 'image/jpeg', 1000, 0, $3, $4)`,
      [checkinId, `private/stats-${randomUUID()}`, status, deleted ? new Date() : null],
    );
  }

  async function seedFixedDataset() {
    const hangzhouA = await insertPlace(tripId, '地点 A', ' Hangzhou ');
    const hangzhouB = await insertPlace(tripId, '地点 B', 'ｈａｎｇｚｈｏｕ');
    const noCity = await insertPlace(tripId, '无城市手动地点', '  ');
    const shanghai = await insertPlace(tripId, '跨时区补录地点', '上海');
    const guangzhou = await insertPlace(tripId, '第三日地点', '广州');
    const deletedActivityPlace = await insertPlace(tripId, '删除活动地点', '删除城市');
    const draftPlace = await insertPlace(tripId, '草稿地点', '草稿城市');
    const deletedCheckinPlace = await insertPlace(tripId, '删除打卡地点', '删除打卡城市');

    await addActivity('2027-03-01', hangzhouA);
    await addActivity('2027-03-01', noCity);
    await addActivity('2027-03-01', null);
    await addActivity('2027-03-01', deletedActivityPlace, { deleted: true });

    const food = await addCheckin({ placeId: hangzhouA, type: 'food' });
    await addPhoto(food);
    await addPhoto(food);
    await addPhoto(food, 'uploaded', true);
    await addPhoto(food, 'pending');
    await addPhoto(food, 'failed');
    await addPhoto(food, 'purged');

    const attraction = await addCheckin({ placeId: hangzhouB });
    await addPhoto(attraction);
    const secondFood = await addCheckin({
      placeId: noCity,
      type: 'food',
      occurredOn: '2027-03-02',
      occurredAt: '2027-03-03T07:30:00Z',
    });
    await addPhoto(secondFood);
    const backfilled = await addCheckin({ placeId: shanghai });
    await addPhoto(backfilled);
    const thirdDay = await addCheckin({
      placeId: guangzhou,
      occurredOn: '2027-03-03',
      occurredAt: '2027-03-04T07:30:00Z',
    });
    await addPhoto(thirdDay);

    const draft = await addCheckin({ placeId: draftPlace, status: 'draft' });
    await addPhoto(draft);
    const deleted = await addCheckin({ placeId: deletedCheckinPlace, deleted: true });
    await addPhoto(deleted);

    const otherPlace = await insertPlace(otherTripId, '其他旅行地点', '北京');
    await addActivity('2027-03-01', otherPlace, { tripId: otherTripId });
    const otherCheckin = await addCheckin({ tripId: otherTripId, placeId: otherPlace });
    await addPhoto(otherCheckin);
  }

  function getStats(token: string | undefined, query = '', requestedTripId = tripId) {
    return app.inject({
      method: 'GET',
      url: `/trips/${requestedTripId}/stats${query ? `?${query}` : ''}`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  it('固定数据集的六项数字、城市/地点去重、状态和跨旅行隔离完全匹配', async () => {
    statsQueries = 0;
    const response = await getStats('owner-token');
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json<TripStats>(), {
      days: 3,
      cities: 3,
      places: 5,
      checkins: 5,
      photos: 6,
      foodCheckins: 2,
    });
    assert.equal(statsQueries, 1, '一次统计只能执行一条鉴权与聚合 SQL，不得 N+1');
    for (const secret of [
      'private-stats-secret',
      'private/stats-',
      'object_key',
      'storage_bucket',
      'raw_payload',
      'created_by',
      '其他旅行地点',
    ]) {
      assert.ok(!response.body.includes(secret), `不应泄露 ${secret}`);
    }
    const other = await getStats('owner-token', '', otherTripId);
    assert.deepEqual(other.json(), {
      days: 1,
      cities: 1,
      places: 1,
      checkins: 1,
      photos: 1,
      foodCheckins: 0,
    });
  });

  it('from/to 含首尾，活动按 trip_date、补录按 occurred_on，days 不随筛选缩短', async () => {
    const firstDay = await getStats('owner-token', 'from=2027-03-01&to=2027-03-01');
    assert.equal(firstDay.statusCode, 200, firstDay.body);
    assert.deepEqual(firstDay.json(), {
      days: 3,
      cities: 2,
      places: 4,
      checkins: 3,
      photos: 4,
      foodCheckins: 1,
    });
    const secondDay = await getStats('owner-token', 'from=2027-03-02&to=2027-03-02');
    assert.deepEqual(secondDay.json(), {
      days: 3,
      cities: 0,
      places: 1,
      checkins: 1,
      photos: 1,
      foodCheckins: 1,
    });
    const empty = await getStats('owner-token', 'from=2027-04-01&to=2027-04-01');
    assert.deepEqual(empty.json(), {
      days: 3,
      cities: 0,
      places: 0,
      checkins: 0,
      photos: 0,
      foodCheckins: 0,
    });
  });

  it('所有者/有效成员和归档旅行可读，权限实时变化且其他角色不可枚举', async () => {
    await pool.query('UPDATE trips SET archived_at = now(), archived_by = $1 WHERE id = $2', [
      owner.id,
      tripId,
    ]);
    for (const token of ['owner-token', 'member-token']) {
      const allowed = await getStats(token);
      assert.equal(allowed.statusCode, 200, allowed.body);
      assert.equal(allowed.json().days, 3);
    }
    await pool.query(
      'UPDATE memberships SET active = false, left_at = now() WHERE trip_id = $1 AND user_id = $2',
      [tripId, member.id],
    );
    assert.equal((await getStats('member-token')).statusCode, 404);
    for (const token of ['pending-token', 'outsider-token', 'removed-token']) {
      const denied = await getStats(token);
      assert.equal(denied.statusCode, 404, `${token}: ${denied.body}`);
      assert.equal(denied.json().error.code, 'NOT_FOUND');
    }
    assert.equal((await getStats(undefined)).statusCode, 401);
    assert.equal((await getStats('cancelled-token')).statusCode, 403);
  });

  it('空旅行六项仍稳定，删除旅行不可见，非法范围统一 400', async () => {
    const emptyTrip = await trips.createTrip(owner.id, {
      name: '空旅行',
      destinationName: '乌镇',
      startDate: '2027-05-01',
      endDate: '2027-05-02',
    });
    const empty = await getStats('owner-token', '', emptyTrip.id);
    assert.deepEqual(empty.json(), {
      days: 2,
      cities: 0,
      places: 0,
      checkins: 0,
      photos: 0,
      foodCheckins: 0,
    });
    for (const query of ['from=2027-02-29', 'to=2027-03-32', 'from=2027-03-03&to=2027-03-02']) {
      const invalid = await getStats('owner-token', query);
      assert.equal(invalid.statusCode, 400, `${query}: ${invalid.body}`);
      assert.equal(invalid.json().error.code, 'INVALID_REQUEST');
    }
    await pool.query('UPDATE trips SET deleted_at = now(), deleted_by = $1 WHERE id = $2', [
      owner.id,
      tripId,
    ]);
    assert.equal((await getStats('owner-token')).statusCode, 404);
  });
});
