import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';

import { buildApp } from '../app.js';
import { AuthError } from '../auth/errors.js';
import type { AuthUser } from '../auth/types.js';
import { loadConfig } from '../config.js';
import type { ListTimelineInput } from './timeline-service.js';

const user: AuthUser = {
  id: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
  nickname: '成员',
  avatarUrl: null,
  status: 'active',
  createdAt: '2026-12-20T08:00:00.000Z',
  updatedAt: '2026-12-20T08:00:00.000Z',
};
const tripId = '6ba7b812-9dad-11d1-80b4-00c04fd430c8';

describe('时间线接口参数与鉴权', () => {
  let app: FastifyInstance;
  let calls: { userId: string; tripId: string; input: ListTimelineInput }[] = [];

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
      timelineService: {
        async listTimeline(userId, requestedTripId, input) {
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

  it('默认 limit=20，传递包含边界的 from/to 和 cursor', async () => {
    const first = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/timeline`,
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(first.statusCode, 200, first.body);
    assert.deepEqual(first.json(), { data: [], page: { nextCursor: null, hasMore: false } });
    assert.deepEqual(calls[0], {
      userId: user.id,
      tripId,
      input: { from: undefined, to: undefined, cursor: undefined, limit: 20 },
    });

    const filtered = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/timeline?from=2027-01-01&to=2027-01-01&cursor=abc&limit=50`,
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(filtered.statusCode, 200, filtered.body);
    assert.deepEqual(calls[1].input, {
      from: '2027-01-01',
      to: '2027-01-01',
      cursor: 'abc',
      limit: 50,
    });
  });

  it('拒绝非法日期、倒置范围、limit、未知参数和非法旅行 ID', async () => {
    const queries = [
      'from=2027-02-29',
      'to=2027-13-01',
      'from=2027-1-01',
      'from=2027-01-03&to=2027-01-02',
      'limit=0',
      'limit=51',
      'limit=1.5',
      'limit=abc',
      'cursor=',
      'unexpected=true',
    ];
    for (const query of queries) {
      const response = await app.inject({
        method: 'GET',
        url: `/trips/${tripId}/timeline?${query}`,
        headers: { authorization: 'Bearer valid-token' },
      });
      assert.equal(response.statusCode, 400, `${query}: ${response.body}`);
      assert.equal(response.json().error.code, 'INVALID_REQUEST');
    }
    const invalidTrip = await app.inject({
      method: 'GET',
      url: '/trips/not-a-uuid/timeline',
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(invalidTrip.statusCode, 400);
    assert.equal(calls.length, 0);
  });

  it('未登录、无效凭据和注销用户分别返回 401/403', async () => {
    const missing = await app.inject({ method: 'GET', url: `/trips/${tripId}/timeline` });
    const invalid = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/timeline`,
      headers: { authorization: 'Bearer invalid-token' },
    });
    const cancelled = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/timeline`,
      headers: { authorization: 'Bearer cancelled-token' },
    });
    assert.equal(missing.statusCode, 401);
    assert.equal(invalid.statusCode, 401);
    assert.equal(cancelled.statusCode, 403);
    assert.equal(calls.length, 0);
  });
});
