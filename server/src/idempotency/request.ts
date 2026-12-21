import { createHash } from 'node:crypto';

import { DomainError } from '../errors.js';

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalize(item)]),
    );
  }
  return value;
}

export function requireIdempotencyKey(value: string): string {
  if (!value || value !== value.trim() || value.length > 128) {
    throw new DomainError('INVALID_REQUEST', '幂等键不能为空、包含首尾空白或超过 128 个字符', 400);
  }
  return value;
}

export function hashIdempotentRequest(value: unknown): string {
  const serialized = JSON.stringify(canonicalize(value));
  if (serialized === undefined) {
    throw new DomainError('INVALID_REQUEST', '幂等请求必须可以序列化为 JSON', 400);
  }
  return createHash('sha256').update(serialized).digest('hex');
}
