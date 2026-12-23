import 'dotenv/config';

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { FastifyInstance } from 'fastify';
import pg, { type Pool } from 'pg';

import { buildApp } from '../app.js';
import type { AuthUser } from '../auth/types.js';
import { loadConfig } from '../config.js';
import { wgs84ToGcj02 } from '../places/coordinates.js';
import { MapService } from './map-service.js';
import { PostgresMapRepository } from './postgres-map-repository.js';
import type { TripMap } from './types.js';

const { Pool: PgPool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const ownerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const tripId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const dayId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const markerCount = 200;
const checkinCount = 100;
const warmupRuns = 2;
const measuredRuns = 7;
const frontendWarmupRuns = 3;
const frontendMeasuredRuns = 20;

const owner: AuthUser = {
  id: ownerId,
  nickname: '地图基准所有者',
  avatarUrl: null,
  status: 'active',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

interface PlaceFixture {
  id: string;
  source: 'manual' | 'tencent';
  longitude: number;
  latitude: number;
}

interface ActivityFixture {
  id: string;
  placeId: string;
  startTime: string;
  sortOrder: number;
}

interface CheckinFixture {
  id: string;
  placeId: string;
  occurredAt: string;
  timeLocal: string;
}

function numberedUuid(prefix: string, value: number): string {
  return `${prefix}-0000-4000-8000-${String(value).padStart(12, '0')}`;
}

function localTime(value: number): string {
  const totalMinutes = 8 * 60 + value;
  return `${String(Math.floor(totalMinutes / 60)).padStart(2, '0')}:${String(totalMinutes % 60).padStart(2, '0')}:00`;
}

const places: PlaceFixture[] = Array.from({ length: checkinCount }, (_, index) => ({
  id: numberedUuid('30000000', index + 1),
  source: index % 2 === 0 ? 'manual' : 'tencent',
  longitude: Number((120 + (index % 10) * 0.001).toFixed(6)),
  latitude: Number((30 + (index % 10) * 0.001).toFixed(6)),
}));
const activities: ActivityFixture[] = Array.from({ length: checkinCount }, (_, index) => ({
  id: numberedUuid('10000000', index + 1),
  placeId: places[index].id,
  startTime: localTime(index),
  sortOrder: (index * 37) % checkinCount,
}));
const checkins: CheckinFixture[] = Array.from({ length: checkinCount }, (_, index) => ({
  id: numberedUuid('20000000', index + 1),
  placeId: places[index].id,
  occurredAt: new Date(Date.UTC(2027, 1, 1, 4) + (index % 10) * 60_000).toISOString(),
  timeLocal: localTime(index),
}));
// 37 与 100 互质：固定倒换插入顺序，避免依赖插入顺序或 created_at 得到正确连线。
const checkinInsertionOrder = Array.from(
  { length: checkinCount },
  (_, index) => checkins[(index * 37) % checkinCount],
);
const expectedPolylineIds = [...checkins]
  .sort(
    (left, right) =>
      Date.parse(left.occurredAt) - Date.parse(right.occurredAt) || left.id.localeCompare(right.id),
  )
  .map((checkin) => checkin.id);
const expectedMarkerIds = [
  ...[...activities]
    .sort(
      (left, right) =>
        left.sortOrder - right.sortOrder ||
        left.startTime.localeCompare(right.startTime) ||
        left.id.localeCompare(right.id),
    )
    .map((activity) => activity.id),
  ...expectedPolylineIds,
];

function roundMilliseconds(value: number): number {
  return Number(value.toFixed(3));
}

function summarize(samples: number[]) {
  const sorted = [...samples].sort((left, right) => left - right);
  return {
    minMs: roundMilliseconds(sorted[0]),
    medianMs: roundMilliseconds(sorted[Math.floor(sorted.length / 2)]),
    meanMs: roundMilliseconds(samples.reduce((sum, value) => sum + value, 0) / samples.length),
    maxMs: roundMilliseconds(sorted[sorted.length - 1]),
  };
}

async function seedFixedDataset(pool: Pool): Promise<void> {
  await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
  await pool.query(
    `INSERT INTO users (id, nickname, created_at, updated_at)
     VALUES ($1, $2, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
    [ownerId, owner.nickname],
  );
  await pool.query(
    `INSERT INTO trips (
       id, name, destination_name, start_date, end_date, created_by, created_at, updated_at
     ) VALUES ($1, 'W6-T13 固定地图基准', '杭州', '2027-02-01', '2027-02-01', $2,
               '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
    [tripId, ownerId],
  );
  await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'owner')`, [
    tripId,
    ownerId,
  ]);
  await pool.query('INSERT INTO trip_days (id, trip_id, trip_date) VALUES ($1, $2, $3)', [
    dayId,
    tripId,
    '2027-02-01',
  ]);

  const placeParameters: unknown[] = [];
  const placeValues = places.map((place) => {
    const offset = placeParameters.length;
    placeParameters.push(
      place.id,
      tripId,
      place.source,
      `固定地点 ${place.id}`,
      place.longitude,
      place.latitude,
      ownerId,
    );
    return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, 'WGS84',
             ST_SetSRID(ST_MakePoint($${offset + 5}, $${offset + 6}), 4326)::geography,
             $${offset + 7})`;
  });
  await pool.query(
    `INSERT INTO places (id, trip_id, source, name, coordinate_system, location, created_by)
     VALUES ${placeValues.join(',')}`,
    placeParameters,
  );

  const activityParameters: unknown[] = [];
  const activityValues = activities.map((activity) => {
    const offset = activityParameters.length;
    activityParameters.push(
      activity.id,
      tripId,
      dayId,
      `固定活动 ${activity.id}`,
      activity.placeId,
      activity.startTime,
      activity.sortOrder,
      ownerId,
    );
    return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4},
             $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8})`;
  });
  await pool.query(
    `INSERT INTO activities (id, trip_id, trip_day_id, title, place_id, start_time, sort_order, created_by)
     VALUES ${activityValues.join(',')}`,
    activityParameters,
  );

  const checkinParameters: unknown[] = [];
  const checkinValues = checkinInsertionOrder.map((checkin) => {
    const offset = checkinParameters.length;
    checkinParameters.push(
      checkin.id,
      tripId,
      dayId,
      checkin.id.endsWith('1') ? 'attraction' : 'food',
      `固定打卡 ${checkin.id}`,
      checkin.placeId,
      checkin.timeLocal,
      checkin.occurredAt,
      ownerId,
    );
    return `($${offset + 1}, $${offset + 2}, $${offset + 3},
             $${offset + 4}, 'published', $${offset + 5}, $${offset + 6}, '2027-02-01',
             $${offset + 7}, 'Asia/Shanghai', $${offset + 8}, $${offset + 9})`;
  });
  await pool.query(
    `INSERT INTO checkins (
       id, trip_id, trip_day_id, type, status, title, place_id, occurred_on,
       occurred_time_local, occurred_timezone, occurred_at, created_by
     ) VALUES ${checkinValues.join(',')}`,
    checkinParameters,
  );

  // 额外不可见内容不参与 200 个可见标记，也不进入连线。
  await pool.query(
    `INSERT INTO activities (id, trip_id, trip_day_id, title, place_id, sort_order, created_by)
     VALUES ('90000000-0000-4000-8000-000000000001', $1, $2, '无坐标活动', NULL, 0, $3)`,
    [tripId, dayId, ownerId],
  );
  await pool.query(
    `INSERT INTO checkins (
       id, trip_id, trip_day_id, type, status, title, place_id, occurred_on,
       occurred_time_local, occurred_timezone, occurred_at, created_by, deleted_at
     ) VALUES
       ('90000000-0000-4000-8000-000000000002', $1, $2, 'food', 'draft', '草稿打卡', $4,
        '2027-02-01', '07:00', 'Asia/Shanghai', '2027-02-01T03:00:00Z', $3, NULL),
       ('90000000-0000-4000-8000-000000000003', $1, $2, 'food', 'published', '删除打卡', $4,
        '2027-02-01', '07:00', 'Asia/Shanghai', '2027-02-01T03:00:00Z', $3,
        '2027-02-02T00:00:00Z')`,
    [tripId, dayId, ownerId, places[0].id],
  );
}

interface FrontendMapViewModule {
  toMapMarkerViews(markers: TripMap['data']): unknown[];
  toMapPolylineViews(polyline: TripMap['polyline']): { points: unknown[] }[];
}

describe('W6-T13 单旅行 200 混合标记本机基准', { skip: !testDatabaseUrl }, () => {
  const pool = new PgPool({ connectionString: testDatabaseUrl, max: 4 });
  const originalQuery = pool.query;
  let app: FastifyInstance;
  let sqlQueries = 0;
  let coordinateConversions = 0;

  before(async () => {
    await seedFixedDataset(pool);
    const maps = new MapService(new PostgresMapRepository(pool), (point) => {
      coordinateConversions += 1;
      // 使用真实转换函数；仅在外层计数，不替换算法或结果。
      return wgs84ToGcj02(point);
    });
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }), {
      authenticator: {
        async authenticate(token) {
          if (token !== 'benchmark-owner') throw new Error('无效基准凭据');
          return {
            sessionId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
            familyId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1',
            user: owner,
          };
        },
      },
      mapService: maps,
    });
    pool.query = function countedQuery(...args: unknown[]) {
      sqlQueries += 1;
      return Reflect.apply(originalQuery, pool, args);
    } as Pool['query'];
  });

  after(async () => {
    pool.query = originalQuery;
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  async function requestMap(): Promise<TripMap> {
    const response = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/map`,
      headers: { authorization: 'Bearer benchmark-owner' },
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<TripMap>();
  }

  it('两次 SQL 和每标记一次坐标转换，数量与排序正确并输出本机耗时', async () => {
    for (let run = 0; run < warmupRuns; run += 1) {
      await requestMap();
    }

    const backendSamples: number[] = [];
    const sqlSamples: number[] = [];
    const conversionSamples: number[] = [];
    let result: TripMap | undefined;
    for (let run = 0; run < measuredRuns; run += 1) {
      sqlQueries = 0;
      coordinateConversions = 0;
      const startedAt = performance.now();
      result = await requestMap();
      backendSamples.push(performance.now() - startedAt);
      sqlSamples.push(sqlQueries);
      conversionSamples.push(coordinateConversions);
    }

    assert.ok(result);
    assert.equal(result.data.length, markerCount);
    assert.equal(result.data.filter((marker) => marker.source === 'activity').length, 100);
    assert.equal(result.data.filter((marker) => marker.source === 'checkin').length, 100);
    assert.equal(result.polyline.points.length, checkinCount);
    assert.equal(result.polyline.coordinateSystem, 'GCJ-02');
    assert.equal(result.polyline.isActualTrack, false);
    assert.deepEqual(
      result.data.map((marker) => marker.objectId),
      expectedMarkerIds,
    );
    assert.deepEqual(
      result.polyline.points.map((point) => point.objectId),
      expectedPolylineIds,
    );
    assert.ok(
      sqlSamples.every((count) => count === 2),
      '200 标记只能有权限与聚合两次 SQL',
    );
    assert.ok(
      conversionSamples.every((count) => count === markerCount),
      '标记和连线必须复用同一次坐标转换',
    );
    for (const point of result.polyline.points) {
      const marker: TripMap['data'][number] | undefined = result.data.find(
        (item) => item.objectId === point.objectId,
      );
      assert.ok(marker);
      assert.equal(point.latitude, marker.latitude);
      assert.equal(point.longitude, marker.longitude);
    }

    const frontendPath = fileURLToPath(
      new URL('../../../miniprogram/services/map-view.ts', import.meta.url),
    );
    const frontend = (await import(pathToFileURL(frontendPath).href)) as FrontendMapViewModule;
    for (let run = 0; run < frontendWarmupRuns; run += 1) {
      frontend.toMapMarkerViews(result.data);
      frontend.toMapPolylineViews(result.polyline);
    }
    const frontendSamples: number[] = [];
    for (let run = 0; run < frontendMeasuredRuns; run += 1) {
      const startedAt = performance.now();
      const markerViews = frontend.toMapMarkerViews(result.data);
      const polylineViews = frontend.toMapPolylineViews(result.polyline);
      frontendSamples.push(performance.now() - startedAt);
      assert.equal(markerViews.length, markerCount);
      assert.equal(polylineViews.length, 1);
      assert.equal(polylineViews[0].points.length, checkinCount);
    }

    const postgres = await pool.query<{
      postgres: string;
      postgis: string;
    }>('SELECT version() AS postgres, PostGIS_Version() AS postgis');
    const datasetSha256 = createHash('sha256')
      .update(JSON.stringify({ places, activities, checkins, checkinInsertionOrder }))
      .digest('hex');
    const report = {
      benchmark: 'W6-T13 single-trip-200-mixed-map-markers',
      measuredAt: new Date().toISOString(),
      scope: '本机 Node.js + 真实 PostgreSQL/PostGIS；不是微信真机帧率、内存或渲染测试',
      environment: {
        node: process.version,
        platform: platform(),
        release: release(),
        arch: arch(),
        cpu: cpus()[0]?.model ?? 'unknown',
        postgres: postgres.rows[0].postgres,
        postgis: postgres.rows[0].postgis,
      },
      dataset: {
        trips: 1,
        visibleMarkers: result.data.length,
        activityMarkers: 100,
        checkinMarkers: 100,
        polylinePoints: result.polyline.points.length,
        excludedRows: { draftCheckins: 1, deletedCheckins: 1, activitiesWithoutPlace: 1 },
        deterministicInsertionMultiplier: 37,
        sha256: datasetSha256,
      },
      backend: {
        warmupRuns,
        measuredRuns,
        sqlQueriesPerRequest: sqlSamples,
        coordinateConversionsPerRequest: conversionSamples,
        durationSamplesMs: backendSamples.map(roundMilliseconds),
        ...summarize(backendSamples),
      },
      frontendViewConversion: {
        warmupRuns: frontendWarmupRuns,
        measuredRuns: frontendMeasuredRuns,
        markerViews: markerCount,
        polylines: 1,
        polylinePoints: checkinCount,
        durationSamplesMs: frontendSamples.map(roundMilliseconds),
        ...summarize(frontendSamples),
      },
      assertions: {
        sqlWithoutNPlusOne: true,
        exactlyOneCoordinateConversionPerMarker: true,
        markerOrderCorrect: true,
        polylineOrderCorrect: true,
        realDeviceFrameRateMeasured: false,
        realDeviceMemoryMeasured: false,
      },
    };
    console.log(`W6-T13 本机基准 ${JSON.stringify(report)}`);
    if (process.env.MAP_BENCHMARK_OUTPUT) {
      const outputPath = resolve(process.env.MAP_BENCHMARK_OUTPUT);
      await mkdir(dirname(outputPath), { recursive: true });
      await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      console.log(`W6-T13 本机基准已写入 ${outputPath}`);
    }
  });
});
