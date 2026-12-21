import 'dotenv/config';

import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, beforeEach, describe, it } from 'node:test';

import pg from 'pg';

import { PostgresUserRepository } from '../auth/postgres-user-repository.js';
import type { AuthUser } from '../auth/types.js';
import { DomainError } from '../errors.js';
import { PostgresIdempotencyRepository } from './postgres-idempotency-repository.js';
import { hashIdempotentRequest } from './request.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('PostgreSQL 幂等请求事务', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 4 });
  const users = new PostgresUserRepository(pool);
  const idempotency = new PostgresIdempotencyRepository(pool);
  let owner: AuthUser;

  before(async () => {
    await pool.query('SELECT 1');
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    owner = await users.findOrCreateWechatUser({ openid: 'idempotency-owner' });
  });

  after(async () => {
    await pool.query('TRUNCATE trips, auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await pool.end();
  });

  function request(overrides: Partial<Parameters<typeof idempotency.execute>[0]> = {}) {
    return {
      userId: owner.id,
      endpoint: 'POST /trips/:tripId/checkins',
      key: 'create-checkin-1',
      requestHash: hashIdempotentRequest({ title: '西湖', rating: 5 }),
      ...overrides,
    };
  }

  it('相同用户、端点、键和请求只执行一次并返回首次结果', async () => {
    let executions = 0;
    const operation = async () => {
      executions += 1;
      return { statusCode: 201, body: { id: 'checkin-1', title: '西湖' } };
    };
    const first = await idempotency.execute(request(), operation);
    const replay = await idempotency.execute(request(), operation);
    assert.equal(first.replayed, false);
    assert.equal(replay.replayed, true);
    assert.equal(replay.statusCode, 201);
    assert.deepEqual(replay.body, first.body);
    assert.equal(executions, 1);
  });

  it('同一键不能复用于不同请求，但不同用户或端点相互隔离', async () => {
    await idempotency.execute(request(), async () => ({ statusCode: 201, body: { id: 'one' } }));
    await assert.rejects(
      idempotency.execute(
        request({ requestHash: hashIdempotentRequest({ title: '不同内容' }) }),
        async () => ({ statusCode: 201, body: { id: 'two' } }),
      ),
      (error: unknown) => error instanceof DomainError && error.code === 'IDEMPOTENCY_KEY_REUSED',
    );
    const otherEndpoint = await idempotency.execute(
      request({ endpoint: 'POST /checkins/:checkinId/photos/confirm' }),
      async () => ({ statusCode: 200, body: { id: 'other-endpoint' } }),
    );
    const otherUser = await users.findOrCreateWechatUser({ openid: 'idempotency-other-user' });
    const otherOwner = await idempotency.execute(request({ userId: otherUser.id }), async () => ({
      statusCode: 201,
      body: { id: 'other-user' },
    }));
    assert.equal(otherEndpoint.replayed, false);
    assert.equal(otherOwner.replayed, false);
  });

  it('并发重复请求等待首次事务提交，不重复执行业务操作', async () => {
    let executions = 0;
    const operation = async () => {
      executions += 1;
      await delay(30);
      return { statusCode: 201, body: { id: 'concurrent-checkin' } };
    };
    const results = await Promise.all([
      idempotency.execute(request(), operation),
      idempotency.execute(request(), operation),
    ]);
    assert.equal(executions, 1);
    assert.deepEqual(results.map((result) => result.replayed).sort(), [false, true]);
    assert.deepEqual(results[0].body, results[1].body);
  });

  it('首次操作失败时业务写入和幂等记录一起回滚，之后可安全重试', async () => {
    await assert.rejects(
      idempotency.execute(request(), async (client) => {
        await client.query("UPDATE users SET nickname = '不应保留' WHERE id = $1", [owner.id]);
        throw new Error('forced operation failure');
      }),
      /forced operation failure/,
    );
    const user = await pool.query<{ nickname: string }>(
      'SELECT nickname FROM users WHERE id = $1',
      [owner.id],
    );
    const records = await pool.query('SELECT user_id FROM idempotency_records');
    assert.equal(user.rows[0].nickname, '旅行者');
    assert.equal(records.rowCount, 0);

    const retry = await idempotency.execute(request(), async () => ({
      statusCode: 201,
      body: { id: 'after-retry' },
    }));
    assert.equal(retry.replayed, false);
    assert.deepEqual(retry.body, { id: 'after-retry' });
  });
});
