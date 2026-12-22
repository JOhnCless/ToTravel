import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';

import { buildApp } from '../app.js';
import { AuthError } from '../auth/errors.js';
import type { AuthUser } from '../auth/types.js';
import { loadConfig } from '../config.js';
import type { ListHistoryInput } from './history-service.js';

const user: AuthUser = {
  id: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
  nickname: '成员',
  avatarUrl: null,
  status: 'active',
  createdAt: '2026-12-20T08:00:00.000Z',
  updatedAt: '2026-12-20T08:00:00.000Z',
};
const tripId = '6ba7b812-9dad-11d1-80b4-00c04fd430c8';
const activityId = '6ba7b814-9dad-11d1-80b4-00c04fd430c8';

describe('历史接口参数与鉴权', () => {
  let app: FastifyInstance;
  let calls: { userId: string; tripId: string; input: ListHistoryInput }[] = [];

  before(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }), {
      authenticator: {
        async authenticate(token) {
          if (token === 'cancelled-token') {
            throw new AuthError('FORBIDDEN', '账号已注销，不能继续访问', 403);
          }
          if (token !== 'valid-token') throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
          return {
            sessionId: 'f9ea3750-5c8f-4e21-a68c-bf84a09b9c5f',
            familyId: 'f209d711-1298-4a4b-a1ba-e9a64f4125e7',
            user,
          };
        },
      },
      historyService: {
        async listHistory(userId, requestedTripId, input) {
          calls.push({ userId, tripId: requestedTripId, input });
          return { data: [], page: { nextCursor: null, hasMore: false } };
        },
      },
    });
  });

  beforeEach(() => {
    calls = [];
  });

  after(async () => {
    await app.close();
  });

  it('默认 limit=20，并传递成对的对象筛选', async () => {
    const first = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/history`,
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(first.statusCode, 200, first.body);
    assert.deepEqual(first.json(), { data: [], page: { nextCursor: null, hasMore: false } });
    assert.deepEqual(calls[0], {
      userId: user.id,
      tripId,
      input: { cursor: undefined, limit: 20, objectType: undefined, objectId: undefined },
    });

    const filtered = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/history?limit=1&objectType=activity&objectId=${activityId}`,
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(filtered.statusCode, 200, filtered.body);
    assert.equal(calls[1].input.limit, 1);
    assert.deepEqual(calls[1].input, {
      cursor: undefined,
      limit: 1,
      objectType: 'activity',
      objectId: activityId,
    });
  });

  it('拒绝非法 limit、单独对象参数、未知筛选和非法 ID', async () => {
    const queries = [
      'limit=0',
      'limit=51',
      'limit=1.5',
      'limit=abc',
      'objectType=activity',
      `objectId=${activityId}`,
      `objectType=trip&objectId=${tripId}`,
      'objectType=activity&objectId=not-a-uuid',
      'unexpected=true',
    ];
    for (const query of queries) {
      const response = await app.inject({
        method: 'GET',
        url: `/trips/${tripId}/history?${query}`,
        headers: { authorization: 'Bearer valid-token' },
      });
      assert.equal(response.statusCode, 400, `${query}: ${response.body}`);
      assert.equal(response.json().error.code, 'INVALID_REQUEST');
    }
    assert.equal(calls.length, 0);
  });

  it('未登录、无效凭据和注销用户分别返回 401/403', async () => {
    const missing = await app.inject({ method: 'GET', url: `/trips/${tripId}/history` });
    const invalid = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/history`,
      headers: { authorization: 'Bearer invalid-token' },
    });
    const cancelled = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/history`,
      headers: { authorization: 'Bearer cancelled-token' },
    });
    assert.equal(missing.statusCode, 401);
    assert.equal(invalid.statusCode, 401);
    assert.equal(cancelled.statusCode, 403);
    assert.equal(calls.length, 0);
  });
});
