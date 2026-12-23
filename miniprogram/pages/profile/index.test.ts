import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import {
  ApiError,
  apiClient,
  type AuthUser,
  type CancellationPreflight,
  type Trip,
  type TripSection,
} from '../../services/api';

interface ProfileHarness {
  data: {
    loggedIn: boolean;
    loading: boolean;
    saving: boolean;
    tripsLoading: boolean;
    loadingMore: boolean;
    hasMoreTrips: boolean;
    nickname: string;
    avatarUrl: string;
    trips: Trip[];
    errorMessage: string;
    successMessage: string;
    cancelVisible: boolean;
    cancelling: boolean;
    cancelPreflight: CancellationPreflight | null;
    confirmation: string;
  };
  tripCursors: Map<TripSection, string | null>;
  setData(patch: Record<string, unknown>): void;
  restoreSession(): Promise<void>;
  saveProfile(): Promise<void>;
  loadMoreTrips(): Promise<void>;
  prepareCancellation(): Promise<void>;
  confirmCancellation(): Promise<void>;
}

const user: AuthUser = {
  id: 'user-1',
  nickname: '真实昵称',
  avatarUrl: null,
  status: 'active',
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
};

function trip(id: string, name: string): Trip {
  return {
    id,
    name,
    destinationName: '杭州',
    startDate: '2027-01-01',
    endDate: '2027-01-02',
    status: 'upcoming',
    archivedAt: null,
    createdBy: 'owner',
    version: 1,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  };
}

let definition: ProfileHarness;
let session = true;
let clearCalls = 0;
const original = {
  getMe: apiClient.getMe,
  updateMe: apiClient.updateMe,
  listTrips: apiClient.listTrips,
  getCancellationPreflight: apiClient.getCancellationPreflight,
  cancelAccount: apiClient.cancelAccount,
  hasSession: apiClient.hasSession,
  clearSession: apiClient.clearSession,
};

before(async () => {
  (globalThis as unknown as Record<string, unknown>).wx = {
    navigateTo: () => undefined,
  };
  (globalThis as unknown as Record<string, unknown>).Page = (value: ProfileHarness) => {
    definition = value;
  };
  apiClient.hasSession = () => session;
  apiClient.clearSession = () => {
    clearCalls += 1;
    session = false;
  };
  await import('./index');
});

beforeEach(() => {
  session = true;
  clearCalls = 0;
  apiClient.getMe = async () => user;
  apiClient.updateMe = async (input) => ({ ...user, ...input });
  apiClient.listTrips = async () => ({ data: [], page: { nextCursor: null, hasMore: false } });
  apiClient.getCancellationPreflight = async () => ({ canCancel: true, ownedTrips: [] });
  apiClient.cancelAccount = async () => {
    apiClient.clearSession();
  };
});

after(() => {
  Object.assign(apiClient, original);
});

function harness(): ProfileHarness {
  const page = Object.create(definition) as ProfileHarness;
  page.data = structuredClone(definition.data);
  page.tripCursors = new Map();
  page.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return page;
}

describe('小程序“我的”真实资料、旅行与注销', () => {
  it('读取并编辑本人白名单资料，参与旅行来自真实接口且长列表分页去重', async () => {
    const sections: TripSection[] = [];
    apiClient.listTrips = async (section, cursor) => {
      sections.push(section);
      if (section === 'active' && !cursor) {
        return { data: [trip('trip-1', '第一段')], page: { nextCursor: 'next', hasMore: true } };
      }
      if (section === 'active' && cursor) {
        return {
          data: [trip('trip-1', '第一段'), trip('trip-2', '第二段')],
          page: { nextCursor: null, hasMore: false },
        };
      }
      if (section === 'archived' && !cursor) {
        return { data: [trip('trip-3', '已归档')], page: { nextCursor: null, hasMore: false } };
      }
      return { data: [], page: { nextCursor: null, hasMore: false } };
    };
    const page = harness();
    await page.restoreSession();
    assert.equal(page.data.nickname, '真实昵称');
    assert.deepEqual(page.data.trips.map((item) => item.id).sort(), ['trip-1', 'trip-3']);
    assert.equal(page.data.hasMoreTrips, true);
    await page.loadMoreTrips();
    assert.deepEqual(page.data.trips.map((item) => item.id).sort(), ['trip-1', 'trip-2', 'trip-3']);
    assert.deepEqual([...new Set(sections)].sort(), ['active', 'archived', 'completed']);

    let submitted: unknown;
    apiClient.updateMe = async (input) => {
      submitted = input;
      return {
        ...user,
        nickname: input.nickname ?? user.nickname,
        avatarUrl: input.avatarUrl ?? null,
      };
    };
    page.setData({ nickname: '新昵称', avatarUrl: 'https://example.com/avatar.png' });
    await page.saveProfile();
    assert.deepEqual(submitted, {
      nickname: '新昵称',
      avatarUrl: 'https://example.com/avatar.png',
    });
    assert.equal(page.data.successMessage.includes('历史快照保持不变'), true);
    assert.equal(JSON.stringify(page.data).includes('openid'), false);
    assert.equal(JSON.stringify(page.data).includes('accessToken'), false);
  });

  it('注销预检展示多旅行动作，未满足前置不能提交', async () => {
    apiClient.getCancellationPreflight = async () => ({
      canCancel: false,
      ownedTrips: [
        {
          tripId: 'trip-owned',
          name: '自有旅行',
          activeMemberCount: 2,
          requiredAction: 'transfer' as const,
        },
      ],
    });
    let cancelCalls = 0;
    apiClient.cancelAccount = async () => {
      cancelCalls += 1;
    };
    const page = harness();
    page.setData({ loggedIn: true });
    await page.prepareCancellation();
    assert.equal(page.data.cancelVisible, true);
    assert.equal(page.data.cancelPreflight?.canCancel, false);
    assert.equal(page.data.cancelPreflight?.ownedTrips[0].requiredAction, 'transfer');
    page.setData({ confirmation: '注销账号' });
    await page.confirmCancellation();
    assert.equal(cancelCalls, 0);
    assert.equal(session, true);
  });

  it('严格确认并防重复提交，注销成功清除本机会话并展示完成状态', async () => {
    let finish: (() => void) | undefined;
    let cancelCalls = 0;
    apiClient.cancelAccount = async () => {
      cancelCalls += 1;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      apiClient.clearSession();
    };
    const page = harness();
    page.setData({ loggedIn: true });
    await page.prepareCancellation();
    page.setData({ confirmation: '确认注销' });
    await page.confirmCancellation();
    assert.equal(cancelCalls, 0);
    page.setData({ confirmation: '注销账号' });
    const first = page.confirmCancellation();
    const second = page.confirmCancellation();
    assert.equal(cancelCalls, 1);
    assert.equal(page.data.cancelling, true);
    finish?.();
    await Promise.all([first, second]);
    assert.equal(page.data.loggedIn, false);
    assert.equal(page.data.cancelVisible, false);
    assert.equal(page.data.errorMessage, '账号已注销，本机会话已清除');
    assert.equal(clearCalls, 1);
  });

  it('只有已注销账号的 403 清会话，普通权限 403 保留会话且可重试', async () => {
    apiClient.getMe = async () => {
      throw new ApiError('FORBIDDEN', '只有所有者可操作', 403);
    };
    const ordinary = harness();
    await ordinary.restoreSession();
    assert.equal(clearCalls, 0);
    assert.equal(session, true);
    assert.equal(ordinary.data.errorMessage, '只有所有者可操作');

    apiClient.getMe = async () => {
      throw new ApiError('ACCOUNT_CANCELLED', '账号已注销', 403);
    };
    const cancelled = harness();
    await cancelled.restoreSession();
    assert.equal(clearCalls, 1);
    assert.equal(session, false);
    assert.equal(cancelled.data.loggedIn, false);
  });
});
