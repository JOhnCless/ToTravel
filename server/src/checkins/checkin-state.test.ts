import 'dotenv/config';

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import pg from 'pg';

import { PostgresUserRepository } from '../auth/postgres-user-repository.js';
import type { AuthUser } from '../auth/types.js';
import { TripService } from '../trips/trip-service.js';
import { PostgresTripRepository } from '../trips/postgres-trip-repository.js';
import { validateCheckinDraftInput } from './domain.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('PostgreSQL 打卡状态与可见性', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 2 });
  const users = new PostgresUserRepository(pool);
  const trips = new TripService(new PostgresTripRepository(pool));
  let owner: AuthUser;
  let tripId: string;
  let placeId: string;

  before(async () => {
    await pool.query('SELECT 1');
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'checkin-state-owner' });
    const trip = await trips.createTrip(owner.id, {
      name: '打卡状态测试',
      destinationName: '杭州',
      startDate: '2026-12-20',
      endDate: '2026-12-20',
    });
    tripId = trip.id;
    const place = await pool.query<{ id: string }>(
      `INSERT INTO places (
         trip_id, created_by, source, name, coordinate_system, location
       ) VALUES ($1, $2, 'manual', '手动地点', 'WGS84', ST_SetSRID(ST_MakePoint(120, 30), 4326))
       RETURNING id`,
      [tripId, owner.id],
    );
    placeId = place.rows[0].id;
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await pool.end();
  });

  it('空照片草稿可以保存，但正式打卡索引条件不会返回它', async () => {
    const input = validateCheckinDraftInput({
      type: 'attraction',
      title: '西湖',
      placeId,
      occurredOn: '2026-12-20',
      occurredTimeLocal: '08:30',
      occurredTimezone: 'Asia/Shanghai',
    });
    const created = await pool.query<{ id: string; occurred_at: Date }>(
      `INSERT INTO checkins (
         trip_id, type, title, place_id, occurred_on, occurred_time_local,
         occurred_timezone, occurred_at, status, created_by, updated_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
       RETURNING id, occurred_at`,
      [
        tripId,
        input.type,
        input.title,
        input.placeId,
        input.occurredOn,
        input.occurredTimeLocal,
        input.occurredTimezone,
        input.occurredAt,
        input.status,
        owner.id,
      ],
    );
    assert.equal(created.rows[0].occurred_at.toISOString(), '2026-12-20T00:30:00.000Z');

    const all = await pool.query('SELECT id FROM checkins WHERE id = $1', [created.rows[0].id]);
    const official = await pool.query(
      `SELECT id FROM checkins
       WHERE id = $1 AND deleted_at IS NULL AND status = 'published'`,
      [created.rows[0].id],
    );
    const photos = await pool.query('SELECT id FROM checkin_photos WHERE checkin_id = $1', [
      created.rows[0].id,
    ]);
    assert.equal(all.rowCount, 1);
    assert.equal(official.rowCount, 0);
    assert.equal(photos.rowCount, 0);
  });

  it('数据库继续强制评分 1 到 5 和合法草稿状态', async () => {
    await assert.rejects(
      pool.query(
        `INSERT INTO checkins (
           trip_id, type, title, rating, place_id, occurred_on, occurred_time_local,
           occurred_timezone, occurred_at, status, created_by
         ) VALUES ($1, 'food', '非法评分', 0, $2, '2026-12-20', '08:30',
                   'Asia/Shanghai', '2026-12-20T00:30:00Z', 'draft', $3)`,
        [tripId, placeId, owner.id],
      ),
      /checkins_rating_range_ck/,
    );
    await assert.rejects(
      pool.query(
        `INSERT INTO checkins (
           trip_id, type, title, place_id, occurred_on, occurred_time_local,
           occurred_timezone, occurred_at, status, created_by
         ) VALUES ($1, 'food', '非法状态', $2, '2026-12-20', '08:30',
                   'Asia/Shanghai', '2026-12-20T00:30:00Z', 'other', $3)`,
        [tripId, placeId, owner.id],
      ),
      /checkin_status|invalid input value/,
    );
  });
});
