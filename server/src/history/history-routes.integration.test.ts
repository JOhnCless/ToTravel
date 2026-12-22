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
import { HistoryService } from './history-service.js';
import { PostgresHistoryRepository } from './postgres-history-repository.js';
import type { HistoryObjectType, HistoryPage } from './types.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const fixedTime = '2026-12-20T08:00:00.000Z';

interface SeedEvent {
  tripId?: string;
  actorId?: string;
  actorDisplay?: unknown;
  action?: string;
  objectType?: HistoryObjectType;
  objectId?: string;
  before?: unknown;
  after?: unknown;
  requestId?: string;
  createdAt?: string;
}

describe('旅行历史 PostgreSQL 与路由集成', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 4 });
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
  let dayId: string;

  before(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }), {
      authenticator: {
        async authenticate(token) {
          const user = authenticatedUsers.get(token);
          if (!user) throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
          return {
            sessionId: 'f9ea3750-5c8f-4e21-a68c-bf84a09b9c5f',
            familyId: 'f209d711-1298-4a4b-a1ba-e9a64f4125e7',
            user,
          };
        },
      },
      historyService: new HistoryService(new PostgresHistoryRepository(pool)),
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'history-owner', nickname: '所有者' });
    member = await users.findOrCreateWechatUser({ openid: 'history-member', nickname: '成员' });
    pending = await users.findOrCreateWechatUser({ openid: 'history-pending' });
    outsider = await users.findOrCreateWechatUser({ openid: 'history-outsider' });
    removed = await users.findOrCreateWechatUser({ openid: 'history-removed' });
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
    const trip = await trips.createTrip(
      owner.id,
      {
        name: '历史旅行',
        destinationName: '杭州',
        startDate: '2026-12-20',
        endDate: '2026-12-21',
      },
      'setup-request',
    );
    tripId = trip.id;
    dayId = (
      await pool.query<{ id: string }>(
        'SELECT id FROM trip_days WHERE trip_id = $1 ORDER BY trip_date LIMIT 1',
        [tripId],
      )
    ).rows[0].id;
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
      [tripId, 'a'.repeat(64), owner.id, pending.id],
    );
    await pool.query('DELETE FROM audit_events WHERE trip_id = $1', [tripId]);
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  async function seedEvent(input: SeedEvent = {}): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO audit_events (
         trip_id, actor_user_id, actor_display, action, object_type, object_id,
         before, after, request_id, created_at
       ) VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10::timestamptz)
       RETURNING id::text AS id`,
      [
        input.tripId ?? tripId,
        input.actorId ?? owner.id,
        input.actorDisplay === undefined
          ? JSON.stringify({ nickname: '所有者', avatarUrl: null })
          : JSON.stringify(input.actorDisplay),
        input.action ?? 'update',
        input.objectType ?? 'activity',
        input.objectId ?? randomUUID(),
        input.before === undefined ? null : JSON.stringify(input.before),
        input.after === undefined ? null : JSON.stringify(input.after),
        input.requestId ?? 'history-request',
        input.createdAt ?? fixedTime,
      ],
    );
    return result.rows[0].id;
  }

  function getHistory(token: string | undefined, query = '', requestedTripId = tripId) {
    return app.inject({
      method: 'GET',
      url: `/trips/${requestedTripId}/history${query ? `?${query}` : ''}`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  async function readAll(
    limit: number,
    expectedTotal: number,
  ): Promise<{ ids: string[]; createdAts: string[]; pages: number }> {
    const ids: string[] = [];
    const createdAts: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query = new URLSearchParams({ limit: String(limit) });
      if (cursor) query.set('cursor', cursor);
      const response = await getHistory('owner-token', query.toString());
      assert.equal(response.statusCode, 200, response.body);
      const body = response.json<HistoryPage>();
      ids.push(...body.data.map((event) => event.id));
      createdAts.push(...body.data.map((event) => event.createdAt));
      cursor = body.page.nextCursor;
      pages += 1;
      const expectedHasMore = ids.length < expectedTotal;
      assert.equal(body.page.hasMore, expectedHasMore);
      assert.equal(cursor !== null, expectedHasMore);
      assert.equal(body.data.length, expectedHasMore ? limit : expectedTotal % limit || limit);
    } while (cursor);
    assert.equal(ids.length, expectedTotal);
    assert.equal(new Set(ids).size, expectedTotal);
    return { ids, createdAts, pages };
  }

  it('相同 created_at 下按 bigint id 倒序稳定分页，默认 20 且 limit 1/20/50 不重不漏', async () => {
    const eventCount = 125;
    await pool.query(
      `INSERT INTO audit_events (
         trip_id, actor_user_id, actor_display, action, object_type, object_id,
         before, after, request_id, created_at
       )
       SELECT $1, $2, $3::jsonb, 'update', 'activity', gen_random_uuid(), NULL,
              jsonb_build_object('title', '活动-' || series.index), 'bulk-history-request',
              $4::timestamptz
       FROM generate_series(1, $5) AS series(index)`,
      [
        tripId,
        owner.id,
        JSON.stringify({ nickname: '所有者', avatarUrl: null }),
        fixedTime,
        eventCount,
      ],
    );
    const expected = (
      await pool.query<{ id: string }>(
        'SELECT id::text AS id FROM audit_events WHERE trip_id = $1 ORDER BY audit_events.id DESC',
        [tripId],
      )
    ).rows.map((event) => event.id);
    assert.equal(expected.length, eventCount);

    const defaultPage = await getHistory('owner-token');
    assert.equal(defaultPage.statusCode, 200, defaultPage.body);
    assert.equal(defaultPage.json<HistoryPage>().data.length, 20);

    for (const [limit, expectedPages] of [
      [1, 125],
      [20, 7],
      [50, 3],
    ] as const) {
      const result = await readAll(limit, eventCount);
      assert.deepEqual(result.ids, expected, `limit=${limit} 应不重不漏`);
      assert.equal(result.pages, expectedPages);
    }
  });

  it('同秒不同微秒事件经 to_char、游标比较和 limit=1 分页后严格倒序且不重不漏', async () => {
    const createdAt = [
      '2026-12-20T08:00:00.000001Z',
      '2026-12-20T08:00:00.000100Z',
      '2026-12-20T08:00:00.001000Z',
      '2026-12-20T08:00:00.010000Z',
      '2026-12-20T08:00:00.100000Z',
      '2026-12-20T08:00:00.999999Z',
    ];
    const insertedIds: string[] = [];
    for (const [index, timestamp] of createdAt.entries()) {
      insertedIds.push(
        await seedEvent({
          objectId: randomUUID(),
          requestId: `microsecond-${index}`,
          createdAt: timestamp,
        }),
      );
    }

    const result = await readAll(1, createdAt.length);

    assert.deepEqual(result.createdAts, [...createdAt].reverse());
    assert.deepEqual(result.ids, [...insertedIds].reverse());
    assert.equal(result.pages, createdAt.length);
    assert.equal(new Set(result.ids).size, insertedIds.length);
    assert.ok(result.createdAts.every((timestamp) => /\.\d{6}Z$/.test(timestamp)));
  });

  it('非法、跨用户、跨旅行和跨筛选游标均返回 400', async () => {
    const activityId = randomUUID();
    const otherActivityId = randomUUID();
    await seedEvent({ objectId: activityId });
    await seedEvent({ objectId: activityId });
    const first = await getHistory('owner-token', 'limit=1');
    const tripCursor = first.json<HistoryPage>().page.nextCursor!;
    const objectFirst = await getHistory(
      'owner-token',
      `limit=1&objectType=activity&objectId=${activityId}`,
    );
    const objectCursor = objectFirst.json<HistoryPage>().page.nextCursor!;
    const otherTrip = await trips.createTrip(owner.id, {
      name: '其他旅行',
      destinationName: '上海',
      startDate: '2026-12-20',
      endDate: '2026-12-20',
    });

    const cases = [
      ['member-token', `cursor=${encodeURIComponent(tripCursor)}`, tripId],
      ['owner-token', `cursor=${encodeURIComponent(tripCursor)}`, otherTrip.id],
      [
        'owner-token',
        `cursor=${encodeURIComponent(tripCursor)}&objectType=activity&objectId=${activityId}`,
        tripId,
      ],
      [
        'owner-token',
        `cursor=${encodeURIComponent(objectCursor)}&objectType=activity&objectId=${otherActivityId}`,
        tripId,
      ],
      [
        'owner-token',
        `cursor=${encodeURIComponent(objectCursor)}&objectType=checkin&objectId=${activityId}`,
        tripId,
      ],
      ['owner-token', 'cursor=not-valid', tripId],
      ['owner-token', `cursor=${Buffer.from('{}').toString('base64url')}`, tripId],
    ] as const;
    for (const [token, query, requestedTripId] of cases) {
      const response = await getHistory(token, query, requestedTripId);
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.json().error.code, 'INVALID_REQUEST');
    }
  });

  it('单对象筛选同时限定旅行、类型和 ID，跨旅行及其他对象事件不可见', async () => {
    const activityId = randomUUID();
    const otherTrip = await trips.createTrip(owner.id, {
      name: '隔离旅行',
      destinationName: '上海',
      startDate: '2026-12-20',
      endDate: '2026-12-20',
    });
    await seedEvent({ objectId: activityId, action: 'create', after: { title: '目标活动' } });
    await seedEvent({ objectId: activityId, action: 'update', before: { title: '目标活动' } });
    await seedEvent({ objectId: randomUUID(), action: 'create', after: { title: '其他活动' } });
    await seedEvent({ objectType: 'checkin', objectId: activityId, action: 'photos_confirm' });
    await seedEvent({ tripId: otherTrip.id, objectId: activityId, action: 'update' });

    const filtered = await getHistory('member-token', `objectType=activity&objectId=${activityId}`);
    assert.equal(filtered.statusCode, 200, filtered.body);
    const events = filtered.json<HistoryPage>().data;
    assert.deepEqual(
      events.map((event) => event.action),
      ['update', 'create'],
    );
    assert.ok(events.every((event) => event.object.id === activityId));
    assert.ok(!filtered.body.includes('其他活动'));
    const crossTrip = await getHistory(
      'owner-token',
      `objectType=activity&objectId=${activityId}`,
      otherTrip.id,
    );
    assert.equal(crossTrip.statusCode, 200, crossTrip.body);
    assert.deepEqual(
      crossTrip.json<HistoryPage>().data.map((event) => event.action),
      ['update'],
    );
  });

  it('打卡筛选包含照片事件，新事件有变更前数量而旧事件不伪造缺失字段', async () => {
    const checkinId = randomUUID();
    await seedEvent({
      objectType: 'checkin',
      objectId: checkinId,
      action: 'photos_confirm',
      before: { status: 'draft' },
      after: { status: 'draft', photoCount: 2, uploadedPhotoCount: 1 },
      requestId: 'old-photo-event',
      createdAt: '2026-12-20T07:00:00.000Z',
    });
    await seedEvent({
      objectType: 'checkin',
      objectId: checkinId,
      action: 'photos_confirm',
      before: { status: 'draft', photoCount: 2, uploadedPhotoCount: 1 },
      after: {
        status: 'published',
        photoIds: [randomUUID()],
        photoCount: 2,
        uploadedPhotoCount: 2,
      },
      requestId: 'new-photo-event',
      createdAt: '2026-12-20T09:00:00.000Z',
    });
    const response = await getHistory('member-token', `objectType=checkin&objectId=${checkinId}`);
    assert.equal(response.statusCode, 200, response.body);
    const events = response.json<HistoryPage>().data;
    assert.equal(events.length, 2);
    assert.equal(events[0].requestId, 'new-photo-event');
    assert.deepEqual(events[0].before, {
      status: 'draft',
      photoCount: 2,
      uploadedPhotoCount: 1,
    });
    assert.equal(events[0].after?.uploadedPhotoCount, 2);
    assert.deepEqual(events[1].before, { status: 'draft' });
    assert.equal(events[1].before && 'photoCount' in events[1].before, false);
    assert.equal(events[1].before && 'uploadedPhotoCount' in events[1].before, false);
  });

  it('软删除活动的历史仍可读，且不要求目标对象未删除', async () => {
    const activity = await pool.query<{ id: string }>(
      `INSERT INTO activities (trip_id, trip_day_id, title, sort_order, created_by)
       VALUES ($1, $2, '将删除的活动', 0, $3) RETURNING id`,
      [tripId, dayId, owner.id],
    );
    const activityId = activity.rows[0].id;
    await seedEvent({ objectId: activityId, action: 'create', after: { title: '将删除的活动' } });
    await seedEvent({
      objectId: activityId,
      action: 'delete',
      before: { title: '将删除的活动' },
      after: { deleted: true },
      createdAt: '2026-12-20T09:00:00.000Z',
    });
    await pool.query('UPDATE activities SET deleted_at = now(), deleted_by = $2 WHERE id = $1', [
      activityId,
      owner.id,
    ]);

    const response = await getHistory('member-token', `objectType=activity&objectId=${activityId}`);
    assert.equal(response.statusCode, 200, response.body);
    const events = response.json<HistoryPage>().data;
    assert.deepEqual(
      events.map((event) => event.action),
      ['delete', 'create'],
    );
    assert.deepEqual(events[0].after, { deleted: true });
  });

  it('响应使用操作时昵称头像快照和 requestId，后续资料变化不改写历史', async () => {
    const activityId = randomUUID();
    await seedEvent({
      objectId: activityId,
      action: 'create',
      actorDisplay: {
        nickname: '历史昵称',
        avatarUrl: 'https://example.test/history-avatar.png',
        token: 'must-not-leak',
      },
      after: { title: '快照活动' },
      requestId: 'snapshot-request-id',
    });
    await pool.query(`UPDATE users SET nickname = '最新昵称', avatar_url = NULL WHERE id = $1`, [
      owner.id,
    ]);

    const response = await getHistory('owner-token');
    assert.equal(response.statusCode, 200, response.body);
    const event = response.json<HistoryPage>().data[0];
    assert.equal(event.action, 'create');
    assert.deepEqual(event.object, { type: 'activity', id: activityId });
    assert.deepEqual(event.actor, {
      id: owner.id,
      nickname: '历史昵称',
      avatarUrl: 'https://example.test/history-avatar.png',
    });
    assert.equal(event.requestId, 'snapshot-request-id');
    assert.equal(new Date(event.createdAt).toISOString(), fixedTime);
    assert.ok(!response.body.includes('最新昵称'));
    assert.ok(!response.body.includes('must-not-leak'));
  });

  it('所有者和有效成员可读；待审批、非成员、已移除成员和已删除旅行不可见', async () => {
    const activityId = randomUUID();
    await seedEvent({ objectId: activityId, after: { title: '权限测试' } });
    for (const token of ['owner-token', 'member-token']) {
      const allowed = await getHistory(token);
      assert.equal(allowed.statusCode, 200, allowed.body);
      assert.equal(allowed.json<HistoryPage>().data.length, 1);
    }
    for (const token of ['pending-token', 'outsider-token', 'removed-token']) {
      const denied = await getHistory(token);
      assert.equal(denied.statusCode, 404, `${token}: ${denied.body}`);
      assert.equal(denied.json().error.code, 'NOT_FOUND');
      assert.ok(!denied.body.includes('权限测试'));
    }
    const unauthenticated = await getHistory(undefined);
    assert.equal(unauthenticated.statusCode, 401);

    await pool.query('UPDATE trips SET deleted_at = now(), deleted_by = $1 WHERE id = $2', [
      owner.id,
      tripId,
    ]);
    const deletedTrip = await getHistory('owner-token');
    assert.equal(deletedTrip.statusCode, 404);
    assert.ok(!deletedTrip.body.includes('权限测试'));
  });

  it('服务端显式白名单拒绝敏感 JSONB 字段和版本噪音透传', async () => {
    const checkinId = randomUUID();
    await seedEvent({
      objectType: 'checkin',
      objectId: checkinId,
      action: 'update',
      before: {
        title: '旧标题',
        note: null,
        version: 1,
        objectKey: 'private/before-key',
        token: 'before-token',
        rawPayload: { secret: 'before-raw-response' },
        exif: { GPSLongitude: 'before-location-secret' },
      },
      after: {
        title: '新标题',
        note: '新笔记',
        version: 2,
        object_key: 'private/after-key',
        uploadUrl: 'https://storage.test/private?signature=after-secret',
        rawPayload: { secret: 'after-raw-response' },
        unknownField: 'unknown-secret',
      },
    });
    const response = await getHistory('owner-token');
    assert.equal(response.statusCode, 200, response.body);
    const event = response.json<HistoryPage>().data[0];
    assert.deepEqual(event.before, { title: '旧标题', note: null });
    assert.deepEqual(event.after, { title: '新标题', note: '新笔记' });
    for (const secret of [
      'private/before-key',
      'before-token',
      'before-raw-response',
      'before-location-secret',
      'private/after-key',
      'after-secret',
      'after-raw-response',
      'unknown-secret',
      '"version"',
    ]) {
      assert.ok(!response.body.includes(secret), `不应泄露 ${secret}`);
    }
  });

  it('没有事件时返回稳定空分页', async () => {
    const response = await getHistory('owner-token');
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { data: [], page: { nextCursor: null, hasMore: false } });
  });
});
