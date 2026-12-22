import 'dotenv/config';

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import pg from 'pg';

import { PostgresUserRepository } from '../auth/postgres-user-repository.js';
import type { AuthUser } from '../auth/types.js';
import { PostgresTripRepository } from './postgres-trip-repository.js';
import { TripService } from './trip-service.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('PostgreSQL 创建旅行事务', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 2 });
  const users = new PostgresUserRepository(pool);
  const repository = new PostgresTripRepository(pool);
  const service = new TripService(
    repository,
    'Asia/Shanghai',
    () => new Date('2026-12-20T04:00:00.000Z'),
  );
  let owner: AuthUser;

  before(async () => {
    await pool.query('SELECT 1');
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({
      openid: 'trip-owner-openid',
      nickname: '创建时昵称',
      avatarUrl: 'https://example.test/create-avatar.png',
    });
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await pool.end();
  });

  it('同事务创建旅行、唯一所有者和完整逐日行程', async () => {
    const trip = await service.createTrip(
      owner.id,
      {
        name: '  闰日旅行  ',
        destinationName: ' 杭州 ',
        startDate: '2024-02-28',
        endDate: '2024-03-01',
      },
      'trip-create-request',
    );

    assert.equal(trip.name, '闰日旅行');
    assert.equal(trip.destinationName, '杭州');
    assert.equal(trip.createdBy, owner.id);
    assert.equal(trip.version, 1);
    assert.equal(trip.status, 'completed');
    assert.equal(trip.archivedAt, null);

    const memberships = await pool.query(
      `SELECT user_id, role::text, active FROM memberships WHERE trip_id = $1`,
      [trip.id],
    );
    assert.equal(memberships.rowCount, 1);
    assert.equal(memberships.rows[0].user_id, owner.id);
    assert.equal(memberships.rows[0].role, 'owner');
    assert.equal(memberships.rows[0].active, true);

    const days = await pool.query<{ trip_date: string }>(
      'SELECT trip_date::text AS trip_date FROM trip_days WHERE trip_id = $1 ORDER BY trip_date',
      [trip.id],
    );
    assert.deepEqual(
      days.rows.map((day) => day.trip_date),
      ['2024-02-28', '2024-02-29', '2024-03-01'],
    );
    const owners = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM memberships
       WHERE trip_id = $1 AND active AND role = 'owner'`,
      [trip.id],
    );
    assert.equal(owners.rows[0].count, 1);
    const audits = await pool.query<{
      action: string;
      object_type: string;
      object_id: string;
      before: unknown;
      after: Record<string, unknown>;
      actor_display: { nickname: string; avatarUrl: string };
      request_id: string;
    }>(
      `SELECT action, object_type::text, object_id, before, after, actor_display, request_id
       FROM audit_events WHERE trip_id = $1`,
      [trip.id],
    );
    assert.equal(audits.rowCount, 1);
    assert.equal(audits.rows[0].action, 'create');
    assert.equal(audits.rows[0].object_type, 'trip');
    assert.equal(audits.rows[0].object_id, trip.id);
    assert.equal(audits.rows[0].before, null);
    assert.equal(audits.rows[0].after.name, '闰日旅行');
    assert.equal(audits.rows[0].after.destinationName, '杭州');
    assert.equal(audits.rows[0].after.version, 1);
    assert.deepEqual(audits.rows[0].actor_display, {
      nickname: '创建时昵称',
      avatarUrl: 'https://example.test/create-avatar.png',
    });
    assert.equal(audits.rows[0].request_id, 'trip-create-request');
  });

  it('创建审计写入失败时，旅行、成员和行程日一起回滚', async () => {
    await pool.query(`
      CREATE FUNCTION reject_test_trip_create_audit() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'forced trip create audit failure';
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER reject_test_trip_create_audit_trigger
      BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION reject_test_trip_create_audit();
    `);
    try {
      await assert.rejects(
        service.createTrip(owner.id, {
          name: '审计失败不应残留',
          destinationName: '杭州',
          startDate: '2026-12-20',
          endDate: '2026-12-22',
        }),
        /forced trip create audit failure/,
      );
      for (const table of ['trips', 'memberships', 'trip_days', 'audit_events']) {
        const result = await pool.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM ${table}`,
        );
        assert.equal(result.rows[0].count, 0, `${table} 不应残留数据`);
      }
    } finally {
      await pool.query('DROP TRIGGER reject_test_trip_create_audit_trigger ON audit_events');
      await pool.query('DROP FUNCTION reject_test_trip_create_audit()');
    }
  });

  it('行程日写入失败时，旅行和所有者关系一起回滚', async () => {
    await pool.query(`
      CREATE FUNCTION reject_test_trip_day() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'forced trip day failure';
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER reject_test_trip_day_trigger
      BEFORE INSERT ON trip_days
      FOR EACH ROW EXECUTE FUNCTION reject_test_trip_day();
    `);
    try {
      await assert.rejects(
        service.createTrip(owner.id, {
          name: '不应残留',
          destinationName: '杭州',
          startDate: '2026-12-20',
          endDate: '2026-12-22',
        }),
        /forced trip day failure/,
      );
      for (const table of ['trips', 'memberships', 'trip_days']) {
        const result = await pool.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM ${table}`,
        );
        assert.equal(result.rows[0].count, 0, `${table} 不应残留数据`);
      }
    } finally {
      await pool.query('DROP TRIGGER reject_test_trip_day_trigger ON trip_days');
      await pool.query('DROP FUNCTION reject_test_trip_day()');
    }
  });
});
