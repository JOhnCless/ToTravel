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
import { PostgresTimelineRepository } from './postgres-timeline-repository.js';
import { TimelineService } from './timeline-service.js';
import type { TimelineEntry, TimelinePage } from './types.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

class FakePhotoStorage {
  readonly signedKeys: string[] = [];

  async createDownloadUrl(objectKey: string): Promise<string> {
    this.signedKeys.push(objectKey);
    return `https://storage.test/temporary/${this.signedKeys.length}`;
  }
}

interface ActivitySeed {
  tripId?: string;
  date?: string;
  title?: string;
  time?: string | null;
  endTime?: string | null;
  sortOrder?: number;
  placeId?: string | null;
  deleted?: boolean;
}

interface CheckinSeed {
  tripId?: string;
  dayId?: string | null;
  activityId?: string | null;
  placeId?: string;
  title?: string;
  occurredOn?: string;
  time?: string;
  timezone?: string;
  occurredAt?: string;
  status?: 'draft' | 'published';
  deleted?: boolean;
}

describe('旅行时间线 PostgreSQL 与路由集成', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 6 });
  const users = new PostgresUserRepository(pool);
  const trips = new TripService(new PostgresTripRepository(pool));
  const storage = new FakePhotoStorage();
  const authenticatedUsers = new Map<string, AuthUser>();
  let app: FastifyInstance;
  let owner: AuthUser;
  let member: AuthUser;
  let pending: AuthUser;
  let outsider: AuthUser;
  let removed: AuthUser;
  let tripId: string;
  let otherTripId: string;
  let days: { id: string; date: string }[];
  let placeId: string;
  let otherPlaceId: string;

  before(async () => {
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
      timelineService: new TimelineService(new PostgresTimelineRepository(pool), storage),
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'timeline-owner' });
    member = await users.findOrCreateWechatUser({ openid: 'timeline-member' });
    pending = await users.findOrCreateWechatUser({ openid: 'timeline-pending' });
    outsider = await users.findOrCreateWechatUser({ openid: 'timeline-outsider' });
    removed = await users.findOrCreateWechatUser({ openid: 'timeline-removed' });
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
    const trip = await trips.createTrip(owner.id, {
      name: '时间线旅行',
      destinationName: '杭州',
      startDate: '2027-02-01',
      endDate: '2027-02-03',
    });
    tripId = trip.id;
    const otherTrip = await trips.createTrip(owner.id, {
      name: '其他旅行',
      destinationName: '上海',
      startDate: '2027-02-01',
      endDate: '2027-02-03',
    });
    otherTripId = otherTrip.id;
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
      [tripId, 'b'.repeat(64), owner.id, pending.id],
    );
    days = (
      await pool.query<{ id: string; date: string }>(
        `SELECT id, trip_date::text AS date FROM trip_days WHERE trip_id = $1 ORDER BY trip_date`,
        [tripId],
      )
    ).rows;
    placeId = await insertPlace(tripId, '西湖');
    otherPlaceId = await insertPlace(otherTripId, '外滩');
    storage.signedKeys.length = 0;
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  async function insertPlace(targetTripId: string, name: string): Promise<string> {
    return (
      await pool.query<{ id: string }>(
        `INSERT INTO places (trip_id, source, name, address, coordinate_system, location, created_by)
         VALUES ($1, 'manual', $2, '测试地址', 'WGS84',
                 ST_GeogFromText('POINT(120.155 30.274)'), $3)
         RETURNING id`,
        [targetTripId, name, owner.id],
      )
    ).rows[0].id;
  }

  async function addActivity(seed: ActivitySeed = {}): Promise<string> {
    const targetTripId = seed.tripId ?? tripId;
    const date = seed.date ?? '2027-02-01';
    const day = (
      await pool.query<{ id: string }>(
        'SELECT id FROM trip_days WHERE trip_id = $1 AND trip_date = $2',
        [targetTripId, date],
      )
    ).rows[0];
    const result = await pool.query<{ id: string }>(
      `INSERT INTO activities (
         trip_id, trip_day_id, title, note, place_id, start_time, end_time, sort_order,
         created_by, deleted_at
       ) VALUES ($1, $2, $3, '活动备注', $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        targetTripId,
        day.id,
        seed.title ?? '活动',
        seed.placeId === undefined ? placeId : seed.placeId,
        seed.time === undefined ? '09:00' : seed.time,
        seed.endTime ?? null,
        seed.sortOrder ?? 0,
        owner.id,
        seed.deleted ? new Date() : null,
      ],
    );
    return result.rows[0].id;
  }

  async function addCheckin(seed: CheckinSeed = {}): Promise<string> {
    const targetTripId = seed.tripId ?? tripId;
    const targetPlaceId = seed.placeId ?? (targetTripId === tripId ? placeId : otherPlaceId);
    const result = await pool.query<{ id: string }>(
      `INSERT INTO checkins (
         trip_id, trip_day_id, activity_id, type, status, title, note, rating, place_id,
         occurred_on, occurred_time_local, occurred_timezone, occurred_at, created_by, deleted_at
       ) VALUES (
         $1, $2, $3, 'food', $4, $5, '打卡笔记', 5, $6,
         $7, $8, $9, $10::timestamptz, $11, $12
       ) RETURNING id`,
      [
        targetTripId,
        seed.dayId === undefined ? days[0].id : seed.dayId,
        seed.activityId ?? null,
        seed.status ?? 'published',
        seed.title ?? '打卡',
        targetPlaceId,
        seed.occurredOn ?? '2027-02-01',
        seed.time ?? '12:00',
        seed.timezone ?? 'Asia/Shanghai',
        seed.occurredAt ?? '2027-02-01T04:00:00Z',
        owner.id,
        seed.deleted ? new Date() : null,
      ],
    );
    return result.rows[0].id;
  }

  async function addPhoto(
    checkinId: string,
    input: {
      id?: string;
      status?: 'pending' | 'uploaded' | 'failed' | 'purged';
      sortOrder: number;
      deleted?: boolean;
      objectKey?: string;
    },
  ): Promise<{ id: string; objectKey: string }> {
    const id = input.id ?? randomUUID();
    const objectKey = input.objectKey ?? `private/photo-${randomUUID()}`;
    await pool.query(
      `INSERT INTO checkin_photos (
         id, checkin_id, storage_bucket, object_key, mime_type, size_bytes,
         sort_order, status, deleted_at
       ) VALUES ($1, $2, 'private-bucket-secret', $3, 'image/jpeg', 1000, $4, $5, $6)`,
      [
        id,
        checkinId,
        objectKey,
        input.sortOrder,
        input.status ?? 'uploaded',
        input.deleted ? new Date() : null,
      ],
    );
    return { id, objectKey };
  }

  function getTimeline(token: string | undefined, query = '', requestedTripId = tripId) {
    return app.inject({
      method: 'GET',
      url: `/trips/${requestedTripId}/timeline${query ? `?${query}` : ''}`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  async function readAll(limit: number, queryRange: Record<string, string> = {}) {
    const entries: TimelineEntry[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query = new URLSearchParams({ ...queryRange, limit: String(limit) });
      if (cursor) query.set('cursor', cursor);
      const response = await getTimeline('owner-token', query.toString());
      assert.equal(response.statusCode, 200, response.body);
      const body = response.json<TimelinePage>();
      entries.push(...body.data);
      cursor = body.page.nextCursor;
      pages += 1;
      assert.equal(cursor !== null, body.page.hasMore);
    } while (cursor);
    return { entries, pages };
  }

  it('按业务日期、本地时间、来源、sortOrder 和 objectId 升序稳定跨页', async () => {
    const earlyCheckin = await addCheckin({
      title: '补录：UTC 已到下一天',
      time: '08:30',
      timezone: 'America/Los_Angeles',
      occurredAt: '2027-02-02T00:30:00Z',
    });
    const laterActivity = await addActivity({ title: '同刻活动后', time: '09:00', sortOrder: 20 });
    const earlierActivity = await addActivity({
      title: '同刻活动先',
      time: '09:00',
      sortOrder: 10,
    });
    const sameTimeCheckin = await addCheckin({
      title: '同刻打卡',
      time: '09:00',
      timezone: 'Asia/Tokyo',
      occurredAt: '2027-02-01T00:00:00Z',
    });
    const tenOClockCheckin = await addCheckin({ title: '十点打卡', time: '10:00' });
    const noTimeLater = await addActivity({ title: '无时间后', time: null, sortOrder: 2 });
    const noTimeEarlier = await addActivity({ title: '无时间先', time: null, sortOrder: 1 });
    const nextDay = await addActivity({ title: '次日活动', date: '2027-02-02', time: '07:00' });
    const expected = [
      `checkin:${earlyCheckin}`,
      `activity:${earlierActivity}`,
      `activity:${laterActivity}`,
      `checkin:${sameTimeCheckin}`,
      `checkin:${tenOClockCheckin}`,
      `activity:${noTimeEarlier}`,
      `activity:${noTimeLater}`,
      `activity:${nextDay}`,
    ];

    const byOne = await readAll(1);
    assert.deepEqual(
      byOne.entries.map((entry) => entry.id),
      expected,
    );
    assert.equal(byOne.pages, expected.length);
    assert.equal(new Set(byOne.entries.map((entry) => entry.id)).size, expected.length);
    const byFifty = await readAll(50);
    assert.deepEqual(
      byFifty.entries.map((entry) => entry.id),
      expected,
    );
    const losAngeles = byOne.entries[0];
    assert.equal(losAngeles.occurredOn, '2027-02-01');
    assert.equal(losAngeles.timeLocal, '08:30:00');
    assert.equal(losAngeles.occurredTimezone, 'America/Los_Angeles');
    assert.equal(new Date(losAngeles.occurredAt!).toISOString(), '2027-02-02T00:30:00.000Z');
    assert.equal(byOne.entries[6].timeLocal, null);
  });

  it('完整排序键相同时按 objectId 分页，from/to 包含边界且不制造空日期', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 23; index += 1) {
      ids.push(await addActivity({ title: `同键活动-${index}`, time: '09:00', sortOrder: 4 }));
    }
    await addActivity({ title: '下限', date: '2027-02-02' });
    await addActivity({ title: '上限', date: '2027-02-03' });
    const expected = ids.sort().map((id) => `activity:${id}`);
    const firstDay = await readAll(1, { from: '2027-02-01', to: '2027-02-01' });
    assert.deepEqual(
      firstDay.entries.map((entry) => entry.id),
      expected,
    );
    assert.equal(firstDay.pages, 23);
    const bounded = await readAll(20, { from: '2027-02-02', to: '2027-02-03' });
    assert.deepEqual(
      bounded.entries.map((entry) => entry.title),
      ['下限', '上限'],
    );
    assert.deepEqual(
      new Set(bounded.entries.map((entry) => entry.occurredOn)),
      new Set(['2027-02-02', '2027-02-03']),
    );
    const empty = await getTimeline('owner-token', 'from=2027-02-03&to=2027-02-03&limit=1');
    assert.equal(empty.statusCode, 200);
    assert.equal(empty.json<TimelinePage>().data.length, 1);
  });

  it('排除草稿、删除及跨旅行内容，无地点活动保留且跨旅行关联不泄露', async () => {
    const visible = await addCheckin({ title: '正式可见' });
    await addCheckin({ title: '草稿不可见', status: 'draft' });
    await addCheckin({ title: '删除不可见', deleted: true });
    await addActivity({ title: '删除活动不可见', deleted: true });
    await addCheckin({ tripId: otherTripId, title: '其他旅行打卡不可见' });
    await addActivity({ tripId: otherTripId, title: '其他旅行活动不可见' });
    await addCheckin({ title: '跨旅行地点不可见', placeId: otherPlaceId });
    const otherActivityId = await addActivity({ tripId: otherTripId, title: '外部关联活动' });
    const linked = await addCheckin({ title: '跨旅行活动 ID 不泄露', activityId: otherActivityId });
    const noPlace = await addActivity({ title: '无地点活动仍可见', placeId: null, time: null });

    const response = await getTimeline('member-token');
    assert.equal(response.statusCode, 200, response.body);
    const entries = response.json<TimelinePage>().data;
    assert.deepEqual(
      new Set(entries.map((entry) => entry.title)),
      new Set(['正式可见', '跨旅行活动 ID 不泄露', '无地点活动仍可见']),
    );
    assert.equal(entries.find((entry) => entry.objectId === visible)?.source, 'checkin');
    assert.equal(entries.find((entry) => entry.objectId === linked)?.activityId, null);
    const activity = entries.find((entry) => entry.objectId === noPlace)!;
    assert.equal(activity.placeId, null);
    assert.equal(activity.placeName, null);
    for (const secret of [
      '草稿不可见',
      '删除不可见',
      '其他旅行',
      '外部关联活动',
      '外滩',
      otherActivityId,
    ]) {
      assert.ok(!response.body.includes(secret), `不应泄露 ${secret}`);
    }
  });

  it('非法、跨用户、跨旅行和跨日期范围游标均返回 400', async () => {
    await addActivity({ title: '第一条' });
    await addActivity({ title: '第二条' });
    const range = 'from=2027-02-01&to=2027-02-03&limit=1';
    const first = await getTimeline('owner-token', range);
    const cursor = first.json<TimelinePage>().page.nextCursor!;
    const cases = [
      [
        'member-token',
        `from=2027-02-01&to=2027-02-03&cursor=${encodeURIComponent(cursor)}`,
        tripId,
      ],
      [
        'owner-token',
        `from=2027-02-01&to=2027-02-03&cursor=${encodeURIComponent(cursor)}`,
        otherTripId,
      ],
      ['owner-token', `cursor=${encodeURIComponent(cursor)}`, tripId],
      ['owner-token', `from=2027-02-02&to=2027-02-03&cursor=${encodeURIComponent(cursor)}`, tripId],
      ['owner-token', 'cursor=not-valid', tripId],
      ['owner-token', `cursor=${Buffer.from('{}').toString('base64url')}`, tripId],
    ] as const;
    for (const [token, query, requestedTripId] of cases) {
      const response = await getTimeline(token, query, requestedTripId);
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.json().error.code, 'INVALID_REQUEST');
    }
  });

  it('封面仅取未删除 uploaded 第一张 sort_order,id，并只输出短时 URL', async () => {
    const checkinId = await addCheckin({ title: '封面打卡' });
    const firstCandidateA = randomUUID();
    const firstCandidateB = randomUUID();
    const expectedFirstId = [firstCandidateA, firstCandidateB].sort()[0];
    const deleted = await addPhoto(checkinId, { sortOrder: -2, deleted: true });
    const pending = await addPhoto(checkinId, { sortOrder: -1, status: 'pending' });
    const failed = await addPhoto(checkinId, { sortOrder: 0, status: 'failed' });
    const firstA = await addPhoto(checkinId, { id: firstCandidateA, sortOrder: 1 });
    const firstB = await addPhoto(checkinId, { id: firstCandidateB, sortOrder: 1 });
    const second = await addPhoto(checkinId, { sortOrder: 2 });
    const expectedKey = expectedFirstId === firstA.id ? firstA.objectKey : firstB.objectKey;
    const noCoverId = await addCheckin({ title: '无上传封面', time: '13:00' });
    await addPhoto(noCoverId, { sortOrder: 0, status: 'pending' });

    const response = await getTimeline('owner-token');
    assert.equal(response.statusCode, 200, response.body);
    const entries = response.json<TimelinePage>().data;
    const covered = entries.find((entry) => entry.objectId === checkinId)!;
    const noCover = entries.find((entry) => entry.objectId === noCoverId)!;
    assert.equal(covered.coverUrl, 'https://storage.test/temporary/1');
    assert.equal(noCover.coverUrl, null);
    assert.deepEqual(storage.signedKeys, [expectedKey]);
    for (const secret of [
      expectedKey,
      deleted.objectKey,
      pending.objectKey,
      failed.objectKey,
      firstA.objectKey === expectedKey ? firstB.objectKey : firstA.objectKey,
      second.objectKey,
      'private-bucket-secret',
      'coverObjectKey',
      'object_key',
      'storage_bucket',
      'raw_payload',
      '敏感原始字段不应出现在时间线',
    ]) {
      assert.ok(!response.body.includes(secret), `不应泄露 ${secret}`);
    }
  });

  it('日期和分页非法参数统一 400，边界日期包含在结果内', async () => {
    await addActivity({ title: '边界活动', date: '2027-02-03' });
    for (const query of [
      'from=2027-02-29',
      'to=2027-02-30',
      'from=2027-02-03&to=2027-02-02',
      'limit=0',
      'limit=51',
      'limit=1.5',
    ]) {
      const response = await getTimeline('owner-token', query);
      assert.equal(response.statusCode, 400, `${query}: ${response.body}`);
      assert.equal(response.json().error.code, 'INVALID_REQUEST');
    }
    const boundary = await getTimeline('owner-token', 'from=2027-02-03&to=2027-02-03');
    assert.equal(boundary.statusCode, 200, boundary.body);
    assert.deepEqual(
      boundary.json<TimelinePage>().data.map((entry) => entry.title),
      ['边界活动'],
    );
  });

  it('所有者和有效成员可读；其他角色、未登录、注销及删除旅行不可见', async () => {
    await addActivity({ title: '权限内容' });
    for (const token of ['owner-token', 'member-token']) {
      const allowed = await getTimeline(token);
      assert.equal(allowed.statusCode, 200, allowed.body);
      assert.equal(allowed.json<TimelinePage>().data.length, 1);
    }
    for (const token of ['pending-token', 'outsider-token', 'removed-token']) {
      const denied = await getTimeline(token);
      assert.equal(denied.statusCode, 404, `${token}: ${denied.body}`);
      assert.equal(denied.json().error.code, 'NOT_FOUND');
      assert.ok(!denied.body.includes('权限内容'));
    }
    assert.equal((await getTimeline(undefined)).statusCode, 401);
    assert.equal((await getTimeline('cancelled-token')).statusCode, 403);
    await pool.query('UPDATE trips SET deleted_at = now(), deleted_by = $1 WHERE id = $2', [
      owner.id,
      tripId,
    ]);
    const deletedTrip = await getTimeline('owner-token');
    assert.equal(deletedTrip.statusCode, 404);
    assert.ok(!deletedTrip.body.includes('权限内容'));
  });

  it('没有内容时返回扁平空 data 与稳定空分页', async () => {
    const response = await getTimeline('owner-token');
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { data: [], page: { nextCursor: null, hasMore: false } });
  });
});
