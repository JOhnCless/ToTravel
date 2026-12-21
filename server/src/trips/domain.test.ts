import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  assertDateRange,
  getTripDateStatus,
  getTripSection,
  listTripDates,
  localDateInTimeZone,
  TripValidationError,
  validateTripInput,
} from './domain.js';

describe('旅行领域字段与日期', () => {
  it('trim 名称和目的地，并接受同日旅行', () => {
    assert.deepEqual(
      validateTripInput({
        name: '  西湖周末  ',
        destinationName: ' 杭州 ',
        startDate: '2026-12-20',
        endDate: '2026-12-20',
      }),
      {
        name: '西湖周末',
        destinationName: '杭州',
        startDate: '2026-12-20',
        endDate: '2026-12-20',
      },
    );
    assert.deepEqual(listTripDates('2026-12-20', '2026-12-20'), ['2026-12-20']);
  });

  it('拒绝 trim 后为空的名称和目的地', () => {
    for (const input of [
      {
        name: '   ',
        destinationName: '杭州',
        startDate: '2026-12-20',
        endDate: '2026-12-20',
      },
      {
        name: '旅行',
        destinationName: '  ',
        startDate: '2026-12-20',
        endDate: '2026-12-20',
      },
    ]) {
      assert.throws(() => validateTripInput(input), TripValidationError);
    }
  });

  it('逐日生成包含闰日和跨月边界', () => {
    assert.deepEqual(listTripDates('2024-02-28', '2024-03-01'), [
      '2024-02-28',
      '2024-02-29',
      '2024-03-01',
    ]);
    assert.deepEqual(listTripDates('2026-12-31', '2027-01-02'), [
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
  });

  it('拒绝非法日期、非闰日、非法格式和倒置区间', () => {
    for (const [startDate, endDate] of [
      ['2023-02-29', '2023-03-01'],
      ['2024-02-30', '2024-03-01'],
      ['2024-2-28', '2024-03-01'],
      ['2024-13-01', '2024-12-01'],
      ['2024-12-02', '2024-12-01'],
    ]) {
      assert.throws(() => assertDateRange(startDate, endDate), TripValidationError);
    }
  });
});

describe('旅行状态时区边界', () => {
  it('按 Asia/Shanghai 当地日期跨午夜切换未开始和进行中', () => {
    assert.equal(
      getTripDateStatus(
        '2026-12-20',
        '2026-12-20',
        'Asia/Shanghai',
        new Date('2026-12-19T15:59:59.999Z'),
      ),
      'upcoming',
    );
    assert.equal(
      getTripDateStatus(
        '2026-12-20',
        '2026-12-20',
        'Asia/Shanghai',
        new Date('2026-12-19T16:00:00.000Z'),
      ),
      'ongoing',
    );
  });

  it('结束日期当地午夜后才进入已结束', () => {
    assert.equal(
      getTripDateStatus(
        '2026-12-20',
        '2026-12-20',
        'America/Los_Angeles',
        new Date('2026-12-21T07:59:59.999Z'),
      ),
      'ongoing',
    );
    assert.equal(
      getTripDateStatus(
        '2026-12-20',
        '2026-12-20',
        'America/Los_Angeles',
        new Date('2026-12-21T08:00:00.000Z'),
      ),
      'completed',
    );
  });

  it('列表分区包含进行中和未开始，归档不修改日期状态', () => {
    const now = new Date('2026-12-20T04:00:00.000Z');
    assert.equal(
      getTripSection(
        { startDate: '2026-12-21', endDate: '2026-12-22', archivedAt: null },
        'Asia/Shanghai',
        now,
      ),
      'active',
    );
    assert.equal(
      getTripSection(
        { startDate: '2026-12-19', endDate: '2026-12-20', archivedAt: null },
        'Asia/Shanghai',
        now,
      ),
      'active',
    );
    assert.equal(
      getTripSection(
        {
          startDate: '2026-12-20',
          endDate: '2026-12-20',
          archivedAt: '2026-12-20T05:00:00.000Z',
        },
        'Asia/Shanghai',
        now,
      ),
      'archived',
    );
    assert.equal(getTripDateStatus('2026-12-20', '2026-12-20', 'Asia/Shanghai', now), 'ongoing');
  });

  it('拒绝无效时区', () => {
    assert.throws(() => localDateInTimeZone(new Date(), 'Mars/ Olympus Mons'), TripValidationError);
  });
});
