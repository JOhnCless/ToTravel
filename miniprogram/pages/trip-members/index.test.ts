import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import {
  ApiError,
  apiClient,
  type AuthUser,
  type PendingInvitation,
  type Trip,
  type TripMember,
} from '../../services/api';

type MemberView = TripMember & { initial: string; roleLabel: string };

interface MembersHarness {
  data: {
    tripId: string;
    tripName: string;
    isOwner: boolean;
    currentMembershipId: string;
    members: MemberView[];
    pending: PendingInvitation[];
    shareToken: string;
    shareExpiresAt: string;
    loading: boolean;
    busy: boolean;
    errorMessage: string;
  };
  generation: number;
  setData(patch: Record<string, unknown>): void;
  onLoad(options: Record<string, string>): void;
  load(): Promise<void>;
  leave(): void;
  confirmLeave(): Promise<void>;
  transfer(event: WechatMiniprogram.TouchEvent): void;
  confirmTransfer(membershipId: string): Promise<void>;
}

const user: AuthUser = {
  id: 'user-current',
  nickname: '当前用户',
  avatarUrl: null,
  status: 'active',
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
};

const trip: Trip = {
  id: 'trip-1',
  name: '角色测试旅行',
  destinationName: '杭州',
  startDate: '2027-01-01',
  endDate: '2027-01-02',
  status: 'upcoming',
  archivedAt: null,
  createdBy: 'original-owner',
  version: 1,
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
};

const currentOwner: TripMember = {
  id: 'membership-current',
  userId: user.id,
  role: 'owner',
  nickname: user.nickname,
  avatarUrl: null,
  joinedAt: '2027-01-01T00:00:00.000Z',
};
const target: TripMember = {
  id: 'membership-target',
  userId: 'user-target',
  role: 'member',
  nickname: '目标成员',
  avatarUrl: null,
  joinedAt: '2027-01-01T01:00:00.000Z',
};

let definition: MembersHarness;
let modalContent = '';
let navigateBackCalls = 0;
let pendingCalls = 0;
const originalMethods = {
  getTrip: apiClient.getTrip,
  getMe: apiClient.getMe,
  listMembers: apiClient.listMembers,
  listPendingInvitations: apiClient.listPendingInvitations,
  leaveTrip: apiClient.leaveTrip,
  transferOwnership: apiClient.transferOwnership,
  hasSession: apiClient.hasSession,
};

before(async () => {
  (globalThis as unknown as Record<string, unknown>).wx = {
    switchTab: () => undefined,
    navigateBack: () => {
      navigateBackCalls += 1;
    },
    showToast: () => undefined,
    showModal: (options: { content: string; success(result: { confirm: boolean }): void }) => {
      modalContent = options.content;
      options.success({ confirm: true });
    },
  };
  (globalThis as unknown as Record<string, unknown>).Page = (value: MembersHarness) => {
    definition = value;
  };
  apiClient.hasSession = () => true;
  await import('./index');
});

beforeEach(() => {
  modalContent = '';
  navigateBackCalls = 0;
  pendingCalls = 0;
  apiClient.getTrip = async () => trip;
  apiClient.getMe = async () => user;
  apiClient.listMembers = async () => [currentOwner, target];
  apiClient.listPendingInvitations = async () => {
    pendingCalls += 1;
    return [];
  };
});

after(() => {
  Object.assign(apiClient, originalMethods);
});

function harness(): MembersHarness {
  const page = Object.create(definition) as MembersHarness;
  page.data = structuredClone(definition.data);
  page.generation = 0;
  page.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return page;
}

function memberEvent(id: string, nickname = '目标成员'): WechatMiniprogram.TouchEvent {
  return {
    currentTarget: { dataset: { id, nickname } },
  } as unknown as WechatMiniprogram.TouchEvent;
}

describe('小程序成员退出与所有权转让', () => {
  it('所有者视图只依据当前 membership.role，不再依据 createdBy', async () => {
    const ownerPage = harness();
    ownerPage.onLoad({ tripId: trip.id });
    await ownerPage.load();
    assert.equal(ownerPage.data.isOwner, true);
    assert.equal(ownerPage.data.currentMembershipId, currentOwner.id);
    assert.equal(pendingCalls, 1);

    apiClient.getTrip = async () => ({ ...trip, createdBy: user.id });
    apiClient.listMembers = async () => [{ ...currentOwner, role: 'member' }, target];
    const memberPage = harness();
    memberPage.onLoad({ tripId: trip.id });
    await memberPage.load();
    assert.equal(memberPage.data.isOwner, false);
    assert.equal(memberPage.data.currentMembershipId, currentOwner.id);
    assert.equal(pendingCalls, 1);
  });

  it('选择目标后二次确认，防重复提交并在成功后刷新为普通成员视图', async () => {
    const page = harness();
    await page.load();
    page.setData({ tripId: trip.id });
    let finishTransfer: (() => void) | undefined;
    let transferCalls = 0;
    apiClient.transferOwnership = async (_tripId, membershipId) => {
      assert.equal(membershipId, target.id);
      transferCalls += 1;
      await new Promise<void>((resolve) => {
        finishTransfer = resolve;
      });
    };
    apiClient.listMembers = async () => [
      { ...currentOwner, role: 'member' },
      { ...target, role: 'owner' },
    ];
    page.transfer(memberEvent(target.id));
    page.transfer(memberEvent(target.id));
    assert.equal(transferCalls, 1);
    assert.match(modalContent, /目标成员/);
    assert.match(modalContent, /普通成员/);
    assert.equal(page.data.busy, true);
    finishTransfer?.();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.data.isOwner, false);
    assert.equal(page.data.busy, false);
    assert.equal(page.data.errorMessage, '');
    assert.equal(pendingCalls, 1);
  });

  it('非法目标不会请求，失败保留页面并可重试', async () => {
    const page = harness();
    await page.load();
    page.setData({ tripId: trip.id });
    let calls = 0;
    apiClient.transferOwnership = async () => {
      calls += 1;
      throw new ApiError('INVALID_OWNER_TRANSFER_TARGET', '目标成员已不可用', 409);
    };
    page.transfer(memberEvent('not-a-member'));
    assert.equal(calls, 0);
    await page.confirmTransfer(target.id);
    assert.equal(calls, 1);
    assert.equal(page.data.errorMessage, '状态已变化，请刷新后重试');
    assert.equal(page.data.busy, false);
    apiClient.transferOwnership = async () => {
      calls += 1;
    };
    await page.confirmTransfer(target.id);
    assert.equal(calls, 2);
    assert.equal(page.data.errorMessage, '');
  });

  it('普通成员退出需二次确认、重复点击只发一次且成功后返回刷新上一页', async () => {
    apiClient.listMembers = async () => [{ ...currentOwner, role: 'member' }, target];
    const page = harness();
    await page.load();
    page.setData({ tripId: trip.id });
    let finishLeave: (() => void) | undefined;
    let leaveCalls = 0;
    apiClient.leaveTrip = async () => {
      leaveCalls += 1;
      await new Promise<void>((resolve) => {
        finishLeave = resolve;
      });
    };
    page.leave();
    page.leave();
    assert.equal(leaveCalls, 1);
    assert.match(modalContent, /内容会保留/);
    assert.equal(page.data.busy, true);
    finishLeave?.();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(navigateBackCalls, 1);
    assert.equal(page.data.busy, false);
  });

  it('退出失败不误返回，可直接重试；所有者前端不绕过转让前置条件', async () => {
    apiClient.listMembers = async () => [{ ...currentOwner, role: 'member' }, target];
    const page = harness();
    await page.load();
    page.setData({ tripId: trip.id });
    let calls = 0;
    apiClient.leaveTrip = async () => {
      calls += 1;
      if (calls === 1) throw new ApiError('NETWORK_ERROR', '网络失败', 0);
    };
    await page.confirmLeave();
    assert.equal(navigateBackCalls, 0);
    assert.equal(page.data.errorMessage, '网络失败');
    await page.confirmLeave();
    assert.equal(calls, 2);
    assert.equal(navigateBackCalls, 1);

    const ownerPage = harness();
    await ownerPage.load();
    ownerPage.setData({ tripId: trip.id, isOwner: true, currentMembershipId: currentOwner.id });
    await ownerPage.confirmLeave();
    assert.equal(calls, 2);
    ownerPage.leave();
    assert.equal(calls, 2);
  });
});
