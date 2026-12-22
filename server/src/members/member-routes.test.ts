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
import { MemberService } from './member-service.js';
import { PostgresMemberRepository } from './postgres-member-repository.js';
import { hashInvitationToken } from './token.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('邀请审批与成员权限', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 12 });
  const users = new PostgresUserRepository(pool);
  const tripService = new TripService(new PostgresTripRepository(pool));
  const memberService = new MemberService(new PostgresMemberRepository(pool));
  const authenticatedUsers = new Map<string, AuthUser>();
  let app: FastifyInstance;
  let owner: AuthUser;
  let applicant: AuthUser;
  let other: AuthUser;
  let trip: Trip;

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
    });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'member-owner', nickname: '所有者' });
    applicant = await users.findOrCreateWechatUser({
      openid: 'member-applicant',
      nickname: '申请者',
    });
    other = await users.findOrCreateWechatUser({ openid: 'member-other', nickname: '旁观者' });
    authenticatedUsers.clear();
    authenticatedUsers.set('owner-token', owner);
    authenticatedUsers.set('applicant-token', applicant);
    authenticatedUsers.set('other-token', other);
    trip = await tripService.createTrip(owner.id, {
      name: '私密旅行名称',
      destinationName: '秘密目的地',
      startDate: '2027-01-01',
      endDate: '2027-01-03',
    });
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await app.close();
    await pool.end();
  });

  function request(
    token: string | null,
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    payload?: unknown,
  ) {
    return app.inject({
      method,
      url,
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
      payload: payload as Record<string, unknown> | undefined,
    });
  }

  async function createInvitation(token = 'owner-token') {
    return request(token, 'POST', `/trips/${trip.id}/invitations`);
  }

  async function addMember(user: AuthUser, role: 'owner' | 'member' = 'member') {
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, $3)`, [
      trip.id,
      user.id,
      role,
    ]);
  }

  it('仅所有者可创建，数据库只保存哈希且创建响应字段白名单化', async () => {
    const created = await createInvitation();
    assert.equal(created.statusCode, 201, created.body);
    const body = created.json<{ id: string; token: string; status: string; expiresAt: string }>();
    assert.deepEqual(Object.keys(body).sort(), ['expiresAt', 'id', 'status', 'token']);
    assert.equal(body.status, 'pending');
    assert.match(body.token, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(Date.parse(body.expiresAt) > Date.now());
    const stored = await pool.query<{ token_hash: string; raw: string }>(
      `SELECT token_hash, invitations::text AS raw FROM invitations WHERE id = $1`,
      [body.id],
    );
    assert.equal(stored.rows[0].token_hash, hashInvitationToken(body.token));
    assert.equal(stored.rows[0].raw.includes(body.token), false);

    const unauthenticated = await createInvitation('');
    assert.equal(unauthenticated.statusCode, 401);
    const outsider = await createInvitation('other-token');
    assert.equal(outsider.statusCode, 404);
    await addMember(other);
    const ordinaryMember = await createInvitation('other-token');
    assert.equal(ordinaryMember.statusCode, 403);
    assert.equal(JSON.stringify(ordinaryMember.json()).includes('私密旅行名称'), false);
  });

  it('申请可幂等复用且不泄露旅行，待审批列表仅所有者可见', async () => {
    const invitation = (await createInvitation()).json<{ token: string }>();
    const applied = await request('applicant-token', 'POST', '/invitations/apply', {
      token: invitation.token,
    });
    assert.equal(applied.statusCode, 201, applied.body);
    const application = applied.json<{ id: string; status: string; expiresAt: string }>();
    assert.deepEqual(Object.keys(application).sort(), ['expiresAt', 'id', 'status']);
    assert.equal(application.status, 'pending');
    assert.equal(applied.body.includes('私密旅行名称'), false);
    assert.equal(applied.body.includes('秘密目的地'), false);

    const repeated = await request('applicant-token', 'POST', '/invitations/apply', {
      token: invitation.token,
    });
    assert.equal(repeated.statusCode, 201);
    assert.equal(repeated.json().id, application.id);
    const stolen = await request('other-token', 'POST', '/invitations/apply', {
      token: invitation.token,
    });
    assert.equal(stolen.statusCode, 409);
    assert.equal(stolen.json().error.code, 'INVITATION_USED');

    const hidden = await request('applicant-token', 'GET', `/trips/${trip.id}/days`);
    assert.equal(hidden.statusCode, 404);
    const pending = await request(
      'owner-token',
      'GET',
      `/trips/${trip.id}/invitations?status=pending`,
    );
    assert.equal(pending.statusCode, 200, pending.body);
    assert.equal(pending.json().data.length, 1);
    assert.equal(pending.json().data[0].applicant.nickname, '申请者');
    assert.equal(pending.body.includes(invitation.token), false);
    assert.equal(pending.body.includes('tokenHash'), false);
    assert.equal(
      (await request('other-token', 'GET', `/trips/${trip.id}/invitations`)).statusCode,
      404,
    );
    await addMember(other);
    assert.equal(
      (await request('other-token', 'GET', `/trips/${trip.id}/invitations`)).statusCode,
      403,
    );
  });

  it('过期、撤销和已使用邀请均不可再申请', async () => {
    const expired = (await createInvitation()).json<{ id: string; token: string }>();
    await pool.query(
      `UPDATE invitations SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [expired.id],
    );
    const expiredResponse = await request('applicant-token', 'POST', '/invitations/apply', {
      token: expired.token,
    });
    assert.equal(expiredResponse.statusCode, 409);
    assert.equal(expiredResponse.json().error.code, 'INVITATION_EXPIRED');

    const revoked = (await createInvitation()).json<{ id: string; token: string }>();
    assert.equal(
      (await request('owner-token', 'POST', `/invitations/${revoked.id}/revoke`)).statusCode,
      200,
    );
    const revokedResponse = await request('applicant-token', 'POST', '/invitations/apply', {
      token: revoked.token,
    });
    assert.equal(revokedResponse.statusCode, 409);
    assert.equal(revokedResponse.json().error.code, 'INVITATION_USED');
  });

  it('批准原子创建成员和审计，拒绝与重复审批不产生成员', async () => {
    const invitation = (await createInvitation()).json<{ id: string; token: string }>();
    await request('applicant-token', 'POST', '/invitations/apply', { token: invitation.token });
    assert.equal(
      (
        await request('other-token', 'POST', `/invitations/${invitation.id}/respond`, {
          decision: 'approved',
        })
      ).statusCode,
      404,
    );
    const approved = await request('owner-token', 'POST', `/invitations/${invitation.id}/respond`, {
      decision: 'approved',
    });
    assert.equal(approved.statusCode, 200, approved.body);
    assert.deepEqual(approved.json(), { id: invitation.id, status: 'approved' });
    const members = await request('applicant-token', 'GET', `/trips/${trip.id}/members`);
    assert.equal(members.statusCode, 200, members.body);
    assert.deepEqual(
      members.json().data.map((member: { role: string }) => member.role),
      ['owner', 'member'],
    );
    assert.equal(
      (await request('applicant-token', 'GET', `/trips/${trip.id}/days`)).statusCode,
      200,
    );
    const audits = await pool.query(
      `SELECT action, object_type::text, after FROM audit_events WHERE trip_id = $1 ORDER BY id`,
      [trip.id],
    );
    assert.deepEqual(
      audits.rows.map((row: { action: string }) => row.action),
      ['create', 'add_member', 'approve'],
    );
    assert.equal(JSON.stringify(audits.rows).includes(invitation.token), false);
    assert.equal(
      (
        await request('owner-token', 'POST', `/invitations/${invitation.id}/respond`, {
          decision: 'approved',
        })
      ).statusCode,
      409,
    );

    const rejected = (await createInvitation()).json<{ id: string; token: string }>();
    await request('other-token', 'POST', '/invitations/apply', { token: rejected.token });
    assert.equal(
      (
        await request('owner-token', 'POST', `/invitations/${rejected.id}/respond`, {
          decision: 'rejected',
        })
      ).statusCode,
      200,
    );
    const otherMembership = await pool.query(
      `SELECT 1 FROM memberships WHERE trip_id = $1 AND user_id = $2 AND active`,
      [trip.id, other.id],
    );
    assert.equal(otherMembership.rowCount, 0);
  });

  it('并发批准由旅行行锁保证最多 6 人，失败申请不产生半条成员', async () => {
    const extraUsers: AuthUser[] = [];
    for (let index = 0; index < 6; index += 1) {
      const user = await users.findOrCreateWechatUser({ openid: `capacity-${index}` });
      authenticatedUsers.set(`capacity-token-${index}`, user);
      extraUsers.push(user);
    }
    for (const user of extraUsers.slice(0, 4)) await addMember(user);
    const applications = await Promise.all(
      extraUsers.slice(4).map(async (user, index) => {
        const invitation = (await createInvitation()).json<{ id: string; token: string }>();
        const applied = await request(`capacity-token-${index + 4}`, 'POST', '/invitations/apply', {
          token: invitation.token,
        });
        assert.equal(applied.statusCode, 201, applied.body);
        return invitation.id;
      }),
    );
    const responses = await Promise.all(
      applications.map((id) =>
        request('owner-token', 'POST', `/invitations/${id}/respond`, { decision: 'approved' }),
      ),
    );
    assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 409]);
    const conflict = responses.find((response) => response.statusCode === 409);
    assert.equal(conflict?.json().error.code, 'TRIP_MEMBER_LIMIT');
    const state = await pool.query<{ members: number; approved: number }>(
      `SELECT (SELECT count(*)::int FROM memberships WHERE trip_id = $1 AND active) AS members,
              (SELECT count(*)::int FROM invitations WHERE trip_id = $1 AND status = 'approved') AS approved`,
      [trip.id],
    );
    assert.deepEqual(state.rows[0], { members: 6, approved: 1 });
    assert.equal((await createInvitation()).json().error.code, 'TRIP_MEMBER_LIMIT');
  });

  it('审计失败时成员创建和审批状态全部回滚', async () => {
    const invitation = (await createInvitation()).json<{ id: string; token: string }>();
    await request('applicant-token', 'POST', '/invitations/apply', { token: invitation.token });
    await pool.query(`
      CREATE FUNCTION reject_member_audit_test() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'add_member' THEN RAISE EXCEPTION 'forced member audit failure'; END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER reject_member_audit_test_trigger BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION reject_member_audit_test();
    `);
    try {
      const failed = await request('owner-token', 'POST', `/invitations/${invitation.id}/respond`, {
        decision: 'approved',
      });
      assert.equal(failed.statusCode, 500, failed.body);
      const state = await pool.query<{ members: number; status: string }>(
        `SELECT (SELECT count(*)::int FROM memberships WHERE trip_id = $1 AND active) AS members,
                (SELECT status::text FROM invitations WHERE id = $2) AS status`,
        [trip.id, invitation.id],
      );
      assert.deepEqual(state.rows[0], { members: 1, status: 'pending' });
    } finally {
      await pool.query('DROP TRIGGER reject_member_audit_test_trigger ON audit_events');
      await pool.query('DROP FUNCTION reject_member_audit_test()');
    }
  });

  it('仅所有者可移除普通成员，权限立即失效且历史内容和审计保留', async () => {
    await addMember(applicant);
    const members = (await request('owner-token', 'GET', `/trips/${trip.id}/members`)).json<{
      data: { id: string; role: string }[];
    }>();
    const ownerMembership = members.data.find((member) => member.role === 'owner')!;
    const applicantMembership = members.data.find((member) => member.role === 'member')!;
    assert.equal(
      (
        await request(
          'other-token',
          'DELETE',
          `/trips/${trip.id}/members/${applicantMembership.id}`,
        )
      ).statusCode,
      404,
    );
    assert.equal(
      (await request('owner-token', 'DELETE', `/trips/${trip.id}/members/${ownerMembership.id}`))
        .statusCode,
      403,
    );
    assert.equal(
      (
        await request(
          'applicant-token',
          'DELETE',
          `/trips/${trip.id}/members/${ownerMembership.id}`,
        )
      ).statusCode,
      403,
    );
    const day = await pool.query<{ id: string }>(
      `SELECT id FROM trip_days WHERE trip_id = $1 LIMIT 1`,
      [trip.id],
    );
    const activity = await pool.query<{ id: string }>(
      `INSERT INTO activities (trip_id, trip_day_id, title, sort_order, created_by)
       VALUES ($1, $2, '成员创建的历史活动', 0, $3) RETURNING id`,
      [trip.id, day.rows[0].id, applicant.id],
    );
    const removed = await request(
      'owner-token',
      'DELETE',
      `/trips/${trip.id}/members/${applicantMembership.id}`,
    );
    assert.equal(removed.statusCode, 204, removed.body);
    assert.equal((await request('applicant-token', 'GET', `/trips/${trip.id}`)).statusCode, 404);
    assert.equal(
      (await request('applicant-token', 'GET', `/trips/${trip.id}/days`)).statusCode,
      404,
    );
    assert.equal(
      (await request('applicant-token', 'GET', `/trips/${trip.id}/members`)).statusCode,
      404,
    );
    const retained = await pool.query(
      `SELECT (SELECT count(*)::int FROM activities WHERE id = $1) AS activity,
              (SELECT count(*)::int FROM audit_events WHERE action = 'remove_member' AND object_id = $2) AS audit`,
      [activity.rows[0].id, applicantMembership.id],
    );
    assert.deepEqual(retained.rows[0], { activity: 1, audit: 1 });
  });
});
