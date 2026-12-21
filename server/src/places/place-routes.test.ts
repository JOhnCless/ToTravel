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
import type { Trip } from '../trips/types.js';
import { PlaceService } from './place-service.js';
import { PostgresPlaceRepository } from './postgres-place-repository.js';
import type { Place, PlaceSearchInput, PlaceSearchResult } from './types.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('地点搜索、确认落库与权限', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 5 });
  const users = new PostgresUserRepository(pool);
  const tripService = new TripService(new PostgresTripRepository(pool));
  const searches: PlaceSearchInput[] = [];
  const provider = {
    async search(input: PlaceSearchInput): Promise<PlaceSearchResult> {
      searches.push(input);
      return {
        data: [
          {
            source: 'tencent',
            sourcePlaceId: `external-${input.pageIndex}`,
            name: `候选 ${input.pageIndex}`,
            address: null,
            city: '杭州市',
            province: '浙江省',
            coordinateSystem: 'GCJ-02',
            latitude: 30.25,
            longitude: 120.15,
          },
        ],
        hasMore: input.pageIndex === 1,
        nextPageIndex: input.pageIndex === 1 ? 2 : null,
      };
    },
  };
  const placeService = new PlaceService(new PostgresPlaceRepository(pool), provider);
  const authenticatedUsers = new Map<string, AuthUser>();
  let app: FastifyInstance;
  let owner: AuthUser;
  let member: AuthUser;
  let outsider: AuthUser;
  let trip: Trip;

  before(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }), {
      authenticator: {
        async authenticate(token) {
          const user = authenticatedUsers.get(token);
          if (!user) throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
          return {
            sessionId: '83f82457-7b87-4f6a-9151-b41a1c17c9bc',
            familyId: 'e515bc09-3e9c-447c-a3a4-837fa1e19f39',
            user,
          };
        },
      },
      tripService,
      placeService,
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'place-owner' });
    member = await users.findOrCreateWechatUser({ openid: 'place-member' });
    outsider = await users.findOrCreateWechatUser({ openid: 'place-outsider' });
    authenticatedUsers.clear();
    authenticatedUsers.set('owner-token', owner);
    authenticatedUsers.set('member-token', member);
    authenticatedUsers.set('outsider-token', outsider);
    trip = await tripService.createTrip(owner.id, {
      name: '地点旅行',
      destinationName: '杭州',
      startDate: '2027-03-01',
      endDate: '2027-03-02',
    });
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      trip.id,
      member.id,
    ]);
    searches.length = 0;
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  function request(token: string | null, method: 'GET' | 'POST', url: string, payload?: unknown) {
    return app.inject({
      method,
      url,
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
      payload: payload as Record<string, unknown> | undefined,
    });
  }

  function search(token: string | null = 'member-token', query = '') {
    return request(
      token,
      'GET',
      `/places/search?tripId=${trip.id}&q=${encodeURIComponent('西湖')}&city=${encodeURIComponent('杭州')}${query}`,
    );
  }

  function manualPlace(overrides: Record<string, unknown> = {}) {
    return {
      tripId: trip.id,
      source: 'manual',
      name: '  埃菲尔铁塔  ',
      address: '  Paris  ',
      city: '巴黎',
      coordinateSystem: 'WGS84',
      latitude: 48.85837,
      longitude: 2.294481,
      ...overrides,
    };
  }

  it('成员搜索只获得规范化候选，游标绑定查询并正确翻页', async () => {
    const first = await search();
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().data[0].sourcePlaceId, 'external-1');
    assert.equal('rawPayload' in first.json().data[0], false);
    assert.equal(first.body.includes('TENCENT_LOCATION_KEY'), false);
    assert.equal(first.json().page.hasMore, true);
    const cursor = first.json().page.nextCursor as string;
    const second = await search('member-token', `&cursor=${encodeURIComponent(cursor)}&limit=10`);
    assert.equal(second.statusCode, 200, second.body);
    assert.equal(second.json().data[0].sourcePlaceId, 'external-2');
    assert.equal(second.json().page.nextCursor, null);
    assert.deepEqual(
      searches.map((input) => input.pageIndex),
      [1, 2],
    );
    const tampered = await search(
      'member-token',
      `&q=${encodeURIComponent('其他')}&cursor=${encodeURIComponent(cursor)}`,
    );
    assert.equal(tampered.statusCode, 400);
  });

  it('非成员、已移除成员和未登录不能搜索或创建，且不触发外部服务', async () => {
    assert.equal((await search('outsider-token')).statusCode, 404);
    assert.equal((await search(null)).statusCode, 401);
    assert.equal(
      (await request('outsider-token', 'POST', '/places', manualPlace())).statusCode,
      404,
    );
    await pool.query(
      `UPDATE memberships SET active = false, left_at = now() WHERE trip_id = $1 AND user_id = $2`,
      [trip.id, member.id],
    );
    assert.equal((await search('member-token')).statusCode, 404);
    assert.equal((await request('member-token', 'POST', '/places', manualPlace())).statusCode, 404);
    assert.equal(searches.length, 0);
    assert.equal((await pool.query(`SELECT count(*)::int AS count FROM places`)).rows[0].count, 0);
  });

  it('无定位权限也可创建境外手动地点，响应白名单且数据库保留 WGS84', async () => {
    const created = await request('member-token', 'POST', '/places', manualPlace());
    assert.equal(created.statusCode, 201, created.body);
    const place = created.json<Place>();
    assert.deepEqual(
      Object.keys(place).sort(),
      [
        'address',
        'city',
        'coordinateSystem',
        'createdAt',
        'id',
        'latitude',
        'longitude',
        'name',
        'province',
        'source',
        'sourcePlaceId',
        'tripId',
      ].sort(),
    );
    assert.equal(place.name, '埃菲尔铁塔');
    assert.equal(place.address, 'Paris');
    assert.equal(place.coordinateSystem, 'WGS84');
    assert.equal(place.latitude, 48.85837);
    assert.equal(place.longitude, 2.294481);
    const stored = await pool.query<{ coordinate_system: string; count: number }>(
      `SELECT coordinate_system, count(*) OVER()::int AS count FROM places WHERE id = $1`,
      [place.id],
    );
    assert.equal(stored.rows[0].coordinate_system, 'WGS84');
    assert.equal(stored.rows[0].count, 1);
  });

  it('GCJ-02 确认后转换为 WGS84，并保留原始来源坐标摘要', async () => {
    const created = await request(
      'member-token',
      'POST',
      '/places',
      manualPlace({
        source: 'tencent',
        sourcePlaceId: 'tencent-known',
        name: '已知点',
        coordinateSystem: 'GCJ-02',
        latitude: 39.91022649807321,
        longitude: 116.4037135824225,
      }),
    );
    assert.equal(created.statusCode, 201, created.body);
    const place = created.json<Place>();
    assert.ok(Math.abs(place.latitude - 39.908823) < 0.00002);
    assert.ok(Math.abs(place.longitude - 116.39747) < 0.00002);
    const raw = await pool.query<{
      raw_payload: {
        sourceCoordinateSystem: string;
        sourceLatitude: number;
        sourceLongitude: number;
      };
    }>(`SELECT raw_payload FROM places WHERE id = $1`, [place.id]);
    assert.deepEqual(raw.rows[0].raw_payload, {
      sourceCoordinateSystem: 'GCJ-02',
      sourceLatitude: 39.91022649807321,
      sourceLongitude: 116.4037135824225,
    });
  });

  it('同一旅行重复外部 ID 幂等返回，不重复建行；手动地点仍可分别创建', async () => {
    const input = manualPlace({
      source: 'tencent',
      sourcePlaceId: 'duplicate-id',
      coordinateSystem: 'GCJ-02',
      latitude: 30.25,
      longitude: 120.15,
    });
    const first = await request('owner-token', 'POST', '/places', input);
    const second = await request('member-token', 'POST', '/places', {
      ...input,
      name: '不应重复创建',
    });
    assert.equal(first.statusCode, 201, first.body);
    assert.equal(second.statusCode, 201, second.body);
    assert.equal(second.json<Place>().id, first.json<Place>().id);
    assert.equal(second.json<Place>().name, first.json<Place>().name);
    await request('member-token', 'POST', '/places', manualPlace({ name: '手动甲' }));
    await request('member-token', 'POST', '/places', manualPlace({ name: '手动乙' }));
    assert.equal((await pool.query(`SELECT count(*)::int AS count FROM places`)).rows[0].count, 3);
  });

  it('坐标边界、空名称和来源字段错误均返回 400 且不落库', async () => {
    for (const input of [
      manualPlace({ name: '   ' }),
      manualPlace({ latitude: 90.1 }),
      manualPlace({ longitude: -180.1 }),
      manualPlace({ sourcePlaceId: 'manual-cannot-have-id' }),
      manualPlace({ source: 'tencent', sourcePlaceId: undefined }),
    ]) {
      const response = await request('member-token', 'POST', '/places', input);
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.json().error.code, 'INVALID_REQUEST');
    }
    assert.equal((await pool.query(`SELECT count(*)::int AS count FROM places`)).rows[0].count, 0);
  });
});
