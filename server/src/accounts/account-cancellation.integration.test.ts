import 'dotenv/config';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { AuthService, hashToken, type LoginResult } from '../auth/auth-service.js';
import { AuthError } from '../auth/errors.js';
import { PostgresSessionRepository } from '../auth/postgres-session-repository.js';
import { PostgresUserRepository } from '../auth/postgres-user-repository.js';
import type { WechatAuthProvider } from '../auth/wechat.js';
import { buildApp } from '../app.js';
import { CheckinService } from '../checkins/checkin-service.js';
import { PostgresCheckinRepository } from '../checkins/postgres-checkin-repository.js';
import { CleanupService } from '../cleanup/cleanup-service.js';
import { PostgresCleanupRepository } from '../cleanup/postgres-cleanup-repository.js';
import { loadConfig } from '../config.js';
import { HistoryService } from '../history/history-service.js';
import { PostgresHistoryRepository } from '../history/postgres-history-repository.js';
import { PostgresIdempotencyRepository } from '../idempotency/postgres-idempotency-repository.js';
import { MemberService } from '../members/member-service.js';
import { PostgresMemberRepository } from '../members/postgres-member-repository.js';
import type { PhotoStorage } from '../storage/photo-storage.js';
import { PostgresTripRepository } from '../trips/postgres-trip-repository.js';
import { TripService } from '../trips/trip-service.js';
import type { Trip } from '../trips/types.js';
import { PostgresTrashRepository } from '../trash/postgres-trash-repository.js';
import { TrashService } from '../trash/trash-service.js';
import { AccountCancellationService } from './account-cancellation-service.js';
import { PostgresAccountCancellationRepository } from './postgres-account-cancellation-repository.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL 必须配置，注销真实数据库测试不允许跳过');

class RetryStorage implements PhotoStorage {
  readonly bucket = 'cancel-test-bucket';
  readonly maxPhotoBytes = 1024 * 1024;
  readonly removed: string[] = [];
  failures = 0;

  async createUploadUrl(): Promise<never> {
    throw new Error('注销测试不应签发上传地址');
  }
  async head(): Promise<never> {
    throw new Error('注销测试不应读取对象元数据');
  }
  async createDownloadUrl(): Promise<never> {
    throw new Error('注销测试不应签发下载地址');
  }
  async remove(objectKey: string): Promise<void> {
    this.removed.push(objectKey);
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('injected storage failure');
    }
  }
}

describe('账号注销 PostgreSQL 集成', () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 24 });
  const users = new PostgresUserRepository(pool);
  const sessions = new PostgresSessionRepository(pool);
  const wechat: WechatAuthProvider = {
    async exchangeCode(code) {
      assert.ok(code.startsWith('code:'));
      return { openid: code.slice(5), sessionKey: 'not-persisted' };
    },
  };
  const auth = new AuthService(users, sessions, wechat, {
    accessTokenTtlSeconds: 7200,
    refreshTokenTtlSeconds: 2_592_000,
  });
  const accountRepository = new PostgresAccountCancellationRepository(pool);
  const accounts = new AccountCancellationService(accountRepository);
  const trips = new TripService(new PostgresTripRepository(pool));
  const members = new MemberService(new PostgresMemberRepository(pool));
  const checkins = new CheckinService(
    new PostgresCheckinRepository(pool),
    new PostgresIdempotencyRepository(pool),
  );
  let app: FastifyInstance;
  let owner: LoginResult;
  let target: LoginResult;
  let other: LoginResult;
  let sharedTrip: Trip;
  let placeId: string;
  let dayId: string;

  before(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }), {
      authService: auth,
      accountService: accounts,
      tripService: trips,
      memberService: members,
      checkinService: checkins,
      historyService: new HistoryService(new PostgresHistoryRepository(pool)),
      trashService: new TrashService(new PostgresTrashRepository(pool)),
    });
  });

  async function reset(): Promise<void> {
    await pool.query('DROP TRIGGER IF EXISTS cancel_failure_stage ON checkins');
    await pool.query('DROP TRIGGER IF EXISTS cancel_failure_stage ON checkin_photos');
    await pool.query('DROP TRIGGER IF EXISTS cancel_failure_stage ON memberships');
    await pool.query('DROP TRIGGER IF EXISTS cancel_failure_stage ON invitations');
    await pool.query('DROP TRIGGER IF EXISTS cancel_failure_stage ON users');
    await pool.query('DROP TRIGGER IF EXISTS cancel_failure_stage ON sessions');
    await pool.query('DROP TRIGGER IF EXISTS cancel_failure_stage ON audit_events');
    await pool.query('DROP FUNCTION IF EXISTS cancel_failure_stage()');
    await pool.query(
      'TRUNCATE cleanup_failures, cleanup_runs, trips, auth_identities, sessions, users RESTART IDENTITY CASCADE',
    );
  }

  beforeEach(async () => {
    await reset();
    owner = await auth.login('code:cancel-owner', { nickname: '共同旅行所有者' });
    target = await auth.login('code:cancel-target', {
      nickname: '原始敏感昵称',
      avatarUrl: 'https://example.com/private-avatar.png',
    });
    other = await auth.login('code:cancel-other', { nickname: '同伴成员' });
    sharedTrip = await trips.createTrip(owner.user.id, {
      name: '共同旅行',
      destinationName: '杭州',
      startDate: '2027-01-01',
      endDate: '2027-01-02',
    });
    await pool.query(
      `INSERT INTO memberships (trip_id, user_id, role) VALUES
       ($1, $2, 'member'), ($1, $3, 'member')`,
      [sharedTrip.id, target.user.id, other.user.id],
    );
    dayId = (
      await pool.query<{ id: string }>('SELECT id FROM trip_days WHERE trip_id = $1 LIMIT 1', [
        sharedTrip.id,
      ])
    ).rows[0].id;
    placeId = (
      await pool.query<{ id: string }>(
        `INSERT INTO places (trip_id, source, name, coordinate_system, location, created_by)
         VALUES ($1, 'manual', '共享地点', 'WGS84', ST_GeogFromText('POINT(120 30)'), $2)
         RETURNING id`,
        [sharedTrip.id, target.user.id],
      )
    ).rows[0].id;
  });

  after(async () => {
    await reset();
    await app.close();
    await pool.end();
  });

  function request(
    token: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown,
    headers: Record<string, string> = {},
  ) {
    return app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}`, ...headers },
      payload: payload as Record<string, unknown> | undefined,
    });
  }

  async function addCheckin(
    creatorId: string,
    status: 'draft' | 'published',
    withPhoto = true,
  ): Promise<{ id: string; photoId: string | null }> {
    const row = await pool.query<{ id: string }>(
      `INSERT INTO checkins (
         trip_id, trip_day_id, type, title, place_id, occurred_on,
         occurred_time_local, occurred_timezone, occurred_at, status, created_by
       ) VALUES ($1, $2, 'attraction', $3, $4, '2027-01-01',
         '12:00', 'Asia/Shanghai', '2027-01-01T04:00:00Z', $5, $6)
       RETURNING id`,
      [sharedTrip.id, dayId, `${status}-${creatorId}`, placeId, status, creatorId],
    );
    if (!withPhoto) return { id: row.rows[0].id, photoId: null };
    const photo = await pool.query<{ id: string }>(
      `INSERT INTO checkin_photos (
         checkin_id, storage_bucket, object_key, mime_type, size_bytes, sort_order, status
       ) VALUES ($1, 'cancel-test-bucket', $2, 'image/jpeg', 100, 0, 'uploaded')
       RETURNING id`,
      [row.rows[0].id, `cancel-test/${randomUUID()}.jpg`],
    );
    return { id: row.rows[0].id, photoId: photo.rows[0].id };
  }

  function tripInput(name: string) {
    return {
      name,
      destinationName: '杭州',
      startDate: '2027-02-01',
      endDate: '2027-02-02',
    };
  }

  it('预检只读并列出多旅行 transfer/delete 前置，删除与到期旅行仍走既有链路', async () => {
    const single = await trips.createTrip(target.user.id, tripInput('单人自有旅行'));
    const multiple = await trips.createTrip(target.user.id, tripInput('多人自有旅行'));
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      multiple.id,
      other.user.id,
    ]);
    const deleted = await trips.createTrip(target.user.id, tripInput('回收站旅行'));
    const expired = await trips.createTrip(target.user.id, tripInput('已到期旅行'));
    await pool.query(
      `UPDATE trips SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1`,
      [deleted.id],
    );
    await pool.query(
      `UPDATE trips SET deleted_at = now() - interval '31 days', purge_after = now() - interval '1 day'
       WHERE id = $1`,
      [expired.id],
    );
    const beforeState = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM users) AS users,
         (SELECT count(*)::int FROM trips) AS trips,
         (SELECT count(*)::int FROM memberships) AS memberships,
         (SELECT count(*)::int FROM sessions WHERE revoked_at IS NULL) AS sessions,
         (SELECT count(*)::int FROM audit_events) AS audits`,
    );

    const first = await request(target.accessToken, 'GET', '/me/cancel/preflight');
    const second = await request(target.accessToken, 'GET', '/me/cancel/preflight');
    assert.equal(first.statusCode, 200, first.body);
    assert.deepEqual(second.json(), first.json());
    assert.equal(first.json().canCancel, false);
    assert.deepEqual(
      first
        .json()
        .ownedTrips.map((trip: { name: string }) => trip.name)
        .sort(),
      ['单人自有旅行', '多人自有旅行'],
    );
    for (const item of first.json().ownedTrips) {
      if (item.name === '单人自有旅行') {
        assert.deepEqual(item, {
          tripId: single.id,
          name: '单人自有旅行',
          activeMemberCount: 1,
          requiredAction: 'delete',
        });
      } else {
        assert.equal(item.tripId, multiple.id);
        assert.equal(item.activeMemberCount, 2);
        assert.equal(item.requiredAction, 'transfer');
      }
      assert.equal('openid' in item, false);
      assert.equal('createdBy' in item, false);
    }
    assert.equal(JSON.stringify(first.json()).includes('回收站旅行'), false);
    assert.equal(JSON.stringify(first.json()).includes('已到期旅行'), false);
    const afterState = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM users) AS users,
         (SELECT count(*)::int FROM trips) AS trips,
         (SELECT count(*)::int FROM memberships) AS memberships,
         (SELECT count(*)::int FROM sessions WHERE revoked_at IS NULL) AS sessions,
         (SELECT count(*)::int FROM audit_events) AS audits`,
    );
    assert.deepEqual(afterState.rows[0], beforeState.rows[0]);

    for (const payload of [
      { confirmation: '确认注销' },
      { confirmation: '注销账号', userId: other.user.id },
      { confirmation: '注销账号', extra: true },
    ]) {
      const rejected = await request(target.accessToken, 'POST', '/me/cancel', payload);
      assert.equal(rejected.statusCode, 400);
      assert.equal(rejected.json().error.code, 'INVALID_REQUEST');
    }
    const blocked = await request(target.accessToken, 'POST', '/me/cancel', {
      confirmation: '注销账号',
    });
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().error.code, 'OWNER_TRANSFER_REQUIRED');
    assert.equal(
      (await pool.query(`SELECT status FROM users WHERE id = $1`, [target.user.id])).rows[0].status,
      'active',
    );
  });

  it('注销保留共同旅行与他人内容，个人打卡照片软删除且所有身份快照匿名', async () => {
    const draft = await addCheckin(target.user.id, 'draft');
    const published = await addCheckin(target.user.id, 'published');
    const otherCheckin = await addCheckin(other.user.id, 'published');
    const targetMembership = (
      await pool.query<{ id: string }>(
        'SELECT id FROM memberships WHERE trip_id = $1 AND user_id = $2',
        [sharedTrip.id, target.user.id],
      )
    ).rows[0].id;
    await pool.query('INSERT INTO checkin_companions (checkin_id, membership_id) VALUES ($1, $2)', [
      otherCheckin.id,
      targetMembership,
    ]);
    const activity = await pool.query(
      `INSERT INTO activities (trip_id, trip_day_id, title, sort_order, created_by)
       VALUES ($1, $2, '注销用户创建的活动', 0, $3) RETURNING id`,
      [sharedTrip.id, dayId, target.user.id],
    );
    const invitation = await pool.query<{ id: string }>(
      `INSERT INTO invitations (trip_id, token_hash, inviter_user_id, applicant_user_id, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 day') RETURNING id`,
      [sharedTrip.id, hashToken(randomUUID()), owner.user.id, target.user.id],
    );
    const rotated = await auth.refresh(target.refreshToken);
    const response = await request(rotated.accessToken, 'POST', '/me/cancel', {
      confirmation: '注销账号',
    });
    assert.equal(response.statusCode, 204, response.body);

    const state = await pool.query<{
      nickname: string;
      avatar_url: string | null;
      status: string;
      cancelled_at: Date | null;
      target_memberships: number;
      pending_applications: number;
      revoked_sessions: number;
      all_sessions: number;
    }>(
      `SELECT u.nickname, u.avatar_url, u.status::text, u.cancelled_at,
        (SELECT count(*)::int FROM memberships WHERE user_id = u.id AND active) AS target_memberships,
        (SELECT count(*)::int FROM invitations WHERE applicant_user_id = u.id AND status = 'pending') AS pending_applications,
        (SELECT count(*)::int FROM sessions WHERE user_id = u.id AND revoked_at IS NOT NULL) AS revoked_sessions,
        (SELECT count(*)::int FROM sessions WHERE user_id = u.id) AS all_sessions
       FROM users u WHERE u.id = $1`,
      [target.user.id],
    );
    assert.equal(state.rows[0].nickname, '已注销用户');
    assert.equal(state.rows[0].avatar_url, null);
    assert.equal(state.rows[0].status, 'cancelled');
    assert.ok(state.rows[0].cancelled_at);
    assert.equal(state.rows[0].target_memberships, 0);
    assert.equal(state.rows[0].pending_applications, 0);
    assert.equal(state.rows[0].all_sessions, 2);
    assert.equal(state.rows[0].revoked_sessions, 2);
    assert.equal(
      (await pool.query('SELECT status FROM invitations WHERE id = $1', [invitation.rows[0].id]))
        .rows[0].status,
      'revoked',
    );
    for (const checkin of [draft, published]) {
      const deleted = await pool.query<{
        checkin_deleted: Date | null;
        photo_deleted: Date | null;
        purge_after: Date | null;
        cascade: Date | null;
      }>(
        `SELECT c.deleted_at AS checkin_deleted, p.deleted_at AS photo_deleted,
                c.purge_after, p.deleted_with_checkin_at AS cascade
         FROM checkins c JOIN checkin_photos p ON p.checkin_id = c.id WHERE c.id = $1`,
        [checkin.id],
      );
      assert.ok(deleted.rows[0].checkin_deleted);
      assert.equal(
        deleted.rows[0].photo_deleted?.getTime(),
        deleted.rows[0].checkin_deleted?.getTime(),
      );
      assert.equal(deleted.rows[0].cascade?.getTime(), deleted.rows[0].checkin_deleted?.getTime());
      assert.ok(deleted.rows[0].purge_after);
    }
    const retained = await pool.query(
      `SELECT
         (SELECT deleted_at FROM checkins WHERE id = $1) AS other_checkin_deleted,
         (SELECT deleted_at FROM checkin_photos WHERE id = $2) AS other_photo_deleted,
         (SELECT count(*)::int FROM activities WHERE id = $3) AS activities,
         (SELECT count(*)::int FROM trip_days WHERE id = $4) AS days,
         (SELECT count(*)::int FROM places WHERE id = $5) AS places,
         (SELECT count(*)::int FROM trips WHERE id = $6 AND deleted_at IS NULL) AS trips`,
      [otherCheckin.id, otherCheckin.photoId, activity.rows[0].id, dayId, placeId, sharedTrip.id],
    );
    assert.deepEqual(retained.rows[0], {
      other_checkin_deleted: null,
      other_photo_deleted: null,
      activities: 1,
      days: 1,
      places: 1,
      trips: 1,
    });
    const displays = await pool.query(
      'SELECT actor_display FROM audit_events WHERE actor_user_id = $1',
      [target.user.id],
    );
    assert.ok(displays.rows.length >= 5);
    for (const row of displays.rows) {
      assert.deepEqual(row.actor_display, { nickname: '已注销用户', avatarUrl: null });
    }
    assert.equal(
      (
        await pool.query(
          `SELECT count(*)::int AS count FROM audit_events
        WHERE actor_user_id = $1 AND action = 'cancel' AND object_type = 'account'`,
          [target.user.id],
        )
      ).rows[0].count,
      1,
    );

    const list = await request(owner.accessToken, 'GET', `/trips/${sharedTrip.id}/checkins`);
    assert.equal(list.statusCode, 200);
    assert.deepEqual(
      list.json().data.map((item: { id: string }) => item.id),
      [otherCheckin.id],
    );
    assert.equal(list.json().data[0].companions[0].nickname, '已注销用户');
    const history = await request(owner.accessToken, 'GET', `/trips/${sharedTrip.id}/history`);
    const memberList = await request(owner.accessToken, 'GET', `/trips/${sharedTrip.id}/members`);
    const trash = await request(owner.accessToken, 'GET', `/trips/${sharedTrip.id}/trash`);
    for (const result of [list, history, memberList, trash]) {
      assert.equal(result.statusCode, 200, result.body);
      assert.equal(result.body.includes('原始敏感昵称'), false);
      assert.equal(result.body.includes('private-avatar'), false);
      assert.equal(result.body.includes('openid'), false);
      assert.equal(result.body.includes('object_key'), false);
    }
    assert.equal(
      history
        .json()
        .data.every(
          (event: { actor?: { nickname?: string } }) => event.actor?.nickname !== '原始敏感昵称',
        ),
      true,
    );
    assert.equal(
      memberList.json().data.some((item: { userId: string }) => item.userId === target.user.id),
      false,
    );
    const trashTarget = trash
      .json()
      .data.find((item: { objectId: string }) => item.objectId === published.id);
    assert.equal(trashTarget.deletedBy.nickname, '已注销用户');

    for (const token of [target.accessToken, rotated.accessToken]) {
      const denied = await request(token, 'GET', '/me');
      assert.equal(denied.statusCode, 403);
      assert.equal(denied.json().error.code, 'ACCOUNT_CANCELLED');
    }
    await assert.rejects(auth.refresh(rotated.refreshToken), (error: unknown) => {
      assert.ok(error instanceof AuthError);
      assert.equal(error.statusCode, 401);
      return true;
    });
    const sameWechat = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { code: 'code:cancel-target' },
    });
    assert.equal(sameWechat.statusCode, 403);
    assert.equal(sameWechat.json().error.code, 'ACCOUNT_CANCELLED');
    assert.equal((await request(other.accessToken, 'GET', '/me')).statusCode, 200);
    assert.equal(
      (await request(owner.accessToken, 'GET', `/trips/${sharedTrip.id}`)).statusCode,
      200,
    );
  });

  it('全部旧 access/refresh/幂等键失败，其他用户会话和资料更新历史规则不受影响', async () => {
    const originalAudit = await pool.query<{ actor_display: unknown }>(
      `SELECT actor_display FROM audit_events
       WHERE actor_user_id = $1 AND action = 'create' AND object_type = 'trip' LIMIT 1`,
      [owner.user.id],
    );
    const updated = await request(owner.accessToken, 'PATCH', '/me', {
      nickname: '更新后的所有者',
    });
    assert.equal(updated.statusCode, 200);
    const unchangedAudit = await pool.query<{ actor_display: unknown }>(
      `SELECT actor_display FROM audit_events
       WHERE actor_user_id = $1 AND action = 'create' AND object_type = 'trip' LIMIT 1`,
      [owner.user.id],
    );
    assert.deepEqual(unchangedAudit.rows[0].actor_display, originalAudit.rows[0].actor_display);

    const key = 'cancel-old-idempotency-key';
    const input = {
      tripDayId: dayId,
      type: 'attraction',
      title: '注销前幂等打卡',
      placeId,
      occurredOn: '2027-01-01',
      occurredTimeLocal: '12:00',
      occurredTimezone: 'Asia/Shanghai',
    };
    const created = await request(
      target.accessToken,
      'POST',
      `/trips/${sharedTrip.id}/checkins`,
      input,
      { 'Idempotency-Key': key },
    );
    assert.equal(created.statusCode, 201, created.body);
    const secondLogin = await auth.login('code:cancel-target', {});
    const cancelled = await request(secondLogin.accessToken, 'POST', '/me/cancel', {
      confirmation: '注销账号',
    });
    assert.equal(cancelled.statusCode, 204, cancelled.body);
    const replay = await request(
      secondLogin.accessToken,
      'POST',
      `/trips/${sharedTrip.id}/checkins`,
      input,
      { 'Idempotency-Key': key },
    );
    assert.equal(replay.statusCode, 403);
    assert.equal(replay.json().error.code, 'ACCOUNT_CANCELLED');
    await assert.rejects(auth.refresh(target.refreshToken));
    await assert.rejects(auth.refresh(secondLogin.refreshToken));
    assert.equal((await request(owner.accessToken, 'GET', '/me')).statusCode, 200);
    assert.equal((await request(other.accessToken, 'GET', '/me')).statusCode, 200);
    const targetRows = await pool.query(
      'SELECT count(*)::int AS count FROM checkins WHERE created_by = $1 AND deleted_at IS NULL',
      [target.user.id],
    );
    assert.equal(targetRows.rows[0].count, 0);
  });

  it('打卡、照片、成员、申请、用户、会话、匿名化和账号审计失败均整体回滚', async (t) => {
    const stages = [
      'checkins',
      'checkin_photos',
      'memberships',
      'invitations',
      'users',
      'sessions',
      'audit_update',
      'audit_insert',
    ] as const;
    for (const stage of stages) {
      await t.test(stage, async () => {
        await reset();
        owner = await auth.login('code:cancel-owner', { nickname: '所有者' });
        target = await auth.login('code:cancel-target', { nickname: '回滚昵称' });
        other = await auth.login('code:cancel-other', { nickname: '同伴' });
        sharedTrip = await trips.createTrip(owner.user.id, tripInput('回滚共同旅行'));
        await pool.query(
          `INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`,
          [sharedTrip.id, target.user.id],
        );
        dayId = (
          await pool.query<{ id: string }>('SELECT id FROM trip_days WHERE trip_id = $1 LIMIT 1', [
            sharedTrip.id,
          ])
        ).rows[0].id;
        placeId = (
          await pool.query<{ id: string }>(
            `INSERT INTO places (trip_id, source, name, coordinate_system, location)
             VALUES ($1, 'manual', '共享地点', 'WGS84', ST_GeogFromText('POINT(120 30)')) RETURNING id`,
            [sharedTrip.id],
          )
        ).rows[0].id;
        const personal = await addCheckin(target.user.id, 'published');
        await pool.query(
          `INSERT INTO invitations (trip_id, token_hash, inviter_user_id, applicant_user_id, expires_at)
           VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
          [sharedTrip.id, hashToken(randomUUID()), owner.user.id, target.user.id],
        );
        await pool.query(
          "CREATE FUNCTION cancel_failure_stage() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'forced cancellation failure'; END; $$ LANGUAGE plpgsql",
        );
        if (stage === 'audit_update') {
          await pool.query(`CREATE TRIGGER cancel_failure_stage BEFORE UPDATE ON audit_events
            FOR EACH ROW WHEN (OLD.actor_user_id = '${target.user.id}'::uuid)
            EXECUTE FUNCTION cancel_failure_stage()`);
        } else if (stage === 'audit_insert') {
          await pool.query(`CREATE TRIGGER cancel_failure_stage BEFORE INSERT ON audit_events
            FOR EACH ROW WHEN (NEW.action = 'cancel') EXECUTE FUNCTION cancel_failure_stage()`);
        } else {
          await pool.query(`CREATE TRIGGER cancel_failure_stage BEFORE UPDATE ON ${stage}
            FOR EACH ROW EXECUTE FUNCTION cancel_failure_stage()`);
        }
        try {
          await assert.rejects(
            accountRepository.cancelAccount(target.user.id, `rollback-${stage}`),
          );
          const rolledBack = await pool.query<{
            user_status: string;
            nickname: string;
            checkin_deleted: Date | null;
            photo_deleted: Date | null;
            member_active: boolean;
            invitation_status: string;
            live_sessions: number;
          }>(
            `SELECT u.status::text AS user_status, u.nickname,
                    c.deleted_at AS checkin_deleted, p.deleted_at AS photo_deleted,
                    m.active AS member_active, i.status::text AS invitation_status,
                    (SELECT count(*)::int FROM sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL) AS live_sessions
             FROM users u
             JOIN checkins c ON c.id = $2
             JOIN checkin_photos p ON p.id = $3
             JOIN memberships m ON m.trip_id = $4 AND m.user_id = u.id
             JOIN invitations i ON i.trip_id = $4 AND i.applicant_user_id = u.id
             WHERE u.id = $1`,
            [target.user.id, personal.id, personal.photoId, sharedTrip.id],
          );
          assert.equal(rolledBack.rows[0].user_status, 'active');
          assert.equal(rolledBack.rows[0].nickname, '回滚昵称');
          assert.equal(rolledBack.rows[0].checkin_deleted, null);
          assert.equal(rolledBack.rows[0].photo_deleted, null);
          assert.equal(rolledBack.rows[0].member_active, true);
          assert.equal(rolledBack.rows[0].invitation_status, 'pending');
          assert.equal(rolledBack.rows[0].live_sessions, 1);
          assert.equal(
            (
              await pool.query(
                `SELECT count(*)::int AS count FROM audit_events WHERE action = 'cancel'`,
              )
            ).rows[0].count,
            0,
          );
        } finally {
          await pool.query(
            `DROP TRIGGER cancel_failure_stage ON ${stage.startsWith('audit') ? 'audit_events' : stage}`,
          );
          await pool.query('DROP FUNCTION cancel_failure_stage()');
        }
      });
    }
  });

  it('并发注销与转让不会留下注销所有者或双所有者', async () => {
    const owned = await trips.createTrip(target.user.id, tripInput('并发转让旅行'));
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      owned.id,
      other.user.id,
    ]);
    const targetMembership = (
      await pool.query<{ id: string }>(
        'SELECT id FROM memberships WHERE trip_id = $1 AND user_id = $2',
        [owned.id, other.user.id],
      )
    ).rows[0].id;
    const [cancelled, transferred] = await Promise.all([
      request(target.accessToken, 'POST', '/me/cancel', { confirmation: '注销账号' }),
      request(target.accessToken, 'POST', `/trips/${owned.id}/owner-transfer`, {
        membershipId: targetMembership,
      }),
    ]);
    assert.equal(transferred.statusCode, 204, transferred.body);
    assert.ok([204, 409].includes(cancelled.statusCode), cancelled.body);
    const state = await pool.query<{
      owners: number;
      owner_id: string;
      cancelled_owners: number;
    }>(
      `SELECT count(*) FILTER (WHERE m.active AND m.role = 'owner')::int AS owners,
              max(CASE WHEN m.active AND m.role = 'owner' THEN m.user_id::text END) AS owner_id,
              (SELECT count(*)::int FROM users u JOIN memberships om ON om.user_id = u.id
               WHERE om.trip_id = $1 AND om.active AND om.role = 'owner' AND u.status = 'cancelled') AS cancelled_owners
       FROM memberships m WHERE m.trip_id = $1`,
      [owned.id],
    );
    assert.equal(state.rows[0].owners, 1);
    assert.equal(state.rows[0].owner_id, other.user.id);
    assert.equal(state.rows[0].cancelled_owners, 0);
  });

  it('并发注销与审批不会留下有效成员或有效待审批申请', async () => {
    const invitation = await pool.query<{ id: string }>(
      `INSERT INTO invitations (trip_id, token_hash, inviter_user_id, applicant_user_id, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 day') RETURNING id`,
      [sharedTrip.id, hashToken(randomUUID()), owner.user.id, target.user.id],
    );
    const [cancelled, approved] = await Promise.all([
      request(target.accessToken, 'POST', '/me/cancel', { confirmation: '注销账号' }),
      request(owner.accessToken, 'POST', `/invitations/${invitation.rows[0].id}/respond`, {
        decision: 'approved',
      }),
    ]);
    assert.equal(cancelled.statusCode, 204, cancelled.body);
    assert.ok([200, 409].includes(approved.statusCode), approved.body);
    const state = await pool.query(
      `SELECT i.status::text AS invitation_status,
              (SELECT count(*)::int FROM memberships m
               WHERE m.trip_id = $1 AND m.user_id = $2 AND m.active) AS active_members,
              (SELECT status::text FROM users WHERE id = $2) AS user_status
       FROM invitations i WHERE i.id = $3`,
      [sharedTrip.id, target.user.id, invitation.rows[0].id],
    );
    assert.equal(state.rows[0].user_status, 'cancelled');
    assert.equal(state.rows[0].active_members, 0);
    assert.ok(['approved', 'revoked'].includes(state.rows[0].invitation_status));
  });

  it('并发注销与新建旅行由用户锁串行化，不绕过执行时所有权复核', async () => {
    const [created, cancelled] = await Promise.all([
      request(target.accessToken, 'POST', '/trips', tripInput('并发新建旅行')),
      request(target.accessToken, 'POST', '/me/cancel', { confirmation: '注销账号' }),
    ]);
    if (created.statusCode === 201) {
      assert.equal(cancelled.statusCode, 409, cancelled.body);
      const state = await pool.query(
        `SELECT t.deleted_at, u.status::text, m.role::text, m.active
         FROM trips t JOIN memberships m ON m.trip_id = t.id JOIN users u ON u.id = m.user_id
         WHERE t.id = $1 AND m.user_id = $2`,
        [created.json().id, target.user.id],
      );
      assert.deepEqual(state.rows[0], {
        deleted_at: null,
        status: 'active',
        role: 'owner',
        active: true,
      });
    } else {
      assert.equal(created.statusCode, 403, created.body);
      assert.equal(created.json().error.code, 'ACCOUNT_CANCELLED');
      assert.equal(cancelled.statusCode, 204, cancelled.body);
      assert.equal(
        (
          await pool.query('SELECT count(*)::int AS count FROM trips WHERE created_by = $1', [
            target.user.id,
          ])
        ).rows[0].count,
        0,
      );
    }
  });

  it('并发注销与打卡创建及重复注销收敛，旧幂等响应不可复活', async () => {
    const input = {
      tripDayId: dayId,
      type: 'attraction',
      title: '并发创建打卡',
      placeId,
      occurredOn: '2027-01-01',
      occurredTimeLocal: '12:00',
      occurredTimezone: 'Asia/Shanghai',
    };
    const [created, cancelled] = await Promise.all([
      request(target.accessToken, 'POST', `/trips/${sharedTrip.id}/checkins`, input, {
        'Idempotency-Key': 'concurrent-cancel-checkin',
      }),
      request(target.accessToken, 'POST', '/me/cancel', { confirmation: '注销账号' }),
    ]);
    assert.equal(cancelled.statusCode, 204, cancelled.body);
    assert.ok([201, 403].includes(created.statusCode), created.body);
    assert.equal(
      (
        await pool.query(
          'SELECT count(*)::int AS count FROM checkins WHERE created_by = $1 AND deleted_at IS NULL',
          [target.user.id],
        )
      ).rows[0].count,
      0,
    );
    const [repeatA, repeatB] = await Promise.all([
      request(target.accessToken, 'POST', '/me/cancel', { confirmation: '注销账号' }),
      request(target.accessToken, 'POST', '/me/cancel', { confirmation: '注销账号' }),
    ]);
    assert.deepEqual([repeatA.statusCode, repeatB.statusCode], [403, 403]);
    assert.equal(
      (await pool.query(`SELECT count(*)::int AS count FROM audit_events WHERE action = 'cancel'`))
        .rows[0].count,
      1,
    );
  });

  it('注销照片复用 W6 到期清理，存储失败保留数据库且重试后收敛', async () => {
    const personal = await addCheckin(target.user.id, 'published');
    const retained = await addCheckin(other.user.id, 'published');
    const objectKey = (
      await pool.query<{ object_key: string }>(
        'SELECT object_key FROM checkin_photos WHERE id = $1',
        [personal.photoId],
      )
    ).rows[0].object_key;
    const cancelled = await request(target.accessToken, 'POST', '/me/cancel', {
      confirmation: '注销账号',
    });
    assert.equal(cancelled.statusCode, 204, cancelled.body);
    await pool.query(
      "UPDATE checkins SET purge_after = now() - interval '1 second' WHERE id = $1",
      [personal.id],
    );
    await pool.query(
      "UPDATE checkin_photos SET purge_after = now() - interval '1 second' WHERE id = $1",
      [personal.photoId],
    );
    const storage = new RetryStorage();
    storage.failures = 1;
    const cleanup = new CleanupService(new PostgresCleanupRepository(pool), storage, {
      retryBaseSeconds: 0,
      retryMaxSeconds: 1,
    });
    const failed = await cleanup.run({ trigger: 'manual', batchSize: 10, maxBatches: 1 });
    assert.equal(failed.status, 'completed_with_errors');
    assert.equal(
      (await pool.query('SELECT count(*)::int AS count FROM checkins WHERE id = $1', [personal.id]))
        .rows[0].count,
      1,
    );
    const completed = await cleanup.run({ trigger: 'manual', batchSize: 10, maxBatches: 2 });
    assert.equal(completed.status, 'completed');
    assert.equal(
      (await pool.query('SELECT count(*)::int AS count FROM checkins WHERE id = $1', [personal.id]))
        .rows[0].count,
      0,
    );
    assert.equal(
      (await pool.query('SELECT deleted_at FROM checkins WHERE id = $1', [retained.id])).rows[0]
        .deleted_at,
      null,
    );
    assert.deepEqual(storage.removed, [objectKey, objectKey]);
    assert.equal(
      (await pool.query('SELECT count(*)::int AS count FROM places WHERE id = $1', [placeId]))
        .rows[0].count,
      1,
    );
  });
});
