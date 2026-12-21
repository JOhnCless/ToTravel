import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DomainError } from '../errors.js';
import {
  assertCheckinPublishable,
  isCheckinInOfficialViews,
  occurredAtFromLocal,
  validateCheckinDraftInput,
} from './domain.js';
import type { CreateCheckinDraftInput } from './types.js';

const baseInput: CreateCheckinDraftInput = {
  type: 'food',
  title: '  楼外楼  ',
  note: '  西湖醋鱼  ',
  rating: 5,
  placeId: '5b7a3dc9-0a72-4d07-b265-f03f70352970',
  occurredOn: '2026-12-20',
  occurredTimeLocal: '08:30',
  occurredTimezone: 'Asia/Shanghai',
};

function assertInvalid(input: CreateCheckinDraftInput, message?: RegExp): void {
  assert.throws(
    () => validateCheckinDraftInput(input),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.statusCode, 400);
      if (message) assert.match(error.message, message);
      return true;
    },
  );
}

describe('打卡字段与标准时间', () => {
  it('规范化草稿字段并由服务端生成 occurredAt', () => {
    const result = validateCheckinDraftInput(baseInput);
    assert.equal(result.status, 'draft');
    assert.equal(result.title, '楼外楼');
    assert.equal(result.note, '西湖醋鱼');
    assert.equal(result.occurredAt, '2026-12-20T00:30:00.000Z');
    assert.equal(
      occurredAtFromLocal('2024-07-01', '12:00', 'America/New_York'),
      '2024-07-01T16:00:00.000Z',
    );
  });

  it('接受美食和景点以及评分 1 和 5 的边界', () => {
    for (const type of ['food', 'attraction'] as const) {
      for (const rating of [1, 5]) {
        const result = validateCheckinDraftInput({ ...baseInput, type, rating });
        assert.equal(result.type, type);
        assert.equal(result.rating, rating);
      }
    }
    assert.equal(validateCheckinDraftInput({ ...baseInput, rating: null }).rating, null);
  });

  it('拒绝非法类型、空标题、超长笔记和非整数评分', () => {
    assertInvalid({ ...baseInput, type: 'hotel' } as unknown as CreateCheckinDraftInput, /类型/);
    assertInvalid({ ...baseInput, title: '   ' }, /名称/);
    assertInvalid({ ...baseInput, title: '长'.repeat(121) }, /120/);
    assertInvalid({ ...baseInput, note: '长'.repeat(2001) }, /2000/);
    for (const rating of [0, 6, 1.5, Number.NaN]) {
      assertInvalid({ ...baseInput, rating }, /评分/);
    }
  });

  it('拒绝非法日期、时间格式和时区', () => {
    for (const occurredOn of ['2026-02-29', '2026-13-01', '2026-2-03']) {
      assertInvalid({ ...baseInput, occurredOn });
    }
    for (const occurredTimeLocal of ['24:00', '23:60', '8:30', '08:30:00', '']) {
      assertInvalid({ ...baseInput, occurredTimeLocal });
    }
    for (const occurredTimezone of ['Mars/Olympus_Mons', '+08:00', '']) {
      assertInvalid({ ...baseInput, occurredTimezone }, /IANA/);
    }
  });

  it('拒绝夏令时跳跃中的不存在时间和回拨中的歧义时间', () => {
    assert.throws(() => occurredAtFromLocal('2024-03-10', '02:30', 'America/New_York'), /不存在/);
    assert.throws(() => occurredAtFromLocal('2024-11-03', '01:30', 'America/New_York'), /不唯一/);
  });
});

describe('打卡草稿与正式发布状态机', () => {
  it('草稿、独立删除和随旅行删除均不进入正式列表地图或统计', () => {
    assert.equal(isCheckinInOfficialViews({ status: 'draft' }), false);
    assert.equal(isCheckinInOfficialViews({ status: 'published' }), true);
    assert.equal(
      isCheckinInOfficialViews({ status: 'published', deletedAt: '2026-12-20T00:00:00Z' }),
      false,
    );
    assert.equal(
      isCheckinInOfficialViews({
        status: 'published',
        deletedWithTripAt: '2026-12-20T00:00:00Z',
      }),
      false,
    );
  });

  it('只允许包含 1 到 9 张全部上传成功照片的未删除草稿发布', () => {
    for (const count of [1, 9]) {
      assert.doesNotThrow(() =>
        assertCheckinPublishable({
          status: 'draft',
          photoCount: count,
          uploadedPhotoCount: count,
        }),
      );
    }
    for (const state of [
      { status: 'draft', photoCount: 0, uploadedPhotoCount: 0 },
      { status: 'draft', photoCount: 2, uploadedPhotoCount: 1 },
      { status: 'draft', photoCount: 10, uploadedPhotoCount: 10 },
      { status: 'published', photoCount: 1, uploadedPhotoCount: 1 },
      {
        status: 'draft',
        photoCount: 1,
        uploadedPhotoCount: 1,
        deletedAt: '2026-12-20T00:00:00Z',
      },
    ] as const) {
      assert.throws(() => assertCheckinPublishable(state), DomainError);
    }
  });
});
