import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';

import { buildApp } from '../app.js';
import { AuthError } from '../auth/errors.js';
import type { AuthUser } from '../auth/types.js';
import { loadConfig } from '../config.js';
import type { StatsDateRange } from './types.js';

const user: AuthUser = {
  id: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
  nickname: '成员',
  avatarUrl: null,
  status: 'active',
  createdAt: '2026-12-20T08:00:00.000Z',
  updatedAt: '2026-12-20T08:00:00.000Z',
};
const tripId = '6ba7b812-9dad-11d1-80b4-00c04fd430c8';
const stats = { days: 3, cities: 2, places: 4, checkins: 5, photos: 6, foodCheckins: 2 };

describe('旅行统计接口参数与鉴权', () => {
  let app: FastifyInstance;
  let calls: { userId: string; tripId: string; range: StatsDateRange }[] = [];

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
      statsService: {
        async getTripStats(userId, requestedTripId, range) {
          calls.push({ userId, tripId: requestedTripId, range });
          return stats;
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

  it('只返回六项白名单数字并传递当前用户、旅行和含首尾范围', async () => {
    const first = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/stats`,
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(first.statusCode, 200, first.body);
    assert.deepEqual(first.json(), stats);

    const filtered = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/stats?from=2027-01-01&to=2027-01-01`,
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(filtered.statusCode, 200, filtered.body);
    assert.deepEqual(calls, [
      { userId: user.id, tripId, range: { from: undefined, to: undefined } },
      { userId: user.id, tripId, range: { from: '2027-01-01', to: '2027-01-01' } },
    ]);
  });

  it('拒绝非法日期、倒置范围、未知参数和非法旅行 ID', async () => {
    for (const query of [
      'from=2027-02-29',
      'to=2027-13-01',
      'from=2027-1-01',
      'from=2027-01-03&to=2027-01-02',
      'from=',
      'unexpected=true',
    ]) {
      const response = await app.inject({
        method: 'GET',
        url: `/trips/${tripId}/stats?${query}`,
        headers: { authorization: 'Bearer valid-token' },
      });
      assert.equal(response.statusCode, 400, `${query}: ${response.body}`);
      assert.equal(response.json().error.code, 'INVALID_REQUEST');
    }
    const invalidTrip = await app.inject({
      method: 'GET',
      url: '/trips/not-a-uuid/stats',
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(invalidTrip.statusCode, 400);
    assert.equal(calls.length, 0);
  });

  it('未登录、无效凭据和注销用户分别返回 401/403', async () => {
    const missing = await app.inject({ method: 'GET', url: `/trips/${tripId}/stats` });
    const invalid = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/stats`,
      headers: { authorization: 'Bearer invalid-token' },
    });
    const cancelled = await app.inject({
      method: 'GET',
      url: `/trips/${tripId}/stats`,
      headers: { authorization: 'Bearer cancelled-token' },
    });
    assert.equal(missing.statusCode, 401);
    assert.equal(invalid.statusCode, 401);
    assert.equal(cancelled.statusCode, 403);
    assert.equal(calls.length, 0);
  });
});
