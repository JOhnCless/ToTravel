import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DomainError } from '../errors.js';
import { decodeTrashCursor, encodeTrashCursor } from './cursor.js';

const userId = 'eae7c76f-4270-454f-a0a0-e67453cbec64';
const tripId = '8e30f4a5-153d-49b9-85ea-a988aa0b991d';
const objectId = '987f7f73-b572-4d56-a0e0-f93ac0f46820';

describe('回收站游标', () => {
  it('绑定用户、旅行与类型并规范时间', () => {
    const encoded = encodeTrashCursor(userId, tripId, 'activity', {
      deletedAt: '2026-12-20T08:00:00.000Z',
      id: objectId,
    });
    assert.deepEqual(decodeTrashCursor(encoded, userId, tripId, 'activity'), {
      deletedAt: '2026-12-20T08:00:00.000Z',
      id: objectId,
    });
    assert.throws(() => decodeTrashCursor(encoded, userId, tripId, 'checkin'), DomainError);
    assert.throws(() => decodeTrashCursor(encoded, userId, tripId, ''), DomainError);
    assert.throws(() => decodeTrashCursor(encoded, objectId, tripId, 'activity'), DomainError);
    assert.throws(() => decodeTrashCursor(encoded, userId, objectId, 'activity'), DomainError);
  });

  it('拒绝伪造结构、非法日期和非法 ID', () => {
    for (const value of [
      null,
      { userId, tripId, objectType: '', deletedAt: 'not-a-date', id: objectId },
      { userId, tripId, objectType: '', deletedAt: new Date().toISOString(), id: 'bad' },
    ]) {
      const cursor = Buffer.from(JSON.stringify(value)).toString('base64url');
      assert.throws(() => decodeTrashCursor(cursor, userId, tripId, ''), DomainError);
    }
  });
});
