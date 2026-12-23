import 'dotenv/config';

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import pg from 'pg';

import { AuthError } from './errors.js';
import { PostgresUserRepository } from './postgres-user-repository.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe('PostgreSQL 微信用户建档', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 2 });
  const repository = new PostgresUserRepository(pool);

  before(async () => {
    await pool.query('SELECT 1');
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE auth_identities, sessions, users RESTART IDENTITY CASCADE');
  });

  after(async () => {
    await pool.query('TRUNCATE auth_identities, sessions, users RESTART IDENTITY CASCADE');
    await pool.end();
  });

  it('首次建档，重复登录复用同一用户且保留未提交的资料', async () => {
    const first = await repository.findOrCreateWechatUser({
      openid: 'openid-first',
      nickname: '第一位用户',
      avatarUrl: 'https://example.com/avatar.png',
    });
    const repeated = await repository.findOrCreateWechatUser({ openid: 'openid-first' });

    assert.equal(repeated.id, first.id);
    assert.equal(repeated.nickname, '第一位用户');
    assert.equal(repeated.avatarUrl, 'https://example.com/avatar.png');
    const users = await pool.query('SELECT count(*)::int AS count FROM users');
    const identities = await pool.query('SELECT count(*)::int AS count FROM auth_identities');
    assert.equal(users.rows[0].count, 1);
    assert.equal(identities.rows[0].count, 1);
  });

  it('不同微信身份严格隔离', async () => {
    const first = await repository.findOrCreateWechatUser({ openid: 'openid-a' });
    const second = await repository.findOrCreateWechatUser({ openid: 'openid-b' });
    assert.notEqual(first.id, second.id);
  });

  it('身份写入失败时，用户建档同事务回滚', async () => {
    await pool.query(`
        CREATE FUNCTION reject_test_identity() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'forced identity failure';
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER reject_test_identity_trigger
        BEFORE INSERT ON auth_identities
        FOR EACH ROW EXECUTE FUNCTION reject_test_identity();
      `);
    try {
      await assert.rejects(
        repository.findOrCreateWechatUser({
          openid: 'rollback-openid',
          nickname: '不应残留的用户',
        }),
        /forced identity failure/,
      );
      const users = await pool.query('SELECT count(*)::int AS count FROM users');
      const identities = await pool.query('SELECT count(*)::int AS count FROM auth_identities');
      assert.equal(users.rows[0].count, 0);
      assert.equal(identities.rows[0].count, 0);
    } finally {
      await pool.query('DROP TRIGGER reject_test_identity_trigger ON auth_identities');
      await pool.query('DROP FUNCTION reject_test_identity()');
    }
  });

  it('已注销账号不能重新登录', async () => {
    const user = await repository.findOrCreateWechatUser({ openid: 'cancelled-openid' });
    await pool.query(`UPDATE users SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [
      user.id,
    ]);
    await assert.rejects(
      repository.findOrCreateWechatUser({ openid: 'cancelled-openid' }),
      (error) => {
        assert.ok(error instanceof AuthError);
        assert.equal(error.code, 'ACCOUNT_CANCELLED');
        return true;
      },
    );
  });
});
