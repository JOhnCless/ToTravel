import 'dotenv/config';

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import pg from 'pg';

import { AuthService, hashToken } from './auth-service.js';
import { AuthError } from './errors.js';
import { PostgresSessionRepository } from './postgres-session-repository.js';
import { PostgresUserRepository } from './postgres-user-repository.js';
import type { WechatAuthProvider } from './wechat.js';

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

function assertAuthError(code: string) {
  return (error: unknown) => {
    assert.ok(error instanceof AuthError);
    assert.equal(error.code, code);
    return true;
  };
}

describe('PostgreSQL 安全会话与刷新旋转', { skip: !testDatabaseUrl }, () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 2 });
  const users = new PostgresUserRepository(pool);
  const sessions = new PostgresSessionRepository(pool);
  const wechat: WechatAuthProvider = {
    async exchangeCode(code) {
      assert.equal(code, 'valid-code');
      return { openid: 'session-test-openid', sessionKey: 'never-persisted-session-key' };
    },
  };
  const service = new AuthService(users, sessions, wechat, {
    accessTokenTtlSeconds: 7200,
    refreshTokenTtlSeconds: 2_592_000,
  });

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

  it('登录签发随机令牌，数据库只保存哈希', async () => {
    const login = await service.login('valid-code', {
      nickname: '安全会话用户',
      avatarUrl: 'https://example.com/avatar.png',
    });

    assert.ok(login.accessToken.length >= 40);
    assert.ok(login.refreshToken.length >= 60);
    assert.equal(login.expiresIn, 7200);
    const context = await service.authenticate(login.accessToken);
    assert.equal(context.user.id, login.user.id);
    assert.equal(context.user.nickname, '安全会话用户');

    const stored = await pool.query(
      `SELECT access_token_hash, refresh_token_hash, family_id::text,
              access_expires_at, expires_at, revoked_at
       FROM sessions WHERE id = $1`,
      [context.sessionId],
    );
    assert.equal(stored.rowCount, 1);
    const row = stored.rows[0];
    assert.equal(row.access_token_hash, hashToken(login.accessToken));
    assert.equal(row.refresh_token_hash, hashToken(login.refreshToken));
    assert.equal(row.family_id, context.familyId);
    assert.ok(row.access_expires_at instanceof Date);
    assert.ok(row.expires_at instanceof Date);
    assert.equal(row.revoked_at, null);
    assert.equal(JSON.stringify(row).includes(login.accessToken), false);
    assert.equal(JSON.stringify(row).includes(login.refreshToken), false);
    assert.equal(JSON.stringify(row).includes('never-persisted-session-key'), false);
  });

  it('刷新同时旋转访问和刷新令牌，旧访问令牌立即失效', async () => {
    const login = await service.login('valid-code', {});
    const oldContext = await service.authenticate(login.accessToken);
    const rotated = await service.refresh(login.refreshToken);

    assert.notEqual(rotated.accessToken, login.accessToken);
    assert.notEqual(rotated.refreshToken, login.refreshToken);
    const newContext = await service.authenticate(rotated.accessToken);
    assert.equal(newContext.user.id, login.user.id);
    assert.equal(newContext.familyId, oldContext.familyId);
    assert.notEqual(newContext.sessionId, oldContext.sessionId);
    await assert.rejects(
      service.authenticate(login.accessToken),
      assertAuthError('SESSION_EXPIRED'),
    );

    const stored = await pool.query<{
      revoked_at: Date | null;
      replaced_by_session_id: string | null;
    }>('SELECT revoked_at, replaced_by_session_id FROM sessions WHERE id = $1', [
      oldContext.sessionId,
    ]);
    assert.ok(stored.rows[0].revoked_at instanceof Date);
    assert.equal(stored.rows[0].replaced_by_session_id, newContext.sessionId);
  });

  it('旧刷新令牌被重用时撤销整个会话族', async () => {
    const login = await service.login('valid-code', {});
    const rotated = await service.refresh(login.refreshToken);

    await assert.rejects(service.refresh(login.refreshToken), assertAuthError('UNAUTHORIZED'));
    await assert.rejects(
      service.authenticate(rotated.accessToken),
      assertAuthError('SESSION_EXPIRED'),
    );
    await assert.rejects(service.refresh(rotated.refreshToken), assertAuthError('UNAUTHORIZED'));

    const stored = await pool.query<{ count: number; revoked: number }>(
      `SELECT count(*)::int AS count,
              count(revoked_at)::int AS revoked
       FROM sessions`,
    );
    assert.equal(stored.rows[0].count, 2);
    assert.equal(stored.rows[0].revoked, 2);
  });

  it('刷新令牌过期后要求重新登录', async () => {
    const login = await service.login('valid-code', {});
    await pool.query(`UPDATE sessions SET expires_at = now() - interval '1 second'`);

    await assert.rejects(service.refresh(login.refreshToken), assertAuthError('SESSION_EXPIRED'));
  });

  it('访问令牌过期后不能继续访问', async () => {
    const login = await service.login('valid-code', {});
    await pool.query(`UPDATE sessions SET access_expires_at = now() - interval '1 second'`);

    await assert.rejects(
      service.authenticate(login.accessToken),
      assertAuthError('SESSION_EXPIRED'),
    );
  });

  it('退出登录撤销整个会话族', async () => {
    const login = await service.login('valid-code', {});
    const rotated = await service.refresh(login.refreshToken);
    const context = await service.authenticate(rotated.accessToken);

    await service.logout(context);

    await assert.rejects(
      service.authenticate(rotated.accessToken),
      assertAuthError('SESSION_EXPIRED'),
    );
    await assert.rejects(service.refresh(rotated.refreshToken), assertAuthError('UNAUTHORIZED'));
    const stored = await pool.query<{ count: number; revoked: number }>(
      'SELECT count(*)::int AS count, count(revoked_at)::int AS revoked FROM sessions',
    );
    assert.equal(stored.rows[0].count, 2);
    assert.equal(stored.rows[0].revoked, 2);
  });
});
