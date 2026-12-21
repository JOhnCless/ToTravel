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
    saving: boolean;
    errorMessage: string;
    showConflict: boolean;
  };
  setData(patch: Record<string, unknown>): void;
  onLoad(options: Record<string, string>): void;
  save(): Promise<void>;
  viewLatest(): void;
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
    navigateTo: () => undefined,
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
    assert.equal(reads, 1);
    page.viewLatest();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 2);
    assert.equal(page.data.title, '服务端标题');
    assert.equal(page.data.showConflict, false);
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
});
