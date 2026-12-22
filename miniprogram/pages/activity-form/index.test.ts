import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { ApiError, apiClient, type Activity } from '../../services/api';

interface FormHarness {
  data: {
    tripId: string;
    tripDayId: string;
    activityId: string;
    title: string;
    note: string;
    startTime: string;
    endTime: string;
    placeId: string;
    placeName: string;
    version: number;
    loading: boolean;
    latestLoading: boolean;
    saving: boolean;
    errorMessage: string;
    showConflict: boolean;
    hasConflictSnapshot: boolean;
    conflictRows: { key: string; before: string; after: string }[];
  };
  conflictSnapshot: { local: Record<string, unknown>; current: unknown } | null;
  setData(patch: Record<string, unknown>): void;
  onLoad(options: Record<string, string>): void;
  save(): Promise<void>;
  onInput(event: WechatMiniprogram.CustomEvent<{ value: string }>): void;
  viewLatest(): Promise<void>;
  reviewConflict(): void;
  openHistory(): void;
}

const activity: Activity = {
  id: 'activity-1',
  tripId: 'trip-1',
  tripDayId: 'day-1',
  title: '服务端标题',
  note: null,
  placeId: null,
  startTime: '09:00:00',
  endTime: '10:00:00',
  sortOrder: 0,
  outOfRange: false,
  version: 2,
  createdBy: 'owner',
  updatedBy: 'owner',
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
};
let definition: FormHarness;
let switched = '';
let navigated = '';
const originalGetDays = apiClient.getTripDays;
const originalUpdate = apiClient.updateActivity;
const originalCreate = apiClient.createActivity;

before(async () => {
  (globalThis as unknown as Record<string, unknown>).wx = {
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
  switched = '';
});
after(() => {
  apiClient.getTripDays = originalGetDays;
  apiClient.updateActivity = originalUpdate;
  apiClient.createActivity = originalCreate;
});

function harness(): FormHarness {
  const page = Object.create(definition) as FormHarness;
  page.data = structuredClone(definition.data);
  page.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return page;
}

describe('活动表单失败与冲突处理', () => {
  it('409 不自动覆盖本机输入，用户主动查看最新后才加载服务端对象', async () => {
    let reads = 0;
    apiClient.getTripDays = async () => {
      reads += 1;
      return [{ id: 'day-1', date: '2027-01-01', outOfRange: false, activities: [activity] }];
    };
    apiClient.updateActivity = async () => {
      throw new ApiError('VERSION_CONFLICT', '冲突', 409, 'request', activity);
    };
    const page = harness();
    page.onLoad({ tripId: 'trip-1', activityId: 'activity-1' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 1);
    page.setData({ title: '我尚未保存的输入', note: '保留这段备注' });
    await page.save();
    assert.equal(page.data.title, '我尚未保存的输入');
    assert.equal(page.data.note, '保留这段备注');
    assert.equal(page.data.showConflict, true);
    assert.equal(page.data.hasConflictSnapshot, true);
    assert.equal(page.data.version, 2);
    const titleRow = page.data.conflictRows.find((row) => row.key === 'title');
    assert.equal(titleRow?.before, '我尚未保存的输入');
    assert.equal(titleRow?.after, '服务端标题');
    assert.equal(reads, 1);
    page.viewLatest();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 2);
    assert.equal(page.data.title, '服务端标题');
    assert.equal(page.data.showConflict, false);
    assert.equal(page.data.hasConflictSnapshot, true);
    assert.equal(page.conflictSnapshot?.local.title, '我尚未保存的输入');
    page.reviewConflict();
    assert.equal(page.data.showConflict, true);
    page.openHistory();
    assert.equal(
      navigated,
      '/pages/trip-history/index?tripId=trip-1&objectType=activity&objectId=activity-1',
    );
  });

  it('新增遇到弱网时保留全部输入，401 才进入登录页', async () => {
    apiClient.createActivity = async () => {
      throw new ApiError('NETWORK_ERROR', '网络连接失败', 0);
    };
    const page = harness();
    page.onLoad({ tripId: 'trip-1', tripDayId: 'day-1' });
    page.setData({ title: '离线活动', note: '离线备注', startTime: '08:00', endTime: '09:00' });
    await page.save();
    assert.equal(page.data.title, '离线活动');
    assert.equal(page.data.note, '离线备注');
    assert.equal(page.data.startTime, '08:00');
    assert.equal(page.data.saving, false);
    assert.match(page.data.errorMessage, /输入已保留/);
    assert.equal(switched, '');

    apiClient.createActivity = async () => {
      throw new ApiError('UNAUTHORIZED', '未登录', 401);
    };
    await page.save();
    assert.equal(switched, '/pages/profile/index');
    assert.equal(page.data.title, '离线活动');
  });

  it('本地拒绝空标题和倒置时间，不发起请求', async () => {
    let calls = 0;
    apiClient.createActivity = async () => {
      calls += 1;
      return activity;
    };
    const page = harness();
    page.onLoad({ tripId: 'trip-1', tripDayId: 'day-1' });
    page.setData({ title: '   ' });
    await page.save();
    assert.equal(calls, 0);
    assert.match(page.data.errorMessage, /活动名称/);
    page.setData({ title: '活动', startTime: '12:00', endTime: '11:00' });
    await page.save();
    assert.equal(calls, 0);
    assert.match(page.data.errorMessage, /结束时间/);
  });

  it('403/404 不生成冲突差异，409 不自动重试且重复提交只有一次请求', async () => {
    for (const statusCode of [403, 404]) {
      let calls = 0;
      apiClient.updateActivity = async () => {
        calls += 1;
        throw new ApiError('REQUEST_FAILED', '请求失败', statusCode, undefined, activity);
      };
      const page = harness();
      page.setData({ tripId: 'trip-1', activityId: 'activity-1', title: '本地', version: 2 });
      await page.save();
      assert.equal(calls, 1);
      assert.equal(page.data.showConflict, false);
      assert.equal(page.data.hasConflictSnapshot, false);
      assert.equal(page.data.title, '本地');
    }

    let rejectSave: (error: ApiError) => void = () => undefined;
    let conflictCalls = 0;
    apiClient.updateActivity = async () => {
      conflictCalls += 1;
      return new Promise<Activity>((_resolve, reject) => {
        rejectSave = reject;
      });
    };
    const page = harness();
    page.setData({ tripId: 'trip-1', activityId: 'activity-1', title: '本地', version: 2 });
    const first = page.save();
    await page.save();
    assert.equal(conflictCalls, 1);
    rejectSave(new ApiError('VERSION_CONFLICT', '冲突', 409, undefined, activity));
    await first;
    assert.equal(conflictCalls, 1);
    assert.equal(page.data.version, 2);
    assert.equal(page.data.showConflict, true);
  });

  it('查看最新防重入，pending 期间的新输入不被覆盖且不能保存', async () => {
    let resolveLatest: (
      value: { id: string; date: string; outOfRange: boolean; activities: Activity[] }[],
    ) => void = () => undefined;
    let reads = 0;
    let updates = 0;
    apiClient.getTripDays = async () => {
      reads += 1;
      return new Promise((resolve) => {
        resolveLatest = resolve;
      });
    };
    apiClient.updateActivity = async () => {
      updates += 1;
      return activity;
    };
    const page = harness();
    page.setData({
      tripId: 'trip-1',
      activityId: 'activity-1',
      title: '请求前输入',
      note: '原备注',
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
    resolveLatest([
      {
        id: 'day-1',
        date: '2027-01-01',
        outOfRange: false,
        activities: [{ ...activity, title: '服务端响应' }],
      },
    ]);
    await first;
    assert.equal(page.data.title, 'pending 期间的新输入');
    assert.equal(page.data.note, '原备注');
    assert.equal(page.data.latestLoading, false);
    assert.equal(page.data.showConflict, true);
    assert.match(page.data.errorMessage, /未覆盖/);
  });

  it('首次加载 pending 输入不被接受，加载后使用真实版本保存并可恢复冲突', async () => {
    let resolveInitial: (
      value: { id: string; date: string; outOfRange: boolean; activities: Activity[] }[],
    ) => void = () => undefined;
    apiClient.getTripDays = async () =>
      new Promise((resolve) => {
        resolveInitial = resolve;
      });
    const page = harness();
    page.onLoad({ tripId: 'trip-1', activityId: 'activity-1' });
    assert.equal(page.data.loading, true);
    page.onInput({
      currentTarget: { dataset: { field: 'title' } },
      detail: { value: '首次加载期间的输入' },
    } as unknown as WechatMiniprogram.CustomEvent<{ value: string }>);
    assert.equal(page.data.title, '');
    resolveInitial([
      { id: 'day-1', date: '2027-01-01', outOfRange: false, activities: [activity] },
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.data.loading, false);
    assert.equal(page.data.title, '服务端标题');
    assert.equal(page.data.version, 2);

    let submittedVersion = 0;
    apiClient.updateActivity = async (_id, input) => {
      submittedVersion = input.version;
      throw new ApiError('VERSION_CONFLICT', '冲突', 409, undefined, activity);
    };
    page.onInput({
      currentTarget: { dataset: { field: 'title' } },
      detail: { value: '加载后的本机输入' },
    } as unknown as WechatMiniprogram.CustomEvent<{ value: string }>);
    await page.save();
    assert.equal(submittedVersion, 2);
    assert.equal(page.data.version, 2);
    assert.equal(page.data.showConflict, true);

    apiClient.getTripDays = async () => [
      { id: 'day-1', date: '2027-01-01', outOfRange: false, activities: [activity] },
    ];
    await page.viewLatest();
    assert.equal(page.data.title, '服务端标题');
    assert.equal(page.data.version, 2);
    assert.equal(page.data.showConflict, false);
  });

  it('新建和更新遇到非版本 409 不生成虚假差异或查看最新提示', async () => {
    for (const editing of [false, true]) {
      const error = new ApiError(
        'IDEMPOTENCY_KEY_REUSED',
        '幂等键已复用',
        409,
        undefined,
        activity,
      );
      apiClient.createActivity = async () => {
        throw error;
      };
      apiClient.updateActivity = async () => {
        throw error;
      };
      const page = harness();
      page.setData({
        tripId: 'trip-1',
        tripDayId: 'day-1',
        activityId: editing ? 'activity-1' : '',
        title: '本地输入',
        version: 2,
      });
      await page.save();
      assert.equal(page.data.showConflict, false);
      assert.equal(page.data.hasConflictSnapshot, false);
      assert.deepEqual(page.data.conflictRows, []);
      assert.equal(page.data.errorMessage, '幂等键已复用');
      assert.equal(page.data.title, '本地输入');
    }
  });
});
