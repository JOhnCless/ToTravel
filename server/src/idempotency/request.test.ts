import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DomainError } from '../errors.js';
import { hashIdempotentRequest, requireIdempotencyKey } from './request.js';

describe('幂等键和请求摘要', () => {
  it('对象字段顺序不影响摘要，数组顺序和字段值影响摘要', () => {
    const left = hashIdempotentRequest({ title: '西湖', nested: { rating: 5, tags: ['a', 'b'] } });
    const right = hashIdempotentRequest({ nested: { tags: ['a', 'b'], rating: 5 }, title: '西湖' });
    assert.equal(left, right);
    assert.match(left, /^[0-9a-f]{64}$/);
    assert.notEqual(
      left,
      hashIdempotentRequest({ title: '西湖', nested: { rating: 5, tags: ['b', 'a'] } }),
    );
  });

  it('校验幂等键边界', () => {
    assert.equal(requireIdempotencyKey('client-request-1'), 'client-request-1');
    assert.equal(requireIdempotencyKey('x'.repeat(128)).length, 128);
    for (const key of ['', ' padded ', 'x'.repeat(129)]) {
      assert.throws(() => requireIdempotencyKey(key), DomainError);
    }
    assert.throws(() => hashIdempotentRequest(undefined), DomainError);
  });
});
