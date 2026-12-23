import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { TrashItem } from './api';
import { formatRemainingTime, toTrashItemView } from './trash-view';

const item: TrashItem = {
  objectType: 'checkin',
  objectId: 'checkin-1',
  tripId: 'trip-1',
  title: '打卡',
  tripDayId: null,
  activityId: null,
  checkinType: 'food',
  status: 'published',
  deletedAt: '2026-12-20T00:00:00.000Z',
  deletedBy: null,
  purgeAfter: '2027-01-20T00:00:00.000Z',
};

describe('回收站展示模型', () => {
  it('显示明确的剩余天、小时与到期状态', () => {
    const now = Date.parse('2026-12-20T00:00:00.000Z');
    assert.equal(formatRemainingTime('2027-01-19T00:00:00.000Z', now), '剩余 30 天');
    assert.equal(formatRemainingTime('2026-12-21T03:00:00.000Z', now), '剩余 1 天 3 小时');
    assert.equal(formatRemainingTime('2026-12-20T03:00:00.000Z', now), '剩余 3 小时');
    assert.equal(formatRemainingTime('2026-12-20T00:30:00.000Z', now), '剩余不足 1 小时');
    assert.equal(formatRemainingTime('2026-12-20T00:00:00.000Z', now), '已到清理时间');
  });

  it('删除者缺失时使用安全降级且不改写原对象字段', () => {
    const view = toTrashItemView(item, Date.parse('2026-12-20T00:00:00.000Z'));
    assert.equal(view.typeLabel, '打卡');
    assert.equal(view.deletedByName, '未知用户');
    assert.equal(view.objectId, 'checkin-1');
    assert.equal(view.remainingText, '剩余 31 天');
  });
});
