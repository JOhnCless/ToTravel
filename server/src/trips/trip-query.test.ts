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

describe('PostgreSQL 旅行列表与详情', { skip: !testDatabaseUrl }, () => {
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
  let other: AuthUser;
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
            sessionId: 'a8a75e97-4db7-4a52-bb06-cf7a6c5b3d4f',
            familyId: '47d45453-f746-45a7-a347-310f7adbc821',
            user,
          };
        },
      },
      tripService: service,
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'query-owner-openid' });
    other = await users.findOrCreateWechatUser({ openid: 'query-other-openid' });
    authenticatedUsers.clear();
    authenticatedUsers.set('owner-token', owner);
    authenticatedUsers.set('other-token', other);
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  function createTrip(name: string, startDate: string, endDate: string): Promise<Trip> {
    return service.createTrip(owner.id, { name, destinationName: '杭州', startDate, endDate });
  }

  function list(token: string, query = '') {
    return app.inject({
      method: 'GET',
      url: `/trips${query}`,
      headers: { authorization: `Bearer ${token}` },
    });
  }

  it('按 active／completed／archived 分区并只向有效成员返回详情', async () => {
    const ongoing = await createTrip('进行中', '2026-12-19', '2026-12-21');
    const upcoming = await createTrip('未开始', '2027-01-01', '2027-01-02');
    const completed = await createTrip('已结束', '2026-12-01', '2026-12-02');
    const archived = await createTrip('已归档', '2026-12-20', '2026-12-20');
    await pool.query('UPDATE trips SET archived_at = now(), archived_by = $2 WHERE id = $1', [
      archived.id,
      owner.id,
    ]);

    const activeResponse = await list('owner-token', '?section=active');
    const completedResponse = await list('owner-token', '?section=completed');
    const archivedResponse = await list('owner-token', '?section=archived');
    const active = activeResponse.json<TripListPage>();
    assert.equal(activeResponse.statusCode, 200);
    assert.deepEqual(
      active.data.map((trip) => trip.id),
      [ongoing.id, upcoming.id],
    );
    assert.equal(completedResponse.statusCode, 200, completedResponse.body);
    assert.equal(archivedResponse.statusCode, 200, archivedResponse.body);
    assert.deepEqual(
      completedResponse.json<TripListPage>().data.map((trip) => trip.id),
      [completed.id],
    );
    assert.deepEqual(
      archivedResponse.json<TripListPage>().data.map((trip) => trip.id),
      [archived.id],
    );

    const detail = await app.inject({
      method: 'GET',
      url: `/trips/${upcoming.id}`,
      headers: { authorization: 'Bearer owner-token' },
    });
    assert.equal(detail.statusCode, 200);
    assert.equal(detail.json<Trip>().status, 'upcoming');

    const invisible = await app.inject({
      method: 'GET',
      url: `/trips/${upcoming.id}`,
      headers: { authorization: 'Bearer other-token' },
    });
    assert.equal(invisible.statusCode, 404);
    assert.equal(invisible.json().error.code, 'NOT_FOUND');
    assert.deepEqual((await list('other-token')).json<TripListPage>().data, []);
  });

  it('成员被移除后立即失去列表和详情访问权', async () => {
    const trip = await createTrip('成员可见性', '2026-12-20', '2026-12-20');
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      trip.id,
      other.id,
    ]);
    const visible = await app.inject({
      method: 'GET',
      url: `/trips/${trip.id}`,
      headers: { authorization: 'Bearer other-token' },
    });
    assert.equal(visible.statusCode, 200);

    await pool.query(
      'UPDATE memberships SET active = false, left_at = now() WHERE trip_id = $1 AND user_id = $2',
      [trip.id, other.id],
    );
    const removed = await app.inject({
      method: 'GET',
      url: `/trips/${trip.id}`,
      headers: { authorization: 'Bearer other-token' },
    });
    assert.equal(removed.statusCode, 404);
    assert.deepEqual((await list('other-token')).json<TripListPage>().data, []);
  });

  it('第二页游标稳定且无重复，跨分区游标被拒绝', async () => {
    const first = await createTrip('第一段', '2027-01-01', '2027-01-01');
    const second = await createTrip('第二段', '2027-01-02', '2027-01-02');
    const third = await createTrip('第三段', '2027-01-03', '2027-01-03');

    const pageOneResponse = await list('owner-token', '?section=active&limit=2');
    const pageOne = pageOneResponse.json<TripListPage>();
    assert.equal(pageOneResponse.statusCode, 200);
    assert.deepEqual(
      pageOne.data.map((trip) => trip.id),
      [first.id, second.id],
    );
    assert.equal(pageOne.page.hasMore, true);
    assert.ok(pageOne.page.nextCursor);

    const pageTwoResponse = await list(
      'owner-token',
      `?section=active&limit=2&cursor=${encodeURIComponent(pageOne.page.nextCursor!)}`,
    );
    const pageTwo = pageTwoResponse.json<TripListPage>();
    assert.equal(pageTwoResponse.statusCode, 200);
    assert.deepEqual(
      pageTwo.data.map((trip) => trip.id),
      [third.id],
    );
    assert.equal(pageTwo.page.hasMore, false);
    assert.equal(pageTwo.page.nextCursor, null);

    const wrongSection = await list(
      'owner-token',
      `?section=completed&cursor=${encodeURIComponent(pageOne.page.nextCursor!)}`,
    );
    assert.equal(wrongSection.statusCode, 400);
    assert.equal(wrongSection.json().error.code, 'INVALID_REQUEST');
  });
});
