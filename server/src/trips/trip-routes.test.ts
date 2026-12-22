import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';

import { buildApp } from '../app.js';
import { AuthError } from '../auth/errors.js';
import type { AuthContext } from '../auth/types.js';
import { loadConfig } from '../config.js';
import { TripService } from './trip-service.js';
import type { TripRepository } from './types.js';

const context: AuthContext = {
  sessionId: 'f9ea3750-5c8f-4e21-a68c-bf84a09b9c5f',
  familyId: 'f209d711-1298-4a4b-a1ba-e9a64f4125e7',
  user: {
    id: '1e6d76f9-f6a0-4f3f-bf92-ea46c128919f',
    nickname: '旅行所有者',
    avatarUrl: null,
    status: 'active',
    createdAt: '2026-12-20T08:00:00.000Z',
    updatedAt: '2026-12-20T08:00:00.000Z',
  },
};

describe('创建旅行接口', () => {
  let app: FastifyInstance;
  let createCalls = 0;
  let createRequestIds: (string | undefined)[] = [];

  const repository: TripRepository = {
    async createTrip(ownerId, input, requestId) {
      createCalls += 1;
      createRequestIds.push(requestId);
      return {
        id: '987f7f73-b572-4d56-a0e0-f93ac0f46820',
        ...input,
        archivedAt: null,
        createdBy: ownerId,
        version: 1,
        createdAt: '2026-12-20T09:00:00.000Z',
        updatedAt: '2026-12-20T09:00:00.000Z',
      };
    },
    async listTrips() {
      return { records: [], hasMore: false };
    },
    async findTripById() {
      return null;
    },
    async listTripDays() {
      return null;
    },
    async updateTrip() {
      return { status: 'not_found' };
    },
    async setArchived() {
      return { status: 'not_found' };
    },
    async deleteTrip() {
      return { status: 'not_found' };
    },
    async restoreTrip() {
      return { status: 'not_found' };
    },
  };
  const tripService = new TripService(
    repository,
    'Asia/Shanghai',
    () => new Date('2026-12-20T04:00:00.000Z'),
  );

  before(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }), {
      authenticator: {
        async authenticate(token) {
          if (token !== 'valid-access-token') {
            throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
          }
          return context;
        },
      },
      tripService,
    });
  });

  beforeEach(() => {
    createCalls = 0;
    createRequestIds = [];
  });

  after(async () => {
    await app.close();
  });

  it('返回 201 Trip，所有者来自服务端鉴权上下文', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/trips',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: {
        name: '  西湖周末  ',
        destinationName: ' 杭州 ',
        startDate: '2026-12-20',
        endDate: '2026-12-22',
      },
    });

    assert.equal(response.statusCode, 201);
    assert.deepEqual(response.json(), {
      id: '987f7f73-b572-4d56-a0e0-f93ac0f46820',
      name: '西湖周末',
      destinationName: '杭州',
      startDate: '2026-12-20',
      endDate: '2026-12-22',
      status: 'ongoing',
      archivedAt: null,
      createdBy: context.user.id,
      version: 1,
      createdAt: '2026-12-20T09:00:00.000Z',
      updatedAt: '2026-12-20T09:00:00.000Z',
    });
    assert.equal(createCalls, 1);
    assert.equal(typeof createRequestIds[0], 'string');
    assert.ok(createRequestIds[0]);
  });

  it('空名称和非法日期统一返回 400', async () => {
    const invalidName = await app.inject({
      method: 'POST',
      url: '/trips',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: {
        name: '',
        destinationName: '杭州',
        startDate: '2026-12-20',
        endDate: '2026-12-22',
      },
    });
    const invalidDate = await app.inject({
      method: 'POST',
      url: '/trips',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: {
        name: '旅行',
        destinationName: '杭州',
        startDate: '2026-02-29',
        endDate: '2026-03-01',
      },
    });
    for (const response of [invalidName, invalidDate]) {
      assert.equal(response.statusCode, 400);
      assert.equal(response.json().error.code, 'INVALID_REQUEST');
      assert.ok(response.json().error.requestId);
    }
    assert.equal(createCalls, 0);
  });

  it('未登录和无效 token 均返回 401', async () => {
    const payload = {
      name: '旅行',
      destinationName: '杭州',
      startDate: '2026-12-20',
      endDate: '2026-12-22',
    };
    const missing = await app.inject({ method: 'POST', url: '/trips', payload });
    const invalid = await app.inject({
      method: 'POST',
      url: '/trips',
      headers: { authorization: 'Bearer invalid-access-token' },
      payload,
    });
    for (const response of [missing, invalid]) {
      assert.equal(response.statusCode, 401);
      assert.equal(response.json().error.code, 'UNAUTHORIZED');
    }
    assert.equal(createCalls, 0);
  });
});
