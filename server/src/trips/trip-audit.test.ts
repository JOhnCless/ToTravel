import 'dotenv/config';

import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import pg from 'pg';

import { PostgresUserRepository } from '../auth/postgres-user-repository.js';
import type { AuthUser } from '../auth/types.js';
import { PostgresTripRepository } from './postgres-trip-repository.js';
import { TripService } from './trip-service.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('旅行写入审计', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 3 });
  const users = new PostgresUserRepository(pool);
  const repository = new PostgresTripRepository(pool);
  const service = new TripService(repository);
  let owner: AuthUser;
  let member: AuthUser;

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'trip-audit-owner', nickname: '所有者' });
    member = await users.findOrCreateWechatUser({ openid: 'trip-audit-member', nickname: '成员' });
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await pool.end();
  });

  async function createTrip() {
    return service.createTrip(
      owner.id,
      {
        name: '原始旅行',
        destinationName: '杭州',
        startDate: '2026-12-20',
        endDate: '2026-12-21',
      },
      'trip-create-request',
    );
  }

  it('创建、更新、归档、取消归档和删除均记录白名单摘要、快照与 requestId', async () => {
    const trip = await createTrip();
    await pool.query(`INSERT INTO memberships (trip_id, user_id, role) VALUES ($1, $2, 'member')`, [
      trip.id,
      member.id,
    ]);
    const updated = await service.updateTrip(
      member.id,
      trip.id,
      {
        name: '更新后的旅行',
        version: 1,
      },
      'trip-update-request',
    );
    assert.equal(updated.version, 2);
    await service.setArchived(owner.id, trip.id, true, 2, 'trip-archive-request');
    await service.setArchived(owner.id, trip.id, false, 3, 'trip-unarchive-request');
    await service.deleteTrip(owner.id, trip.id, 4, 'trip-delete-request');

    const audits = await pool.query<{
      action: string;
      object_type: string;
      object_id: string;
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
      actor_display: { nickname: string; avatarUrl: string | null };
      request_id: string;
    }>(
      `SELECT action, object_type::text, object_id, before, after, actor_display, request_id
       FROM audit_events WHERE trip_id = $1 ORDER BY id`,
      [trip.id],
    );
    assert.deepEqual(
      audits.rows.map((row) => row.action),
      ['create', 'update', 'archive', 'unarchive', 'delete'],
    );
    assert.ok(audits.rows.every((row) => row.object_type === 'trip' && row.object_id === trip.id));
    assert.deepEqual(
      audits.rows.map((row) => row.request_id),
      [
        'trip-create-request',
        'trip-update-request',
        'trip-archive-request',
        'trip-unarchive-request',
        'trip-delete-request',
      ],
    );
    assert.equal(audits.rows[0].before, null);
    assert.equal(audits.rows[0].after?.name, '原始旅行');
    assert.equal(audits.rows[1].before?.name, '原始旅行');
    assert.equal(audits.rows[1].after?.name, '更新后的旅行');
    assert.equal(audits.rows[1].actor_display.nickname, '成员');
    assert.equal(audits.rows[2].before?.archivedAt, null);
    assert.equal(typeof audits.rows[2].after?.archivedAt, 'string');
    assert.equal(audits.rows[3].after?.archivedAt, null);
    assert.deepEqual(audits.rows[4].after, { deleted: true });
    assert.equal(audits.rows[4].before?.version, 4);
    assert.ok(!JSON.stringify(audits.rows).includes('deletedBy'));
  });

  it('更新、归档和删除的审计失败会回滚对应业务写入', async () => {
    const trip = await createTrip();
    const attempts = [
      {
        action: 'update',
        run: () => service.updateTrip(owner.id, trip.id, { name: '不应保存', version: 1 }),
      },
      {
        action: 'archive',
        run: () => service.setArchived(owner.id, trip.id, true, 1),
      },
      {
        action: 'delete',
        run: () => service.deleteTrip(owner.id, trip.id, 1),
      },
    ];
    for (const attempt of attempts) {
      try {
        await pool.query(
          `CREATE FUNCTION reject_trip_audit_test() RETURNS trigger AS $$
         BEGIN
           IF NEW.action = '${attempt.action}' THEN
             RAISE EXCEPTION 'forced trip ${attempt.action} audit failure';
           END IF;
           RETURN NEW;
         END;
         $$ LANGUAGE plpgsql;
         CREATE TRIGGER reject_trip_audit_test_trigger BEFORE INSERT ON audit_events
           FOR EACH ROW EXECUTE FUNCTION reject_trip_audit_test()`,
        );
        await assert.rejects(
          attempt.run(),
          new RegExp(`forced trip ${attempt.action} audit failure`),
        );
        const current = await pool.query<{
          name: string;
          version: number;
          archived_at: unknown;
          deleted_at: unknown;
          audits: number;
        }>(
          `SELECT name, version, archived_at, deleted_at,
                  (SELECT count(*)::int FROM audit_events WHERE audit_events.trip_id = trips.id AND action = '${attempt.action}') AS audits
           FROM trips WHERE id = $1`,
          [trip.id],
        );
        assert.equal(current.rows[0].name, '原始旅行');
        assert.equal(current.rows[0].version, 1);
        assert.equal(current.rows[0].archived_at, null);
        assert.equal(current.rows[0].deleted_at, null);
        assert.equal(current.rows[0].audits, 0);
      } finally {
        await pool.query('DROP TRIGGER IF EXISTS reject_trip_audit_test_trigger ON audit_events');
        await pool.query('DROP FUNCTION IF EXISTS reject_trip_audit_test()');
      }
    }
  });
});
