import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';

import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import type { AuthRoutesService } from './auth-routes.js';
import { AuthError } from './errors.js';
import type { AuthContext, AuthUser } from './types.js';
import { WechatAuthError } from './wechat.js';

const initialUser: AuthUser = {
  id: '4b7164a1-eba7-4dd1-8f6d-a29f6e3ff530',
  nickname: '旅行者',
  avatarUrl: null,
  status: 'active',
  createdAt: '2026-12-20T08:00:00.000Z',
  updatedAt: '2026-12-20T08:00:00.000Z',
};

describe('鉴权与本人资料接口', () => {
  let app: FastifyInstance;
  let user: AuthUser;
  let loginFailure: Error | undefined;
  let refreshFailure: Error | undefined;
  let loggedOutFamily: string | undefined;

  function context(): AuthContext {
    return {
      sessionId: 'fcbc44a2-ef59-4a26-9db8-b32a70ea11a0',
      familyId: '18a73b0d-2637-4a53-a1d8-52f6584d648b',
      user,
    };
  }

  const auth: AuthRoutesService = {
    async login(_code, profile) {
      if (loginFailure) {
        throw loginFailure;
      }
      user = { ...user, ...profile };
      return {
        user,
        accessToken: 'issued-access-token',
        refreshToken: 'issued-refresh-token',
        expiresIn: 7200,
      };
    },
    async refresh(refreshToken) {
      if (refreshFailure) {
        throw refreshFailure;
      }
      if (refreshToken !== 'valid-refresh-token') {
        throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
      }
      return {
        accessToken: 'rotated-access-token',
        refreshToken: 'rotated-refresh-token',
        expiresIn: 7200,
      };
    },
    async authenticate(accessToken) {
      if (accessToken === 'cancelled-access-token') {
        throw new AuthError('ACCOUNT_CANCELLED', '账号已注销，不能继续访问', 403);
      }
      if (accessToken !== 'valid-access-token') {
        throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
      }
      return context();
    },
    async logout(authContext) {
      loggedOutFamily = authContext.familyId;
    },
    async getProfile(authContext) {
      return authContext.user;
    },
    async updateProfile(authContext, input) {
      user = {
        ...authContext.user,
        ...input,
        updatedAt: '2026-12-20T09:00:00.000Z',
      };
      return user;
    },
  };

  before(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }), { authService: auth });
  });

  beforeEach(() => {
    user = { ...initialUser };
    loginFailure = undefined;
    refreshFailure = undefined;
    loggedOutFamily = undefined;
  });

  after(async () => {
    await app.close();
  });

  it('登录和刷新只返回契约规定的用户与令牌字段', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { code: 'wechat-code', nickname: '  新昵称  ' },
    });
    assert.equal(login.statusCode, 200);
    assert.deepEqual(login.json(), {
      user: { ...initialUser, nickname: '新昵称' },
      accessToken: 'issued-access-token',
      refreshToken: 'issued-refresh-token',
      expiresIn: 7200,
    });
    assert.equal(login.body.includes('openid'), false);
    assert.equal(login.body.includes('session_key'), false);
    assert.equal(login.body.includes('tokenHash'), false);

    const refreshed = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken: 'valid-refresh-token' },
    });
    assert.equal(refreshed.statusCode, 200);
    assert.deepEqual(refreshed.json(), {
      accessToken: 'rotated-access-token',
      refreshToken: 'rotated-refresh-token',
      expiresIn: 7200,
    });
  });

  it('拒绝空登录 code、空刷新令牌和无效资料', async () => {
    const responses = await Promise.all([
      app.inject({ method: 'POST', url: '/auth/login', payload: { code: ' ' } }),
      app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: '' } }),
      app.inject({
        method: 'PATCH',
        url: '/me',
        headers: { authorization: 'Bearer valid-access-token' },
        payload: { nickname: '   ' },
      }),
      app.inject({
        method: 'PATCH',
        url: '/me',
        headers: { authorization: 'Bearer valid-access-token' },
        payload: {},
      }),
    ]);
    for (const response of responses) {
      assert.equal(response.statusCode, 400);
      assert.equal(response.json().error.code, 'INVALID_REQUEST');
      assert.ok(response.json().error.requestId);
    }
  });

  it('微信错误按契约映射为 401、403、429 和 503', async () => {
    const cases = [
      {
        error: new WechatAuthError('INVALID_WECHAT_CODE', '微信登录凭证无效', 401, false),
        status: 401,
        code: 'UNAUTHORIZED',
      },
      {
        error: new WechatAuthError('WECHAT_LOGIN_REJECTED', '微信已拦截登录', 403, false),
        status: 403,
        code: 'FORBIDDEN',
      },
      {
        error: new WechatAuthError('WECHAT_RATE_LIMITED', '调用过于频繁', 429, true),
        status: 429,
        code: 'RATE_LIMITED',
      },
      {
        error: new WechatAuthError('WECHAT_UNAVAILABLE', '微信服务暂不可用', 503, true),
        status: 503,
        code: 'DEPENDENCY_UNAVAILABLE',
      },
    ];

    for (const item of cases) {
      loginFailure = item.error;
      const response = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { code: 'wechat-code' },
      });
      assert.equal(response.statusCode, item.status);
      assert.equal(response.json().error.code, item.code);
      assert.equal(response.body.includes('AppSecret'), false);
    }
  });

  it('受保护接口拒绝缺失和无效 Bearer token', async () => {
    const missing = await app.inject({ method: 'GET', url: '/me' });
    const invalid = await app.inject({
      method: 'GET',
      url: '/me',
      headers: { authorization: 'Bearer invalid-access-token' },
    });
    for (const response of [missing, invalid]) {
      assert.equal(response.statusCode, 401);
      assert.equal(response.json().error.code, 'UNAUTHORIZED');
    }
  });

  it('本人可读取和更新资料，注销状态返回 403', async () => {
    const profile = await app.inject({
      method: 'GET',
      url: '/me',
      headers: { authorization: 'Bearer valid-access-token' },
    });
    assert.equal(profile.statusCode, 200);
    assert.deepEqual(profile.json(), initialUser);

    const updated = await app.inject({
      method: 'PATCH',
      url: '/me',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: {
        nickname: '  杭州旅人  ',
        avatarUrl: 'https://example.com/avatar.png',
      },
    });
    assert.equal(updated.statusCode, 200);
    assert.equal(updated.json().nickname, '杭州旅人');
    assert.equal(updated.json().avatarUrl, 'https://example.com/avatar.png');
    assert.equal(updated.json().id, initialUser.id);

    const cancelled = await app.inject({
      method: 'GET',
      url: '/me',
      headers: { authorization: 'Bearer cancelled-access-token' },
    });
    assert.equal(cancelled.statusCode, 403);
    assert.equal(cancelled.json().error.code, 'ACCOUNT_CANCELLED');
  });

  it('刷新过期返回 SESSION_EXPIRED，退出返回 204', async () => {
    refreshFailure = new AuthError('SESSION_EXPIRED', '登录状态已过期', 401);
    const expired = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken: 'valid-refresh-token' },
    });
    assert.equal(expired.statusCode, 401);
    assert.equal(expired.json().error.code, 'SESSION_EXPIRED');

    const logout = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { authorization: 'Bearer valid-access-token' },
    });
    assert.equal(logout.statusCode, 204);
    assert.equal(logout.body, '');
    assert.equal(loggedOutFamily, context().familyId);
  });
});
