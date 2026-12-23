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
import { HistoryService } from '../history/history-service.js';
import { PostgresHistoryRepository } from '../history/postgres-history-repository.js';
import { PostgresTripRepository } from '../trips/postgres-trip-repository.js';
import { TripService } from '../trips/trip-service.js';
import type { Trip } from '../trips/types.js';
import { MemberService } from './member-service.js';
import { PostgresMemberRepository } from './postgres-member-repository.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('成员退出与所有权转让', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 16 });
  const users = new PostgresUserRepository(pool);
  const tripService = new TripService(new PostgresTripRepository(pool));
  const memberService = new MemberService(new PostgresMemberRepository(pool));
  const authenticatedUsers = new Map<string, AuthUser>();
  let app: FastifyInstance;
  let owner: AuthUser;
  let member: AuthUser;
  let other: AuthUser;
  let pending: AuthUser;
  let cancelled: AuthUser;
  let trip: Trip;
  let ownerMembershipId: string;
  let memberMembershipId: string;

  before(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }), {
      authenticator: {
        async authenticate(token) {
          const user = authenticatedUsers.get(token);
          if (!user) throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
          return {
            sessionId: '197c8ed0-e12c-4df5-8f1d-9212c1c82818',
            familyId: '49eaa5cb-2a7f-4b28-a554-f66c660cf915',
            user,
          };
        },
      },
      tripService,
      memberService,
      historyService: new HistoryService(new PostgresHistoryRepository(pool)),
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'lifecycle-owner', nickname: '旧所有者' });
    member = await users.findOrCreateWechatUser({
      openid: 'lifecycle-member',
      nickname: '普通成员',
    });
    other = await users.findOrCreateWechatUser({ openid: 'lifecycle-other', nickname: '其他用户' });
    pending = await users.findOrCreateWechatUser({
      openid: 'lifecycle-pending',
      nickname: '待审批',
    });
    cancelled = await users.findOrCreateWechatUser({
      openid: 'lifecycle-cancelled',
      nickname: '已注销',
    });
    authenticatedUsers.clear();
    for (const [token, user] of [
      ['owner-token', owner],
      ['member-token', member],
      ['other-token', other],
      ['pending-token', pending],
      ['cancelled-token', cancelled],
    ] as const) {
      authenticatedUsers.set(token, user);
    }
    trip = await tripService.createTrip(owner.id, {
      name: '成员生命周期旅行',
      destinationName: '杭州',
      startDate: '2027-01-01',
      endDate: '2027-01-03',
    });
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      trip.id,
      member.id,
    ]);
    const memberships = await pool.query<{ id: string; user_id: string }>(
      'SELECT id, user_id FROM memberships WHERE trip_id = $1',
      [trip.id],
    );
    ownerMembershipId = memberships.rows.find((row) => row.user_id === owner.id)!.id;
    memberMembershipId = memberships.rows.find((row) => row.user_id === member.id)!.id;
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  function request(
    token: string,
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    payload?: unknown,
  ) {
    return app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      payload: payload as Record<string, unknown> | undefined,
    });
  }

  function leave(token = 'member-token') {
    return request(token, 'POST', `/trips/${trip.id}/leave`);
  }

  function transfer(membershipId: string, token = 'owner-token') {
    return request(token, 'POST', `/trips/${trip.id}/owner-transfer`, { membershipId });
  }

  async function auditCount(action: string): Promise<number> {
    const result = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM audit_events WHERE trip_id = $1 AND action = $2',
      [trip.id, action],
    );
    return result.rows[0].count;
  }

  it('普通成员退出保留内容、实时撤销权限且只写一条白名单历史', async () => {
    const day = await pool.query<{ id: string }>(
      'SELECT id FROM trip_days WHERE trip_id = $1 LIMIT 1',
      [trip.id],
    );
    const activity = await pool.query<{ id: string }>(
      `INSERT INTO activities (trip_id, trip_day_id, title, sort_order, created_by)
       VALUES ($1, $2, '退出成员的历史活动', 0, $3) RETURNING id`,
      [trip.id, day.rows[0].id, member.id],
    );
    const response = await leave();
    assert.equal(response.statusCode, 204, response.body);
    const state = await pool.query<{
      active: boolean;
      left_at: Date | null;
      left_by: string | null;
      activity_count: number;
    }>(
      `SELECT m.active, m.left_at, m.left_by,
              (SELECT count(*)::int FROM activities WHERE id = $2) AS activity_count
       FROM memberships m WHERE m.id = $1`,
      [memberMembershipId, activity.rows[0].id],
    );
    assert.equal(state.rows[0].active, false);
    assert.ok(state.rows[0].left_at);
    assert.equal(state.rows[0].left_by, member.id);
    assert.equal(state.rows[0].activity_count, 1);
    for (const path of ['', '/days', '/members', '/history']) {
      const denied = await request('member-token', 'GET', `/trips/${trip.id}${path}`);
      assert.equal(denied.statusCode, 404, path);
    }
    const audit = await pool.query(
      `SELECT actor_user_id, actor_display, object_type::text, object_id, before, after
       FROM audit_events WHERE trip_id = $1 AND action = 'leave'`,
      [trip.id],
    );
    assert.equal(audit.rows.length, 1);
    assert.equal(audit.rows[0].actor_user_id, member.id);
    assert.deepEqual(audit.rows[0].actor_display, { nickname: '普通成员', avatarUrl: null });
    assert.equal(audit.rows[0].object_type, 'membership');
    assert.equal(audit.rows[0].object_id, memberMembershipId);
    assert.deepEqual(audit.rows[0].before, { role: 'member', active: true });
    assert.deepEqual(audit.rows[0].after, { role: 'member', active: false });
    const history = await request('owner-token', 'GET', `/trips/${trip.id}/history`);
    const event = history.json().data.find((item: { action: string }) => item.action === 'leave');
    assert.deepEqual(event.before, { role: 'member', active: true });
    assert.deepEqual(event.after, { role: 'member', active: false });
    assert.equal((await leave()).statusCode, 404);
    assert.equal(await auditCount('leave'), 1);
  });

  it('所有者、待审批和非成员不能退出，所有者得到明确前置错误', async () => {
    const ownerLeave = await leave('owner-token');
    assert.equal(ownerLeave.statusCode, 409);
    assert.equal(ownerLeave.json().error.code, 'OWNER_TRANSFER_REQUIRED');
    for (const token of ['pending-token', 'other-token']) {
      assert.equal((await leave(token)).statusCode, 404);
    }
    const active = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM memberships WHERE trip_id = $1 AND active',
      [trip.id],
    );
    assert.equal(active.rows[0].count, 2);
    assert.equal(await auditCount('leave'), 0);
  });

  it('重复与并发退出由旅行和成员行锁串行化，不产生重复审计', async () => {
    const responses = await Promise.all(Array.from({ length: 8 }, () => leave()));
    assert.deepEqual(
      responses.map((response) => response.statusCode).sort((a, b) => a - b),
      [204, ...Array(7).fill(404)],
    );
    assert.equal(await auditCount('leave'), 1);
    const state = await pool.query(
      'SELECT active, left_at IS NOT NULL AS left FROM memberships WHERE id = $1',
      [memberMembershipId],
    );
    assert.deepEqual(state.rows[0], { active: false, left: true });
  });

  it('退出审计失败时成员状态整体回滚', async () => {
    await pool.query(`
      CREATE FUNCTION reject_leave_audit_test() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'leave' THEN RAISE EXCEPTION 'forced leave audit failure'; END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER reject_leave_audit_test_trigger BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION reject_leave_audit_test();
    `);
    try {
      assert.equal((await leave()).statusCode, 500);
      const state = await pool.query(
        'SELECT active, left_at, left_by FROM memberships WHERE id = $1',
        [memberMembershipId],
      );
      assert.deepEqual(state.rows[0], { active: true, left_at: null, left_by: null });
      assert.equal(await auditCount('leave'), 0);
    } finally {
      await pool.query('DROP TRIGGER reject_leave_audit_test_trigger ON audit_events');
      await pool.query('DROP FUNCTION reject_leave_audit_test()');
    }
  });

  it('所有者原子降级升级，历史含双方快照且旧 token 不能重放旧角色', async () => {
    const response = await transfer(memberMembershipId);
    assert.equal(response.statusCode, 204, response.body);
    const roles = await pool.query<{ id: string; role: string }>(
      `SELECT id, role::text AS role FROM memberships
       WHERE trip_id = $1 AND active ORDER BY role`,
      [trip.id],
    );
    assert.deepEqual(roles.rows, [
      { id: ownerMembershipId, role: 'member' },
      { id: memberMembershipId, role: 'owner' },
    ]);
    const audit = await pool.query(
      `SELECT object_id, before, after FROM audit_events
       WHERE trip_id = $1 AND action = 'transfer_ownership'`,
      [trip.id],
    );
    assert.equal(audit.rows.length, 1);
    assert.equal(audit.rows[0].object_id, memberMembershipId);
    const snapshot = {
      fromMembershipId: ownerMembershipId,
      fromUserId: owner.id,
      toMembershipId: memberMembershipId,
      toUserId: member.id,
      active: true,
    };
    assert.deepEqual(audit.rows[0].before, { ...snapshot, fromRole: 'owner', toRole: 'member' });
    assert.deepEqual(audit.rows[0].after, { ...snapshot, fromRole: 'member', toRole: 'owner' });
    const history = await request('member-token', 'GET', `/trips/${trip.id}/history`);
    const event = history
      .json()
      .data.find((item: { action: string }) => item.action === 'transfer_ownership');
    assert.deepEqual(event.before, audit.rows[0].before);
    assert.deepEqual(event.after, audit.rows[0].after);
    const oldRoleInvite = await request('owner-token', 'POST', `/trips/${trip.id}/invitations`);
    assert.equal(oldRoleInvite.statusCode, 403);
    assert.equal((await transfer(memberMembershipId)).statusCode, 403);
    const newRoleInvite = await request('member-token', 'POST', `/trips/${trip.id}/invitations`);
    assert.equal(newRoleInvite.statusCode, 201, newRoleInvite.body);
    assert.equal((await leave('member-token')).statusCode, 409);
    assert.equal((await leave('owner-token')).statusCode, 204);
  });

  it('拒绝非所有者、所有者自身、非成员、待审批、已退出和注销目标', async () => {
    assert.equal((await transfer(memberMembershipId, 'member-token')).statusCode, 403);
    assert.equal((await transfer(ownerMembershipId)).statusCode, 409);
    assert.equal((await transfer(randomUUID())).statusCode, 404);
    await pool.query(
      `INSERT INTO memberships (trip_id, user_id, role, active, left_at)
       VALUES ($1, $2, 'member', false, now())`,
      [trip.id, other.id],
    );
    const inactive = await pool.query<{ id: string }>(
      'SELECT id FROM memberships WHERE trip_id = $1 AND user_id = $2',
      [trip.id, other.id],
    );
    assert.equal((await transfer(inactive.rows[0].id)).statusCode, 404);
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      trip.id,
      cancelled.id,
    ]);
    const cancelledMembership = await pool.query<{ id: string }>(
      'SELECT id FROM memberships WHERE trip_id = $1 AND user_id = $2',
      [trip.id, cancelled.id],
    );
    await pool.query(`UPDATE users SET status = 'cancelled' WHERE id = $1`, [cancelled.id]);
    const cancelledTarget = await transfer(cancelledMembership.rows[0].id);
    assert.equal(cancelledTarget.statusCode, 409);
    assert.equal(cancelledTarget.json().error.code, 'INVALID_OWNER_TRANSFER_TARGET');
    assert.equal((await leave('pending-token')).statusCode, 404);
    assert.equal(await auditCount('transfer_ownership'), 0);
    const owners = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM memberships
       WHERE trip_id = $1 AND active AND role = 'owner'`,
      [trip.id],
    );
    assert.equal(owners.rows[0].count, 1);
  });

  it('重复与并发转让最多成功一次且始终只有一个有效所有者', async () => {
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => transfer(memberMembershipId)),
    );
    assert.deepEqual(
      responses.map((response) => response.statusCode).sort((a, b) => a - b),
      [204, ...Array(5).fill(403)],
    );
    assert.equal(await auditCount('transfer_ownership'), 1);
    const state = await pool.query<{ owners: number; roles: string[] }>(
      `SELECT count(*) FILTER (WHERE role = 'owner')::int AS owners,
              array_agg(role::text ORDER BY user_id) AS roles
       FROM memberships WHERE trip_id = $1 AND active`,
      [trip.id],
    );
    assert.equal(state.rows[0].owners, 1);
    assert.deepEqual(state.rows[0].roles.sort(), ['member', 'owner']);
    assert.equal((await transfer(memberMembershipId, 'member-token')).statusCode, 409);
    assert.equal(await auditCount('transfer_ownership'), 1);
  });

  it('转让审计失败时双方角色整体回滚', async () => {
    await pool.query(`
      CREATE FUNCTION reject_transfer_audit_test() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'transfer_ownership' THEN RAISE EXCEPTION 'forced transfer audit failure'; END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER reject_transfer_audit_test_trigger BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION reject_transfer_audit_test();
    `);
    try {
      assert.equal((await transfer(memberMembershipId)).statusCode, 500);
      const roles = await pool.query<{ user_id: string; role: string }>(
        `SELECT user_id, role::text AS role FROM memberships
         WHERE trip_id = $1 AND active ORDER BY user_id`,
        [trip.id],
      );
      assert.equal(roles.rows.find((row) => row.user_id === owner.id)?.role, 'owner');
      assert.equal(roles.rows.find((row) => row.user_id === member.id)?.role, 'member');
      assert.equal(await auditCount('transfer_ownership'), 0);
    } finally {
      await pool.query('DROP TRIGGER reject_transfer_audit_test_trigger ON audit_events');
      await pool.query('DROP FUNCTION reject_transfer_audit_test()');
    }
  });

  it('数据库唯一索引拒绝第二个有效所有者，并提供审计操作者匿名化索引', async () => {
    await assert.rejects(
      pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'owner')`, [
        trip.id,
        other.id,
      ]),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, '23505');
        assert.match((error as Error).message, /memberships_active_trip_owner_uq/);
        return true;
      },
    );
    const indexes = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
      [['memberships_active_trip_owner_uq', 'audit_events_actor_user_idx']],
    );
    assert.deepEqual(indexes.rows.map((row) => row.indexname).sort(), [
      'audit_events_actor_user_idx',
      'memberships_active_trip_owner_uq',
    ]);
  });

  it('批准邀请时在事务内锁定并复核活跃用户，注销目标不能成为成员', async () => {
    const invitation = await request('owner-token', 'POST', `/trips/${trip.id}/invitations`);
    const body = invitation.json<{ id: string; token: string }>();
    assert.equal(
      (
        await request('cancelled-token', 'POST', '/invitations/apply', {
          token: body.token,
        })
      ).statusCode,
      201,
    );
    await pool.query(`UPDATE users SET status = 'cancelled' WHERE id = $1`, [cancelled.id]);
    const approved = await request('owner-token', 'POST', `/invitations/${body.id}/respond`, {
      decision: 'approved',
    });
    assert.equal(approved.statusCode, 409);
    assert.equal(approved.json().error.code, 'USER_NOT_ACTIVE');
    const state = await pool.query(
      `SELECT (SELECT count(*)::int FROM memberships WHERE trip_id = $1 AND user_id = $2) AS members,
              (SELECT status::text FROM invitations WHERE id = $3) AS status`,
      [trip.id, cancelled.id, body.id],
    );
    assert.deepEqual(state.rows[0], { members: 0, status: 'pending' });
  });
});
