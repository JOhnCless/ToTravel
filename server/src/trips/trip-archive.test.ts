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

describe('PostgreSQL 旅行归档', { skip: !testDatabaseUrl }, () => {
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
            sessionId: '4b51009f-cb0d-4eb3-b6db-53bd2f765dd0',
            familyId: 'a58ec61f-3a68-4b0e-9f36-a960f63689f0',
            user,
          };
        },
      },
      tripService: service,
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'archive-owner-openid' });
    member = await users.findOrCreateWechatUser({ openid: 'archive-member-openid' });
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
      name: '归档旅行',
      destinationName: '杭州',
      startDate: '2026-12-19',
      endDate: '2026-12-21',
    });
  }

  function archive(token: string, tripId: string, archived: boolean, version: number) {
    return app.inject({
      method: 'POST',
      url: `/trips/${tripId}/archive`,
      headers: { authorization: `Bearer ${token}` },
      payload: { archived, version },
    });
  }

  async function listIds(section: string): Promise<string[]> {
    const response = await app.inject({
      method: 'GET',
      url: `/trips?section=${section}`,
      headers: { authorization: 'Bearer owner-token' },
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<TripListPage>().data.map((trip) => trip.id);
  }

  it('所有者归档和取消归档联动列表，重复操作不增加版本', async () => {
    const trip = await createTrip();
    const archived = await archive('owner-token', trip.id, true, 1);
    assert.equal(archived.statusCode, 200, archived.body);
    const archivedTrip = archived.json<Trip>();
    assert.equal(archivedTrip.version, 2);
    assert.ok(archivedTrip.archivedAt);
    assert.equal(archivedTrip.status, 'ongoing');
    assert.deepEqual(await listIds('active'), []);
    assert.deepEqual(await listIds('archived'), [trip.id]);

    const repeated = await archive('owner-token', trip.id, true, 2);
    assert.equal(repeated.statusCode, 200, repeated.body);
    assert.equal(repeated.json<Trip>().version, 2);
    assert.equal(repeated.json<Trip>().archivedAt, archivedTrip.archivedAt);

    const restored = await archive('owner-token', trip.id, false, 2);
    assert.equal(restored.statusCode, 200, restored.body);
    assert.equal(restored.json<Trip>().version, 3);
    assert.equal(restored.json<Trip>().archivedAt, null);
    assert.deepEqual(await listIds('active'), [trip.id]);
    assert.deepEqual(await listIds('archived'), []);
  });

  it('普通成员不能归档或取消归档', async () => {
    const trip = await createTrip();
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      trip.id,
      member.id,
    ]);
    const response = await archive('member-token', trip.id, true, 1);
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().error.code, 'FORBIDDEN');
    const current = await service.getTrip(owner.id, trip.id);
    assert.equal(current.version, 1);
    assert.equal(current.archivedAt, null);
  });

  it('旧版本归档返回 409 和当前最新旅行', async () => {
    const trip = await createTrip();
    const first = await archive('owner-token', trip.id, true, 1);
    assert.equal(first.statusCode, 200, first.body);

    const conflict = await archive('owner-token', trip.id, false, 1);
    assert.equal(conflict.statusCode, 409, conflict.body);
    const body = conflict.json<{ error: { code: string; current: Trip } }>();
    assert.equal(body.error.code, 'VERSION_CONFLICT');
    assert.equal(body.error.current.version, 2);
    assert.ok(body.error.current.archivedAt);
    const current = await service.getTrip(owner.id, trip.id);
    assert.equal(current.version, 2);
    assert.ok(current.archivedAt);
  });
});
