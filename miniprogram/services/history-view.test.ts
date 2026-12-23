import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Checkin, HistoryEvent } from './api';
import { buildConflictDiffs, buildHistoryFieldDiffs, toHistoryEventView } from './history-view';

describe('通用历史差异视图模型', () => {
  it('按统一中文标签和顺序展示变化，过滤版本、对象键、URL、token、EXIF 与未知字段', () => {
    const rows = buildHistoryFieldDiffs(
      'checkin',
      {
        title: '旧标题',
        rating: null,
        note: '',
        occurredOn: '2027-01-01',
        version: 1,
        objectKey: 'private/key',
        url: 'https://secret.test/image',
        accessToken: 'secret',
        exif: { latitude: 1 },
        unknown: 'secret',
      },
      {
        title: '新标题',
        rating: 5,
        note: '',
        occurredOn: '2027-01-02',
        version: 2,
        objectKey: 'other/key',
        url: 'https://secret.test/other',
        accessToken: 'other-secret',
        exif: { latitude: 2 },
        unknown: 'other-secret',
      },
    );
    assert.deepEqual(
      rows.map((row) => [row.key, row.label]),
      [
        ['title', '打卡标题'],
        ['rating', '评分'],
        ['occurredOn', '发生日期'],
      ],
    );
    assert.equal(JSON.stringify(rows).includes('secret'), false);
    assert.equal(rows[1].before, '未填写');
    assert.equal(rows[1].after, '5 星');
  });

  it('区分 null、空字符串和旧事件字段缺失，未变化字段不产生噪音', () => {
    const rows = buildHistoryFieldDiffs(
      'activity',
      { title: '相同', note: null, startTime: null },
      { title: '相同', note: '', endTime: '10:00' },
    );
    assert.deepEqual(
      rows.map((row) => row.key),
      ['note', 'startTime', 'endTime'],
    );
    assert.equal(rows[0].before, '未填写');
    assert.equal(rows[0].after, '空字符串');
    assert.equal(rows[1].beforeMissing, false);
    assert.equal(rows[1].afterMissing, true);
    assert.equal(rows[1].after, '未记录');
    assert.equal(rows[2].before, '未记录');
  });

  it('新增和删除使用明确语义，不为缺失快照伪造值', () => {
    const base: HistoryEvent = {
      id: '100',
      action: 'create',
      object: { type: 'activity', id: 'a1' },
      actor: null,
      requestId: null,
      createdAt: '2027-01-01T00:00:00.000Z',
      before: null,
      after: { title: '西湖散步' },
    };
    const created = toHistoryEventView(base);
    assert.equal(created.actionLabel, '新增');
    assert.equal(created.actorLabel, '系统');
    assert.equal(created.fields[0].before, '新增前无内容');
    const deleted = toHistoryEventView({
      ...base,
      action: 'delete',
      before: { title: '西湖散步' },
      after: null,
    });
    assert.equal(deleted.fields[0].after, '已删除');
  });

  it('退出和转让动作有明确中文语义并展示必要角色变化', () => {
    const base: HistoryEvent = {
      id: 'member-event',
      action: 'leave',
      object: { type: 'membership', id: 'm1' },
      actor: null,
      requestId: null,
      createdAt: '2027-01-01T00:00:00.000Z',
      before: { role: 'member', active: true },
      after: { role: 'member', active: false },
    };
    assert.equal(toHistoryEventView(base).actionLabel, '退出旅行');
    const transfer = toHistoryEventView({
      ...base,
      action: 'transfer_ownership',
      before: { fromRole: 'owner', toRole: 'member', active: true },
      after: { fromRole: 'member', toRole: 'owner', active: true },
    });
    assert.equal(transfer.actionLabel, '转让所有权');
    assert.deepEqual(
      transfer.fields.map((field) => field.key),
      ['fromRole', 'toRole'],
    );
  });

  it('覆盖活动时间地点字段和打卡日期时区字段', () => {
    const activityRows = buildHistoryFieldDiffs(
      'activity',
      { title: '旧', note: null, placeId: null, startTime: null, endTime: null, sortOrder: 2 },
      {
        title: '新',
        note: '备注',
        placeId: 'place-1',
        startTime: '09:00',
        endTime: '10:00',
        sortOrder: 1,
      },
    );
    assert.deepEqual(
      activityRows.map((row) => row.label),
      ['活动标题', '活动备注', '地点', '开始时间', '结束时间', '排序'],
    );
    const checkinRows = buildHistoryFieldDiffs(
      'checkin',
      {
        type: 'food',
        status: 'draft',
        occurredTimeLocal: '12:00',
        occurredTimezone: 'Asia/Shanghai',
      },
      {
        type: 'attraction',
        status: 'published',
        occurredTimeLocal: '13:00',
        occurredTimezone: 'UTC',
      },
    );
    assert.deepEqual(
      checkinRows.map((row) => [row.before, row.after]),
      [
        ['美食', '景点'],
        ['草稿', '已发布'],
        ['12:00', '13:00'],
        ['Asia/Shanghai', 'UTC'],
      ],
    );
  });

  it('同伴按集合比较并列出增删，顺序变化不制造差异', () => {
    assert.deepEqual(
      buildHistoryFieldDiffs(
        'checkin',
        { companionMembershipIds: ['m1', 'm2'] },
        { companionMembershipIds: ['m2', 'm1'] },
      ),
      [],
    );
    const [row] = buildHistoryFieldDiffs(
      'checkin',
      { companionMembershipIds: ['m1', 'm2'] },
      { companionMembershipIds: ['m2', 'm3'] },
    );
    assert.deepEqual(row.added, ['m3']);
    assert.deepEqual(row.removed, ['m1']);
    assert.equal(row.addedText, 'm3');
    assert.equal(row.removedText, 'm1');
    assert.equal(row.label, '同伴');
    const [multiple] = buildHistoryFieldDiffs(
      'checkin',
      { companionMembershipIds: [] },
      { companionMembershipIds: ['m3', 'm4'] },
    );
    assert.equal(multiple.addedText, 'm3、m4');
    assert.equal(multiple.removedText, '');
  });

  it('照片数量只显示计数，不显示照片 ID、对象键或 URL', () => {
    const rows = buildHistoryFieldDiffs(
      'checkin',
      { photoCount: 1, uploadedPhotoCount: 0, photoIds: ['p1'], objectKey: 'old' },
      { photoCount: 3, uploadedPhotoCount: 2, photoIds: ['p2', 'p3'], objectKey: 'new' },
    );
    assert.deepEqual(
      rows.map((row) => [row.label, row.before, row.after]),
      [
        ['照片数量', '1 张', '3 张'],
        ['已上传照片数量', '0 张', '2 张'],
      ],
    );
  });

  it('冲突差异使用本地提交快照和完整 current，包含同伴与照片且过滤版本', () => {
    const current = {
      id: 'c1',
      title: '最新标题',
      type: 'food',
      status: 'published',
      note: null,
      rating: null,
      placeId: 'p2',
      occurredOn: '2027-01-02',
      occurredTimeLocal: '12:00',
      occurredTimezone: 'Asia/Shanghai',
      activityId: null,
      companions: [{ membershipId: 'm2' }],
      photos: [{ status: 'uploaded', url: 'https://private.test/photo' }],
      version: 9,
      exif: { secret: true },
    } as unknown as Checkin;
    const rows = buildConflictDiffs(
      'checkin',
      {
        title: '我的标题',
        type: 'attraction',
        note: '',
        rating: 4,
        placeId: 'p1',
        occurredOn: '2027-01-02',
        occurredTimeLocal: '12:00',
        occurredTimezone: 'Asia/Shanghai',
        activityId: 'a1',
        companionMembershipIds: ['m1'],
        photoCount: 2,
        uploadedPhotoCount: 1,
        version: 1,
      },
      current,
    );
    assert.equal(
      rows.some((row) => row.key === 'status'),
      false,
    );
    assert.deepEqual(rows.find((row) => row.key === 'companionMembershipIds')?.added, ['m2']);
    assert.deepEqual(rows.find((row) => row.key === 'companionMembershipIds')?.removed, ['m1']);
    assert.equal(rows.find((row) => row.key === 'photoCount')?.before, '2 张');
    assert.equal(rows.find((row) => row.key === 'photoCount')?.after, '1 张');
    assert.equal(JSON.stringify(rows).includes('private.test'), false);
    assert.deepEqual(buildConflictDiffs('activity', { title: '本地' }, null)[0].after, '未记录');
  });

  it('活动冲突时间统一按分钟比较，HH:mm 与 HH:mm:ss 不制造假差异', () => {
    assert.deepEqual(
      buildConflictDiffs(
        'activity',
        { title: '相同', startTime: '09:00', endTime: '10:00' },
        { title: '相同', startTime: '09:00:00', endTime: '10:00:00' },
      ),
      [],
    );
    const rows = buildConflictDiffs(
      'activity',
      { startTime: '09:00', endTime: '10:00' },
      { startTime: '09:01:00', endTime: '10:00:59' },
    );
    assert.deepEqual(
      rows.map((row) => [row.key, row.before, row.after]),
      [['startTime', '09:00', '09:01']],
    );
  });
});
