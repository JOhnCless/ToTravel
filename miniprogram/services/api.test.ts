import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ApiClient,
  ApiError,
  SESSION_STORAGE_KEY,
  type LoginFunction,
  type RequestFunction,
  type SessionTokens,
  type StorageAdapter,
  type WxRequestOptions,
} from './api';

const initialTokens: SessionTokens = {
  accessToken: 'old-access',
  refreshToken: 'old-refresh',
  expiresIn: 7200,
};

const rotatedTokens: SessionTokens = {
  accessToken: 'new-access',
  refreshToken: 'new-refresh',
  expiresIn: 7200,
};

class MemoryStorage implements StorageAdapter {
  private readonly values = new Map<string, unknown>();

  get(key: string): unknown {
    return this.values.get(key);
  }

  set(key: string, value: unknown): void {
    this.values.set(key, value);
  }

  remove(key: string): void {
    this.values.delete(key);
  }
}

function success(options: WxRequestOptions, data: unknown, statusCode = 200): void {
  options.success({ statusCode, data });
}

function apiError(code: string) {
  return {
    error: { code, message: code, requestId: 'request-test-id' },
  };
}

function createHarness(request: RequestFunction, login?: LoginFunction) {
  const storage = new MemoryStorage();
  storage.set(SESSION_STORAGE_KEY, initialTokens);
  const client = new ApiClient({
    baseUrl: 'http://api.test/',
    request,
    login,
    storage,
  });
  return { client, storage };
}

describe('小程序 API 客户端', () => {
  it('请求自动携带 Bearer token', async () => {
    let authorization = '';
    const { client } = createHarness((options) => {
      authorization = options.header.Authorization;
      success(options, { id: 'user-1', nickname: '旅行者' });
    });

    const user = await client.getMe();
    assert.equal(authorization, 'Bearer old-access');
    assert.equal(user.nickname, '旅行者');
  });

  it('登录只保存会话令牌，不保存微信身份字段', async () => {
    const storage = new MemoryStorage();
    const client = new ApiClient({
      baseUrl: 'http://api.test',
      storage,
      login: (callbacks) => callbacks.success({ code: 'wechat-code' }),
      request: (options) => {
        assert.equal(options.url, 'http://api.test/auth/login');
        assert.equal(options.header.Authorization, undefined);
        assert.deepEqual(options.data, { code: 'wechat-code', nickname: '新用户' });
        success(options, {
          user: { id: 'user-1', nickname: '新用户' },
          ...initialTokens,
          openid: 'must-not-be-stored',
          session_key: 'must-not-be-stored',
        });
      },
    });

    await client.login({ nickname: '新用户' });
    assert.deepEqual(storage.get(SESSION_STORAGE_KEY), initialTokens);
    assert.equal(JSON.stringify(storage.get(SESSION_STORAGE_KEY)).includes('openid'), false);
    assert.equal(JSON.stringify(storage.get(SESSION_STORAGE_KEY)).includes('session_key'), false);
  });

  it('并发 401 只刷新一次，并用新令牌重试', async () => {
    let refreshCalls = 0;
    const authorizations: string[] = [];
    const { client, storage } = createHarness((options) => {
      if (options.url.endsWith('/auth/refresh')) {
        refreshCalls += 1;
        assert.deepEqual(options.data, { refreshToken: 'old-refresh' });
        setTimeout(() => success(options, rotatedTokens), 10);
        return;
      }
      const authorization = options.header.Authorization;
      authorizations.push(authorization);
      if (authorization === 'Bearer old-access') {
        success(options, apiError('SESSION_EXPIRED'), 401);
        return;
      }
      assert.equal(authorization, 'Bearer new-access');
      success(options, { id: 'user-1', nickname: '已刷新' });
    });

    const users = await Promise.all([client.getMe(), client.getMe()]);
    assert.equal(refreshCalls, 1);
    assert.equal(users[0].nickname, '已刷新');
    assert.equal(users[1].nickname, '已刷新');
    assert.deepEqual(authorizations, [
      'Bearer old-access',
      'Bearer old-access',
      'Bearer new-access',
      'Bearer new-access',
    ]);
    assert.deepEqual(storage.get(SESSION_STORAGE_KEY), rotatedTokens);
  });

  it('刷新失败后清除会话并进入未登录状态', async () => {
    let requestCount = 0;
    const { client, storage } = createHarness((options) => {
      requestCount += 1;
      if (options.url.endsWith('/auth/refresh')) {
        success(options, apiError('SESSION_EXPIRED'), 401);
      } else {
        success(options, apiError('SESSION_EXPIRED'), 401);
      }
    });

    await assert.rejects(client.getMe(), (error: unknown) => {
      if (!(error instanceof ApiError)) throw error;
      assert.equal(error.code, 'SESSION_EXPIRED');
      return true;
    });
    assert.equal(storage.get(SESSION_STORAGE_KEY), undefined);
    assert.equal(client.hasSession(), false);
    await assert.rejects(client.getMe(), /请先登录/);
    assert.equal(requestCount, 2);
  });

  it('刷新遇到网络失败同样退出登录', async () => {
    const { client, storage } = createHarness((options) => {
      if (options.url.endsWith('/auth/refresh')) {
        options.fail(new Error('offline'));
      } else {
        success(options, apiError('UNAUTHORIZED'), 401);
      }
    });

    await assert.rejects(client.getMe(), (error: unknown) => {
      if (!(error instanceof ApiError)) throw error;
      assert.equal(error.code, 'NETWORK_ERROR');
      return true;
    });
    assert.equal(storage.get(SESSION_STORAGE_KEY), undefined);
    assert.equal(client.hasSession(), false);
  });

  it('已注销账号 403 清除会话，普通权限 403 不误清', async () => {
    const cancelled = createHarness((options) => {
      success(options, apiError('ACCOUNT_CANCELLED'), 403);
    });
    await assert.rejects(cancelled.client.getMe());
    assert.equal(cancelled.storage.get(SESSION_STORAGE_KEY), undefined);

    const forbidden = createHarness((options) => {
      success(options, apiError('FORBIDDEN'), 403);
    });
    await assert.rejects(forbidden.client.getMe());
    assert.deepEqual(forbidden.storage.get(SESSION_STORAGE_KEY), initialTokens);
  });

  it('普通网络失败不刷新也不丢弃现有会话', async () => {
    const { client, storage } = createHarness((options) => {
      assert.equal(options.url.endsWith('/me'), true);
      options.fail(new Error('offline'));
    });

    await assert.rejects(client.getMe(), (error: unknown) => {
      if (!(error instanceof ApiError)) throw error;
      assert.equal(error.code, 'NETWORK_ERROR');
      assert.equal(error.statusCode, 0);
      return true;
    });
    assert.deepEqual(storage.get(SESSION_STORAGE_KEY), initialTokens);
    assert.equal(client.hasSession(), true);
  });

  it('退出时即使网络失败也清除本机会话', async () => {
    const { client, storage } = createHarness((options) => {
      assert.equal(options.url.endsWith('/auth/logout'), true);
      options.fail(new Error('offline'));
    });

    await assert.rejects(client.logout(), /网络连接失败/);
    assert.equal(storage.get(SESSION_STORAGE_KEY), undefined);
    assert.equal(client.hasSession(), false);
  });

  it('旅行列表编码分区和游标，创建请求使用真实字段', async () => {
    const requests: WxRequestOptions[] = [];
    const { client } = createHarness((options) => {
      requests.push(options);
      if (options.method === 'POST') {
        success(options, { id: 'trip-1' }, 201);
      } else {
        success(options, { data: [], page: { nextCursor: null, hasMore: false } });
      }
    });

    await client.listTrips('archived', 'cursor/+value=', 10);
    await client.createTrip({
      name: '西湖周末',
      destinationName: '杭州',
      startDate: '2026-12-20',
      endDate: '2026-12-21',
    });
    assert.equal(
      requests[0].url,
      'http://api.test/trips?section=archived&limit=10&cursor=cursor%2F%2Bvalue%3D',
    );
    assert.equal(requests[1].url, 'http://api.test/trips');
    assert.deepEqual(requests[1].data, {
      name: '西湖周末',
      destinationName: '杭州',
      startDate: '2026-12-20',
      endDate: '2026-12-21',
    });
  });

  it('编辑冲突保留服务端最新对象，不自动覆盖页面输入', async () => {
    const current = { id: 'trip-1', name: '他人刚保存的名称', version: 3 };
    const { client } = createHarness((options) => {
      success(
        options,
        { error: { code: 'VERSION_CONFLICT', message: '内容已被他人修改', current } },
        409,
      );
    });

    await assert.rejects(
      client.updateTrip('trip-1', {
        name: '本机输入',
        destinationName: '杭州',
        startDate: '2026-12-20',
        endDate: '2026-12-21',
        version: 2,
      }),
      (error: unknown) => {
        if (!(error instanceof ApiError)) throw error;
        assert.equal(error.statusCode, 409);
        assert.deepEqual(error.current, current);
        return true;
      },
    );
  });
});

describe('W03 小程序 API 方法', () => {
  it('邀请、审批和成员请求使用服务端契约且不透出额外旅行字段', async () => {
    const requests: WxRequestOptions[] = [];
    const { client } = createHarness((options) => {
      requests.push(options);
      if (options.url.includes('/members')) {
        success(options, { data: [] });
      } else if (options.url.includes('status=pending')) {
        success(options, { data: [] });
      } else {
        success(options, { id: 'resource-1', status: 'pending' });
      }
    });
    await client.createInvitation('trip/1');
    await client.applyInvitation('token/+value=');
    await client.listPendingInvitations('trip/1');
    await client.respondInvitation('invitation/1', 'approved');
    await client.revokeInvitation('invitation/1');
    await client.listMembers('trip/1');
    await client.removeMember('trip/1', 'member/1');
    assert.equal(requests[0].url, 'http://api.test/trips/trip%2F1/invitations');
    assert.deepEqual(requests[1].data, { token: 'token/+value=' });
    assert.equal(requests[2].url, 'http://api.test/trips/trip%2F1/invitations?status=pending');
    assert.deepEqual(requests[3].data, { decision: 'approved' });
    assert.equal(requests[4].url, 'http://api.test/invitations/invitation%2F1/revoke');
    assert.equal(requests[6].method, 'DELETE');
  });

  it('活动创建、更新、删除和完整排序发送真实字段', async () => {
    const requests: WxRequestOptions[] = [];
    const { client } = createHarness((options) => {
      requests.push(options);
      success(options, { data: [] });
    });
    await client.createActivity('trip-1', { tripDayId: 'day-1', title: '活动', placeId: null });
    await client.updateActivity('activity-1', { title: '修改', version: 2 });
    await client.deleteActivity('activity-1', 3);
    await client.reorderActivities('trip-1', 'day-1', ['a-2', 'a-1']);
    assert.equal(requests[0].url, 'http://api.test/trips/trip-1/activities');
    assert.deepEqual(requests[0].data, { tripDayId: 'day-1', title: '活动', placeId: null });
    assert.deepEqual(requests[1].data, { title: '修改', version: 2 });
    assert.deepEqual(requests[2].data, { version: 3 });
    assert.deepEqual(requests[3].data, { tripDayId: 'day-1', activityIds: ['a-2', 'a-1'] });
  });

  it('地点搜索编码城市与游标，手动地点不携带定位授权字段', async () => {
    const requests: WxRequestOptions[] = [];
    const { client } = createHarness((options) => {
      requests.push(options);
      success(options, { data: [], page: { nextCursor: null, hasMore: false } });
    });
    await client.searchPlaces('trip-1', '西 湖', '杭州', 'cursor/+=');
    await client.createPlace({
      tripId: 'trip-1',
      source: 'manual',
      name: '手动地点',
      coordinateSystem: 'WGS84',
      latitude: 48.85837,
      longitude: 2.294481,
    });
    assert.equal(
      requests[0].url,
      'http://api.test/places/search?tripId=trip-1&q=%E8%A5%BF%20%E6%B9%96&limit=10&city=%E6%9D%AD%E5%B7%9E&cursor=cursor%2F%2B%3D',
    );
    assert.deepEqual(requests[1].data, {
      tripId: 'trip-1',
      source: 'manual',
      name: '手动地点',
      coordinateSystem: 'WGS84',
      latitude: 48.85837,
      longitude: 2.294481,
    });
  });
});

describe('W05 历史与时间线 API', () => {
  it('历史编码游标、上限和对象筛选，响应保持服务端结构', async () => {
    const requests: WxRequestOptions[] = [];
    const response = {
      data: [
        {
          id: '9007199254740993',
          action: 'update',
          object: { type: 'activity', id: 'a1' },
          actor: null,
          requestId: null,
          createdAt: '2027-01-01T00:00:00.000Z',
          before: { title: '旧' },
          after: { title: '新' },
        },
      ],
      page: { nextCursor: null, hasMore: false },
    };
    const { client } = createHarness((options) => {
      requests.push(options);
      success(options, response);
    });
    const result = await client.listTripHistory('trip/1', {
      cursor: 'cursor/+value=',
      limit: 50,
      objectType: 'activity',
      objectId: 'activity/1',
    });
    assert.equal(
      requests[0].url,
      'http://api.test/trips/trip%2F1/history?limit=50&cursor=cursor%2F%2Bvalue%3D&objectType=activity&objectId=activity%2F1',
    );
    assert.equal(result.data[0].id, '9007199254740993');
    assert.equal(result, response);
  });

  it('回收站编码分类和游标，活动与打卡恢复走通用接口', async () => {
    const requests: WxRequestOptions[] = [];
    const { client } = createHarness((options) => {
      requests.push(options);
      success(options, { data: [], page: { nextCursor: null, hasMore: false }, trip: null });
    });
    await client.listTrash('trip/1', { objectType: 'checkin', cursor: 'next/+', limit: 20 });
    await client.restoreTrashObject('activity', 'activity/1');
    assert.equal(
      requests[0].url,
      'http://api.test/trips/trip%2F1/trash?limit=20&objectType=checkin&cursor=next%2F%2B',
    );
    assert.equal(requests[1].url, 'http://api.test/trash/activity/activity%2F1/restore');
    assert.equal(requests[1].method, 'POST');
  });

  it('统计使用真实 tripId 和可选含首尾日期范围', async () => {
    const requests: WxRequestOptions[] = [];
    const response = { days: 3, cities: 2, places: 4, checkins: 5, photos: 6, foodCheckins: 2 };
    const { client } = createHarness((options) => {
      requests.push(options);
      success(options, response);
    });
    assert.deepEqual(await client.getTripStats('trip/1'), response);
    await client.getTripStats('trip/1', { from: '2027-01-01', to: '2027-01-01' });
    assert.equal(requests[0].url, 'http://api.test/trips/trip%2F1/stats');
    assert.equal(
      requests[1].url,
      'http://api.test/trips/trip%2F1/stats?from=2027-01-01&to=2027-01-01',
    );
  });

  it('退出与所有权转让使用当前旅行路径和严格请求体', async () => {
    const requests: WxRequestOptions[] = [];
    const { client } = createHarness((options) => {
      requests.push(options);
      success(options, undefined, 204);
    });
    await client.leaveTrip('trip/1');
    await client.transferOwnership('trip/1', 'member/2');
    assert.equal(requests[0].url, 'http://api.test/trips/trip%2F1/leave');
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].data, undefined);
    assert.equal(requests[1].url, 'http://api.test/trips/trip%2F1/owner-transfer');
    assert.equal(requests[1].method, 'POST');
    assert.deepEqual(requests[1].data, { membershipId: 'member/2' });
  });

  it('注销预检与严格确认只使用当前会话，成功才清除本机会话', async () => {
    const requests: WxRequestOptions[] = [];
    const { client, storage } = createHarness((options) => {
      requests.push(options);
      if (options.url.endsWith('/me/cancel/preflight')) {
        success(options, { canCancel: true, ownedTrips: [] });
      } else {
        success(options, undefined, 204);
      }
    });
    assert.deepEqual(await client.getCancellationPreflight(), {
      canCancel: true,
      ownedTrips: [],
    });
    await client.cancelAccount();
    assert.equal(requests[0].url, 'http://api.test/me/cancel/preflight');
    assert.equal(requests[1].url, 'http://api.test/me/cancel');
    assert.equal(requests[1].method, 'POST');
    assert.deepEqual(requests[1].data, { confirmation: '注销账号' });
    assert.equal(storage.get(SESSION_STORAGE_KEY), undefined);

    const failed = createHarness((options) => {
      success(options, apiError('OWNER_TRANSFER_REQUIRED'), 409);
    });
    await assert.rejects(failed.client.cancelAccount());
    assert.deepEqual(failed.storage.get(SESSION_STORAGE_KEY), initialTokens);
  });

  it('时间线使用日期范围和游标，不改写或生成记录', async () => {
    const requests: WxRequestOptions[] = [];
    const response = { data: [], page: { nextCursor: null, hasMore: false } };
    const { client } = createHarness((options) => {
      requests.push(options);
      success(options, response);
    });
    await client.getTimeline('trip/1');
    await client.getTimeline('trip/1', {
      from: '2027-01-01',
      to: '2027-01-31',
      cursor: 'next/+',
      limit: 20,
    });
    assert.equal(requests[0].url, 'http://api.test/trips/trip%2F1/timeline?limit=20');
    assert.equal(
      requests[1].url,
      'http://api.test/trips/trip%2F1/timeline?limit=20&from=2027-01-01&to=2027-01-31&cursor=next%2F%2B',
    );
  });
});
