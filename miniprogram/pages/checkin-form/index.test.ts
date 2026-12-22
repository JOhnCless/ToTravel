import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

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
    latestLoading: boolean;
    errorMessage: string;
    showConflict: boolean;
    hasConflictSnapshot: boolean;
    conflictRows: {
      key: string;
      before: string;
      after: string;
      added: string[];
      removed: string[];
    }[];
    photos: {
      localId: string;
      path: string;
      fileName: string;
      mimeType: 'image/jpeg';
      sizeBytes: number;
      status: 'uploaded';
      target?: { photoId: string; objectKey: string; uploadUrl: string; expiresAt: string };
    }[];
    companionMembershipIds: string[];
  };
  conflictSnapshot: { local: Record<string, unknown>; current: unknown } | null;
  setData(patch: Record<string, unknown>): void;
  onLoad(options: Record<string, string>): void;
  save(): Promise<void>;
  viewLatest(): Promise<void>;
  removePhoto(event: WechatMiniprogram.TouchEvent): Promise<void>;
  confirmDelete(): Promise<void>;
  reviewConflict(): void;
  openHistory(): void;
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
let navigated = '';
const storage = new Map<string, unknown>();
const originalDays = apiClient.getTripDays;
const originalMembers = apiClient.listMembers;
const originalGet = apiClient.getCheckin;
const originalUpdate = apiClient.updateCheckin;
const originalCreate = apiClient.createCheckin;
const originalDeletePhoto = apiClient.deleteCheckinPhoto;
const originalDelete = apiClient.deleteCheckin;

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
    navigateTo: ({ url }: { url: string }) => {
      navigated = url;
    },
  };
  (globalThis as unknown as Record<string, unknown>).Page = (value: FormHarness) => {
    definition = value;
  };
  await import('./index');
});

beforeEach(() => {
  storage.clear();
  switched = '';
  navigated = '';
});

after(() => {
  apiClient.getTripDays = originalDays;
  apiClient.listMembers = originalMembers;
  apiClient.getCheckin = originalGet;
  apiClient.updateCheckin = originalUpdate;
  apiClient.createCheckin = originalCreate;
  apiClient.deleteCheckinPhoto = originalDeletePhoto;
  apiClient.deleteCheckin = originalDelete;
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
    assert.equal(page.data.hasConflictSnapshot, true);
    assert.equal(page.data.version, 2);
    const titleRow = page.data.conflictRows.find((row) => row.key === 'title');
    assert.equal(titleRow?.before, '尚未保存的本机输入');
    assert.equal(titleRow?.after, '服务端标题');
    assert.equal(reads, 1);
    await page.viewLatest();
    assert.equal(reads, 2);
    assert.equal(page.data.title, '服务端标题');
    assert.equal(page.data.showConflict, false);
    assert.equal(page.data.hasConflictSnapshot, true);
    assert.equal(page.conflictSnapshot?.local.title, '尚未保存的本机输入');
    page.reviewConflict();
    assert.equal(page.data.showConflict, true);
    page.openHistory();
    assert.equal(
      navigated,
      '/pages/trip-history/index?tripId=trip-1&objectType=checkin&objectId=checkin-1',
    );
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

  it('编辑页首次加载即 401 且不脏时不留空白草稿，重新进入仍加载服务端对象', async () => {
    apiClient.getTripDays = async () => {
      throw new ApiError('UNAUTHORIZED', '未登录', 401);
    };
    apiClient.listMembers = async () => [];
    apiClient.getCheckin = async () => checkin;
    const first = harness();
    first.onLoad({ tripId: 'trip-1', checkinId: 'checkin-1' });
    await settle();
    assert.equal(switched, '/pages/profile/index');
    assert.equal(storage.size, 0);

    switched = '';
    apiClient.getTripDays = async () => [
      { id: 'day-1', date: '2027-01-01', outOfRange: false, activities: [] },
    ];
    const reopened = harness();
    reopened.onLoad({ tripId: 'trip-1', checkinId: 'checkin-1' });
    await settle();
    assert.equal(reopened.data.title, '服务端标题');
    assert.equal(reopened.data.version, 2);
    assert.equal(storage.size, 0);
  });

  it('首次加载 pending 期间有输入时，401 仍保存真实修改', async () => {
    let rejectDays: (error: ApiError) => void = () => undefined;
    apiClient.getTripDays = async () =>
      new Promise<never>((_resolve, reject) => {
        rejectDays = reject;
      });
    apiClient.listMembers = async () => [];
    apiClient.getCheckin = async () => checkin;
    const page = harness();
    page.onLoad({ tripId: 'trip-1', checkinId: 'checkin-1' });
    page.setData({ title: '登录前已输入' });
    rejectDays(new ApiError('UNAUTHORIZED', '未登录', 401));
    await settle();
    assert.equal(switched, '/pages/profile/index');
    const draft = [...storage.values()][0] as { input: { title: string } };
    assert.equal(draft.input.title, '登录前已输入');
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

  it('照片删除 409 保留本地照片、表单和旧版本，差异来自 current', async () => {
    let latestReads = 0;
    const latest: Checkin = {
      ...checkin,
      title: '他人最新标题',
      companions: [
        { membershipId: 'member-2', userId: 'user-2', nickname: '新同伴', avatarUrl: null },
      ],
      photos: [],
      version: 3,
    };
    apiClient.deleteCheckinPhoto = async () => {
      throw new ApiError('VERSION_CONFLICT', '冲突', 409, undefined, latest);
    };
    apiClient.getCheckin = async () => {
      latestReads += 1;
      return latest;
    };
    const page = harness();
    page.setData({
      tripId: 'trip-1',
      checkinId: 'checkin-1',
      title: '我的标题',
      placeId: 'place-1',
      version: 2,
      companionMembershipIds: ['member-1'],
      photos: [
        {
          localId: 'photo-1',
          path: 'local.jpg',
          fileName: 'photo.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 100,
          status: 'uploaded',
          target: { photoId: 'photo-1', objectKey: '', uploadUrl: '', expiresAt: '' },
        },
      ],
    });
    await page.removePhoto({
      currentTarget: { dataset: { localId: 'photo-1' } },
    } as unknown as WechatMiniprogram.TouchEvent);
    assert.equal(page.data.photos.length, 1);
    assert.equal(page.data.title, '我的标题');
    assert.equal(page.data.version, 2);
    assert.equal(page.data.showConflict, true);
    assert.equal(latestReads, 0);
    assert.deepEqual(
      page.data.conflictRows.find((row) => row.key === 'photoCount')?.before,
      '1 张',
    );
    assert.deepEqual(
      page.data.conflictRows.find((row) => row.key === 'companionMembershipIds')?.added,
      ['member-2'],
    );
    await page.viewLatest();
    assert.equal(latestReads, 1);
    assert.equal(page.data.version, 3);
    assert.equal(page.data.hasConflictSnapshot, true);
    assert.equal(page.conflictSnapshot?.local.title, '我的标题');
  });

  it('打卡删除 409 显示差异且不自动重试，403/404 不当作冲突', async () => {
    let deleteCalls = 0;
    apiClient.deleteCheckin = async () => {
      deleteCalls += 1;
      throw new ApiError('VERSION_CONFLICT', '冲突', 409, undefined, {
        ...checkin,
        title: '最新打卡',
      });
    };
    const page = harness();
    page.setData({ tripId: 'trip-1', checkinId: 'checkin-1', title: '我的打卡', version: 2 });
    await page.confirmDelete();
    assert.equal(deleteCalls, 1);
    assert.equal(page.data.showConflict, true);
    assert.equal(page.data.version, 2);
    assert.equal(page.data.title, '我的打卡');
    assert.equal(page.data.conflictRows.find((row) => row.key === 'title')?.after, '最新打卡');

    for (const statusCode of [401, 403, 404]) {
      apiClient.updateCheckin = async () => {
        throw new ApiError('REQUEST_FAILED', '非冲突', statusCode, undefined, checkin);
      };
      const ordinary = harness();
      ordinary.setData({
        tripId: 'trip-1',
        checkinId: 'checkin-1',
        title: '本地',
        placeId: 'place-1',
        version: 2,
        photos: [
          {
            localId: 'photo-1',
            path: 'local.jpg',
            fileName: 'photo.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: 100,
            status: 'uploaded',
          },
        ],
      });
      await ordinary.save();
      assert.equal(ordinary.data.showConflict, false);
      assert.equal(ordinary.data.hasConflictSnapshot, false);
      assert.equal(ordinary.data.version, 2);
    }
  });

  it('重复保存只有一个 409 请求，查看前不刷新对象', async () => {
    let rejectSave: (error: ApiError) => void = () => undefined;
    let calls = 0;
    apiClient.updateCheckin = async () => {
      calls += 1;
      return new Promise<Checkin>((_resolve, reject) => {
        rejectSave = reject;
      });
    };
    const page = harness();
    page.setData({
      tripId: 'trip-1',
      checkinId: 'checkin-1',
      title: '本地',
      placeId: 'place-1',
      version: 2,
      photos: [
        {
          localId: 'photo-1',
          path: 'local.jpg',
          fileName: 'photo.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 100,
          status: 'uploaded',
        },
      ],
    });
    const first = page.save();
    await page.save();
    assert.equal(calls, 1);
    rejectSave(new ApiError('VERSION_CONFLICT', '冲突', 409, undefined, checkin));
    await first;
    assert.equal(calls, 1);
    assert.equal(page.data.showConflict, true);
    assert.equal(page.data.version, 2);
  });

  it('查看最新防重入，pending 期间的新输入不被响应覆盖且不能保存', async () => {
    let resolveLatest: (value: Checkin) => void = () => undefined;
    let reads = 0;
    let updates = 0;
    apiClient.getCheckin = async () => {
      reads += 1;
      return new Promise<Checkin>((resolve) => {
        resolveLatest = resolve;
      });
    };
    apiClient.updateCheckin = async () => {
      updates += 1;
      return checkin;
    };
    const page = harness();
    page.setData({
      tripId: 'trip-1',
      checkinId: 'checkin-1',
      title: '请求前输入',
      placeId: 'place-1',
      version: 2,
      showConflict: true,
    });
    const first = page.viewLatest();
    await page.viewLatest();
    await page.save();
    assert.equal(reads, 1);
    assert.equal(updates, 0);
    assert.equal(page.data.latestLoading, true);
    page.setData({ title: 'pending 期间的新输入' });
    resolveLatest({ ...checkin, title: '服务端响应' });
    await first;
    assert.equal(page.data.title, 'pending 期间的新输入');
    assert.equal(page.data.latestLoading, false);
    assert.equal(page.data.showConflict, true);
    assert.match(page.data.errorMessage, /未覆盖/);
    const draft = [...storage.values()][0] as { input: { title: string } };
    assert.equal(draft.input.title, 'pending 期间的新输入');
  });

  it('新建遇到非版本 409 只显示普通错误，不生成虚假差异或提示查看最新', async () => {
    let reads = 0;
    apiClient.createCheckin = async () => {
      throw new ApiError('IDEMPOTENCY_KEY_REUSED', '幂等键已复用', 409, undefined, checkin);
    };
    apiClient.getCheckin = async () => {
      reads += 1;
      return checkin;
    };
    const page = harness();
    page.setData({
      tripId: 'trip-1',
      title: '新建打卡',
      placeId: 'place-1',
      photos: [
        {
          localId: 'photo-1',
          path: 'local.jpg',
          fileName: 'photo.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 100,
          status: 'uploaded',
        },
      ],
    });
    await page.save();
    assert.equal(page.data.showConflict, false);
    assert.equal(page.data.hasConflictSnapshot, false);
    assert.deepEqual(page.data.conflictRows, []);
    assert.equal(page.data.errorMessage, '幂等键已复用');
    assert.equal(reads, 0);
    assert.equal(switched, '');
  });

  it('查看最新、照片删除和打卡删除最终 401 均先保存草稿再跳登录', async () => {
    const photos = [
      {
        localId: 'photo-1',
        path: 'local.jpg',
        fileName: 'photo.jpg',
        mimeType: 'image/jpeg' as const,
        sizeBytes: 100,
        status: 'uploaded' as const,
        target: { photoId: 'photo-1', objectKey: '', uploadUrl: '', expiresAt: '' },
      },
    ];
    apiClient.getCheckin = async () => {
      throw new ApiError('UNAUTHORIZED', '未登录', 401);
    };
    const latest = harness();
    latest.setData({
      tripId: 'trip-1',
      checkinId: 'checkin-1',
      title: '查看最新前草稿',
      placeId: 'place-1',
      photos,
    });
    await latest.viewLatest();
    assert.equal(switched, '/pages/profile/index');
    assert.equal(latest.data.latestLoading, false);
    assert.equal(
      ([...storage.values()][0] as { input: { title: string } }).input.title,
      '查看最新前草稿',
    );

    switched = '';
    storage.clear();
    apiClient.deleteCheckinPhoto = async () => {
      throw new ApiError('UNAUTHORIZED', '未登录', 401);
    };
    const photo = harness();
    photo.setData({
      tripId: 'trip-1',
      checkinId: 'checkin-1',
      title: '删照片前草稿',
      placeId: 'place-1',
      version: 2,
      photos,
    });
    await photo.removePhoto({
      currentTarget: { dataset: { localId: 'photo-1' } },
    } as unknown as WechatMiniprogram.TouchEvent);
    assert.equal(switched, '/pages/profile/index');
    assert.equal(photo.data.photos.length, 1);
    assert.equal(
      ([...storage.values()][0] as { input: { title: string } }).input.title,
      '删照片前草稿',
    );

    switched = '';
    storage.clear();
    apiClient.deleteCheckin = async () => {
      throw new ApiError('UNAUTHORIZED', '未登录', 401);
    };
    const deletion = harness();
    deletion.setData({
      tripId: 'trip-1',
      checkinId: 'checkin-1',
      title: '删除前草稿',
      placeId: 'place-1',
      version: 2,
      photos,
    });
    await deletion.confirmDelete();
    assert.equal(switched, '/pages/profile/index');
    assert.equal(deletion.data.saving, false);
    assert.equal(
      ([...storage.values()][0] as { input: { title: string } }).input.title,
      '删除前草稿',
    );
  });

  it('打卡删除的 403/404 和其他 409 保持普通错误', async () => {
    for (const error of [
      new ApiError('FORBIDDEN', '无权删除', 403, undefined, checkin),
      new ApiError('NOT_FOUND', '打卡不存在', 404, undefined, checkin),
      new ApiError('IDEMPOTENCY_KEY_REUSED', '幂等键已复用', 409, undefined, checkin),
    ]) {
      apiClient.deleteCheckin = async () => {
        throw error;
      };
      const page = harness();
      page.setData({ tripId: 'trip-1', checkinId: 'checkin-1', title: '本地', version: 2 });
      await page.confirmDelete();
      assert.equal(page.data.showConflict, false);
      assert.equal(page.data.hasConflictSnapshot, false);
      assert.deepEqual(page.data.conflictRows, []);
      assert.equal(page.data.errorMessage, error.message);
      assert.equal(switched, '');
    }
  });
});
