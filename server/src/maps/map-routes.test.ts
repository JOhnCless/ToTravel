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
import { wgs84ToGcj02 } from '../places/coordinates.js';
import { PostgresTripRepository } from '../trips/postgres-trip-repository.js';
import { TripService } from '../trips/trip-service.js';
import { MapService } from './map-service.js';
import { PostgresMapRepository } from './postgres-map-repository.js';
import type { TripMap } from './types.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('旅行地图真实标记', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 6 });
  const users = new PostgresUserRepository(pool);
  const trips = new TripService(new PostgresTripRepository(pool));
  const maps = new MapService(new PostgresMapRepository(pool));
  const authenticatedUsers = new Map<string, AuthUser>();
  let app: FastifyInstance;
  let owner: AuthUser;
  let outsider: AuthUser;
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
            sessionId: 'daf3c522-9db3-426e-9b39-3bd7f122dc9c',
            familyId: 'a3a2dd7c-f3f3-4d9e-b9e7-1b016f5f95d5',
            user,
          };
        },
      },
      mapService: maps,
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'map-owner' });
    outsider = await users.findOrCreateWechatUser({ openid: 'map-outsider' });
    authenticatedUsers.clear();
    authenticatedUsers.set('owner-token', owner);
    authenticatedUsers.set('outsider-token', outsider);
    const trip = await trips.createTrip(owner.id, {
      name: '地图旅行',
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
       VALUES ($1, 'manual', '西湖手动点', 'WGS84', ST_GeogFromText('POINT(120.155 30.274)'), $2)
       RETURNING id`,
        [tripId, owner.id],
      )
    ).rows[0].id;
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  function get(token: string, id = tripId) {
    return app.inject({
      method: 'GET',
      url: `/trips/${id}/map`,
      headers: { authorization: `Bearer ${token}` },
    });
  }

  it('仅返回活动与已发布打卡，转换为 GCJ-02 且字段白名单化', async () => {
    await pool.query(
      `INSERT INTO activities (trip_id, trip_day_id, title, place_id, start_time, sort_order, created_by)
       VALUES ($1, $2, '真实活动', $3, '09:00', 0, $4)`,
      [tripId, dayId, placeId, owner.id],
    );
    const inserted = await pool.query<{ id: string; title: string }>(
      `INSERT INTO checkins (
         trip_id, trip_day_id, type, status, title, place_id, occurred_on, occurred_time_local,
         occurred_timezone, occurred_at, created_by
       ) VALUES
       ($1, $2, 'food', 'published', '已发布打卡', $3, '2027-02-01', '12:00', 'Asia/Shanghai', '2027-02-01 04:00+00', $4),
       ($1, $2, 'food', 'draft', '草稿不可见', $3, '2027-02-01', '13:00', 'Asia/Shanghai', '2027-02-01 05:00+00', $4),
       ($1, $2, 'food', 'published', '已删除不可见', $3, '2027-02-01', '14:00', 'Asia/Shanghai', '2027-02-01 06:00+00', $4)
       RETURNING id, title`,
      [tripId, dayId, placeId, owner.id],
    );
    const deleted = inserted.rows.find((row) => row.title === '已删除不可见');
    assert.ok(deleted);
    await pool.query('UPDATE checkins SET deleted_at = now() WHERE id = $1', [deleted.id]);
    const response = await get('owner-token');
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json<TripMap>();
    const markers = body.data;
    assert.equal(markers.length, 2);
    assert.deepEqual(new Set(markers.map((item) => item.source)), new Set(['activity', 'checkin']));
    const marker = markers.find((item) => item.source === 'checkin')!;
    const expected = wgs84ToGcj02({ latitude: 30.274, longitude: 120.155 });
    assert.ok(Math.abs(marker.latitude - expected.latitude) < 1e-8);
    assert.ok(Math.abs(marker.longitude - expected.longitude) < 1e-8);
    assert.equal(marker.coordinateSystem, 'GCJ-02');
    assert.equal(marker.placeSource, 'manual');
    assert.equal(marker.placeName, '西湖手动点');
    assert.equal(marker.id, `checkin:${marker.objectId}`);
    assert.equal(body.polyline.coordinateSystem, 'GCJ-02');
    assert.equal(body.polyline.isActualTrack, false);
    assert.deepEqual(
      body.polyline.points.map((point) => point.objectId),
      [marker.objectId],
    );
    assert.equal(body.polyline.points[0].latitude, marker.latitude);
    assert.equal(body.polyline.points[0].longitude, marker.longitude);
    assert.ok(!response.body.includes('occurred_at'));
    assert.ok(!response.body.includes('object_key'));
  });

  it('连线按绝对时间与 ID 稳定排序，保留同坐标并排除活动、草稿、删除和无坐标内容', async () => {
    const secondPlaceId = (
      await pool.query<{ id: string }>(
        `INSERT INTO places (trip_id, source, name, coordinate_system, location, created_by)
         VALUES ($1, 'tencent', '外滩搜索点', 'WGS84', ST_GeogFromText('POINT(121.4737 31.2304)'), $2)
         RETURNING id`,
        [tripId, owner.id],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO activities (trip_id, trip_day_id, title, place_id, start_time, sort_order, created_by)
       VALUES ($1, $2, '活动永不参与连线', $3, '08:00', 0, $4),
              ($1, $2, '无坐标活动不连线', NULL, '07:00', 0, $4)`,
      [tripId, dayId, placeId, owner.id],
    );

    const sameTimeA = '10000000-0000-4000-8000-000000000001';
    const sameTimeB = '10000000-0000-4000-8000-000000000002';
    const laterLocalEarlierInstant = '20000000-0000-4000-8000-000000000001';
    const earlierLocalLaterInstant = '30000000-0000-4000-8000-000000000001';
    await pool.query(
      `INSERT INTO checkins (
         id, trip_id, trip_day_id, type, status, title, place_id, occurred_on,
         occurred_time_local, occurred_timezone, occurred_at, created_by, created_at
       ) VALUES
       ($5, $1, $2, 'food', 'published', '同时间后 ID', $3, '2027-02-01', '12:00', 'Asia/Shanghai', '2027-02-01 04:00+00', $4, '2027-02-03 00:00+00'),
       ($6, $1, $2, 'food', 'published', '同时间前 ID', $3, '2027-02-01', '12:00', 'Asia/Shanghai', '2027-02-01 04:00+00', $4, '2027-02-04 00:00+00'),
       ($7, $1, $2, 'attraction', 'published', '跨时区补录先发生', $8, '2027-02-02', '00:30', 'Asia/Shanghai', '2027-02-01 16:30+00', $4, '2027-02-05 00:00+00'),
       ($9, $1, $2, 'food', 'published', '本地日期更早但更晚发生', $3, '2027-02-01', '23:00', 'America/New_York', '2027-02-02 04:00+00', $4, '2027-02-01 00:00+00'),
       ('40000000-0000-4000-8000-000000000001', $1, $2, 'food', 'draft', '草稿不连线', $3, '2027-02-01', '10:00', 'Asia/Shanghai', '2027-02-01 02:00+00', $4, '2027-02-01 00:00+00'),
       ('50000000-0000-4000-8000-000000000001', $1, $2, 'food', 'published', '删除不连线', $3, '2027-02-01', '10:00', 'Asia/Shanghai', '2027-02-01 02:00+00', $4, '2027-02-01 00:00+00')`,
      [
        tripId,
        dayId,
        placeId,
        owner.id,
        sameTimeB,
        sameTimeA,
        laterLocalEarlierInstant,
        secondPlaceId,
        earlierLocalLaterInstant,
      ],
    );
    await pool.query(
      `UPDATE checkins SET deleted_at = now()
       WHERE id = '50000000-0000-4000-8000-000000000001'`,
    );

    const response = await get('owner-token');
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json<TripMap>();
    assert.equal(body.data.length, 5);
    assert.equal(
      body.data.some((marker) => marker.title === '活动永不参与连线'),
      true,
    );
    assert.equal(
      body.data.some((marker) => marker.title === '无坐标活动不连线'),
      false,
    );
    assert.equal(body.polyline.isActualTrack, false);
    assert.deepEqual(
      body.polyline.points.map((point) => point.objectId),
      [sameTimeA, sameTimeB, laterLocalEarlierInstant, earlierLocalLaterInstant],
    );
    assert.deepEqual(
      body.polyline.points.map((point) => point.occurredAt),
      [
        '2027-02-01T04:00:00.000Z',
        '2027-02-01T04:00:00.000Z',
        '2027-02-01T16:30:00.000Z',
        '2027-02-02T04:00:00.000Z',
      ],
    );
    assert.equal(body.polyline.points[0].latitude, body.polyline.points[1].latitude);
    assert.equal(body.polyline.points[0].longitude, body.polyline.points[1].longitude);
    for (const point of body.polyline.points) {
      const marker = body.data.find((item) => item.objectId === point.objectId);
      assert.ok(marker);
      assert.equal(point.id, marker.id);
      assert.equal(point.latitude, marker.latitude);
      assert.equal(point.longitude, marker.longitude);
    }
    const secondExpected = wgs84ToGcj02({ latitude: 31.2304, longitude: 121.4737 });
    assert.ok(Math.abs(body.polyline.points[2].latitude - secondExpected.latitude) < 1e-8);
    assert.ok(Math.abs(body.polyline.points[2].longitude - secondExpected.longitude) < 1e-8);
    assert.deepEqual((await get('owner-token')).json<TripMap>().polyline, body.polyline);
  });

  it('未关联地点的活动被排除，空地图仍返回成功', async () => {
    await pool.query(
      `INSERT INTO activities (trip_id, trip_day_id, title, place_id, sort_order, created_by)
       VALUES ($1, $2, '无坐标活动', NULL, 0, $3)`,
      [tripId, dayId, owner.id],
    );
    const response = await get('owner-token');
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      data: [],
      polyline: { coordinateSystem: 'GCJ-02', isActualTrack: false, points: [] },
    });
  });

  it('非成员和已删除旅行统一不可见，未登录返回 401', async () => {
    assert.equal((await get('outsider-token')).statusCode, 404);
    assert.equal(
      (await app.inject({ method: 'GET', url: `/trips/${tripId}/map` })).statusCode,
      401,
    );
    await pool.query('UPDATE trips SET deleted_at = now() WHERE id = $1', [tripId]);
    assert.equal((await get('owner-token')).statusCode, 404);
  });
});
