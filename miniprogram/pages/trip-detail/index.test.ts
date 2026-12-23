import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { apiClient, type AuthUser, type Trip, type TripMember } from '../../services/api';
import type { TripView } from '../../services/trip-view';

interface DetailHarness {
  data: {
    tripId: string;
    trip: TripView | null;
    isOwner: boolean;
  };
  loadGeneration: number;
  setData(patch: Record<string, unknown>): void;
  onLoad(options: Record<string, string>): void;
  loadTrip(): Promise<void>;
  openTrash(): void;
}

const user: AuthUser = {
  id: 'current-user',
  nickname: '当前用户',
  avatarUrl: null,
  status: 'active',
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
};
const trip: Trip = {
  id: 'trip-1',
  name: '角色旅行',
  destinationName: '杭州',
  startDate: '2027-01-01',
  endDate: '2027-01-01',
  status: 'upcoming',
  archivedAt: null,
  createdBy: 'someone-else',
  version: 1,
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
};
const membership: TripMember = {
  id: 'membership-current',
  userId: user.id,
  role: 'owner',
  nickname: user.nickname,
  avatarUrl: null,
  joinedAt: '2027-01-01T00:00:00.000Z',
};

let definition: DetailHarness;
let navigated = '';
const originalMethods = {
  getTrip: apiClient.getTrip,
  getTripDays: apiClient.getTripDays,
  getMe: apiClient.getMe,
  listMembers: apiClient.listMembers,
  listCheckins: apiClient.listCheckins,
};

before(async () => {
  (globalThis as unknown as Record<string, unknown>).wx = {
    switchTab: () => undefined,
    navigateTo: ({ url }: { url: string }) => {
      navigated = url;
    },
  };
  (globalThis as unknown as Record<string, unknown>).Page = (value: DetailHarness) => {
    definition = value;
  };
  apiClient.getTrip = async () => trip;
  apiClient.getTripDays = async () => [];
  apiClient.getMe = async () => user;
  apiClient.listCheckins = async () => ({ data: [], page: { nextCursor: null, hasMore: false } });
  await import('./index');
});

after(() => {
  Object.assign(apiClient, originalMethods);
});

function harness(): DetailHarness {
  const page = Object.create(definition) as DetailHarness;
  page.data = structuredClone(definition.data);
  page.loadGeneration = 0;
  page.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return page;
}

describe('小程序旅行详情当前角色', () => {
  it('createdBy 不是本人时仍按当前 owner membership 显示所有者能力', async () => {
    apiClient.listMembers = async () => [membership];
    const page = harness();
    page.onLoad({ tripId: trip.id });
    await page.loadTrip();
    assert.equal(page.data.isOwner, true);
    page.openTrash();
    assert.match(navigated, /pages\/trash\/index/);
  });

  it('createdBy 是本人但已降级时立即隐藏所有者能力', async () => {
    apiClient.getTrip = async () => ({ ...trip, createdBy: user.id });
    apiClient.listMembers = async () => [{ ...membership, role: 'member' }];
    const page = harness();
    page.onLoad({ tripId: trip.id });
    await page.loadTrip();
    assert.equal(page.data.isOwner, false);
    navigated = '';
    page.openTrash();
    assert.equal(navigated, '');
  });
});
