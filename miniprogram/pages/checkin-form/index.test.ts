import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { ApiError, apiClient, type Checkin } from '../../services/api';

interface FormHarness {
  data: {
    tripId: string;
    checkinId: string;
    tripDayId: string;
    activityId: string;
    title: string;
    note: string;
    placeId: string;
    version: number;
    saving: boolean;
    loading: boolean;
    errorMessage: string;
    showConflict: boolean;
    photos: {
      localId: string;
      path: string;
      fileName: string;
      mimeType: 'image/jpeg';
      sizeBytes: number;
      status: 'uploaded';
    }[];
    companionMembershipIds: string[];
  };
  setData(patch: Record<string, unknown>): void;
  onLoad(options: Record<string, string>): void;
  save(): Promise<void>;
  viewLatest(): Promise<void>;
}

const checkin: Checkin = {
  id: 'checkin-1',
  tripId: 'trip-1',
  tripDayId: 'day-1',
  activityId: 'activity-1',
  type: 'food',
  status: 'published',
  title: '服务端标题',
  note: '服务端笔记',
  rating: 4,
  placeId: 'place-1',
  occurredOn: '2027-01-01',
  occurredTimeLocal: '12:00',
  occurredTimezone: 'Asia/Shanghai',
  occurredAt: '2027-01-01T04:00:00.000Z',
  photos: [
    {
      id: 'photo-1',
      mimeType: 'image/jpeg',
      sizeBytes: 100,
      width: 100,
      height: 100,
      sortOrder: 0,
      status: 'uploaded',
      url: 'https://storage.test/read',
    },
  ],
  companions: [
    { membershipId: 'member-1', userId: 'user-1', nickname: '真实成员', avatarUrl: null },
  ],
  version: 2,
  createdBy: 'user-1',
  updatedBy: null,
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
};

let definition: FormHarness;
let switched = '';
const storage = new Map<string, unknown>();
const originalDays = apiClient.getTripDays;
const originalMembers = apiClient.listMembers;
const originalGet = apiClient.getCheckin;
const originalUpdate = apiClient.updateCheckin;
const originalCreate = apiClient.createCheckin;

before(async () => {
  (globalThis as unknown as Record<string, unknown>).wx = {
    getStorageSync: (key: string) => storage.get(key),
    setStorageSync: (key: string, value: unknown) => {
      storage.set(key, value);
    },
    removeStorageSync: (key: string) => {
      storage.delete(key);
    },
    switchTab: ({ url }: { url: string }) => {
      switched = url;
    },
    showToast: () => undefined,
    navigateBack: () => undefined,
    navigateTo: () => undefined,
  };
  (globalThis as unknown as Record<string, unknown>).Page = (value: FormHarness) => {
    definition = value;
  };
  await import('./index');
});

after(() => {
  apiClient.getTripDays = originalDays;
  apiClient.listMembers = originalMembers;
  apiClient.getCheckin = originalGet;
  apiClient.updateCheckin = originalUpdate;
  apiClient.createCheckin = originalCreate;
});

function harness(): FormHarness {
  const page = Object.create(definition) as FormHarness;
  page.data = structuredClone(definition.data);
  page.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return page;
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

describe('打卡表单真实数据与失败恢复', () => {
  it('编辑使用真实行程活动同伴，409 保留本机输入并主动查看最新', async () => {
    let reads = 0;
    apiClient.getTripDays = async () => [
      {
        id: 'day-1',
        date: '2027-01-01',
        outOfRange: false,
        activities: [
          { ...checkin, id: 'activity-1', title: '真实活动', tripDayId: 'day-1' } as never,
        ],
      },
    ];
    apiClient.listMembers = async () => [
      {
        id: 'member-1',
        userId: 'user-1',
        role: 'member',
        nickname: '真实成员',
        avatarUrl: null,
        joinedAt: 'now',
      },
    ];
    apiClient.getCheckin = async () => {
      reads += 1;
      return checkin;
    };
    apiClient.updateCheckin = async () => {
      throw new ApiError('VERSION_CONFLICT', '冲突', 409, 'request', checkin);
    };
    const page = harness();
    page.onLoad({ tripId: 'trip-1', checkinId: 'checkin-1' });
    await settle();
    assert.equal(page.data.title, '服务端标题');
    assert.equal(page.data.activityId, 'activity-1');
    assert.deepEqual(page.data.companionMembershipIds, ['member-1']);
    page.setData({ title: '尚未保存的本机输入' });
    await page.save();
    assert.equal(page.data.title, '尚未保存的本机输入');
    assert.equal(page.data.showConflict, true);
    assert.equal(reads, 1);
    await page.viewLatest();
    assert.equal(reads, 2);
    assert.equal(page.data.title, '服务端标题');
    assert.equal(page.data.showConflict, false);
  });

  it('创建遇到 401 保留真实文字图片和创建幂等键', async () => {
    switched = '';
    storage.clear();
    apiClient.getTripDays = async () => [
      { id: 'day-1', date: '2027-01-01', outOfRange: false, activities: [] },
    ];
    apiClient.listMembers = async () => [];
    let createKey = '';
    apiClient.createCheckin = async (_tripId, _input, key) => {
      createKey = key;
      throw new ApiError('UNAUTHORIZED', '未登录', 401);
    };
    const page = harness();
    page.onLoad({ tripId: 'trip-1', tripDayId: 'day-1' });
    await settle();
    page.setData({
      title: '离线片儿川',
      note: '保留这段文字',
      placeId: 'place-1',
      photos: [
        {
          localId: 'local-1',
          path: 'local.jpg',
          fileName: 'local.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 100,
          status: 'uploaded',
        },
      ],
    });
    await page.save();
    assert.equal(switched, '/pages/profile/index');
    assert.equal(page.data.title, '离线片儿川');
    assert.equal(page.data.note, '保留这段文字');
    const draft = [...storage.values()][0] as {
      createKey: string;
      input: { title: string };
      photos: unknown[];
    };
    assert.equal(draft.createKey, createKey);
    assert.equal(draft.input.title, '离线片儿川');
    assert.equal(draft.photos.length, 1);
    assert.equal(page.data.saving, false);
  });

  it('缺少真实地点或照片时不发请求', async () => {
    let calls = 0;
    apiClient.createCheckin = async () => {
      calls += 1;
      return checkin;
    };
    const page = harness();
    page.onLoad({ tripId: 'trip-1', tripDayId: 'day-1' });
    page.data.loading = false;
    page.setData({ title: '名称', placeId: '', photos: [] });
    await page.save();
    assert.equal(calls, 0);
    assert.match(page.data.errorMessage, /真实地点/);
  });
});
