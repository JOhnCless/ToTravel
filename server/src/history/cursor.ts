import { DomainError } from '../errors.js';
import type { HistoryCursor, HistoryObjectFilter } from './types.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const bigintPattern = /^[1-9][0-9]*$/;
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.(?:\d{3}|\d{6})Z$/;

function isCanonicalTimestamp(value: string): boolean {
  if (!timestampPattern.test(value)) return false;
  const parsed = new Date(value);
  return (
    Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 19) === value.slice(0, 19)
  );
}

export function encodeHistoryCursor(
  userId: string,
  tripId: string,
  object: HistoryObjectFilter | undefined,
  cursor: HistoryCursor,
): string {
  return Buffer.from(
    JSON.stringify({
      version: 1,
      userId,
      tripId,
      objectType: object?.objectType ?? null,
      objectId: object?.objectId ?? null,
      ...cursor,
    }),
  ).toString('base64url');
}

export function decodeHistoryCursor(
  encoded: string,
  userId: string,
  tripId: string,
  object: HistoryObjectFilter | undefined,
): HistoryCursor {
  try {
    const value = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      version?: unknown;
      userId?: unknown;
      tripId?: unknown;
      objectType?: unknown;
      objectId?: unknown;
      createdAt?: unknown;
      id?: unknown;
    };
    if (
      value.version !== 1 ||
      value.userId !== userId ||
      value.tripId !== tripId ||
      value.objectType !== (object?.objectType ?? null) ||
      value.objectId !== (object?.objectId ?? null) ||
      typeof value.createdAt !== 'string' ||
      !isCanonicalTimestamp(value.createdAt) ||
      typeof value.id !== 'string' ||
      !bigintPattern.test(value.id) ||
      BigInt(value.id) > 9223372036854775807n ||
      !uuidPattern.test(userId) ||
      !uuidPattern.test(tripId) ||
      (object !== undefined && !uuidPattern.test(object.objectId))
    ) {
      throw new Error('invalid cursor');
    }
    return { createdAt: value.createdAt, id: value.id };
  } catch {
    throw new DomainError('INVALID_REQUEST', '历史分页游标无效或与当前筛选不匹配', 400);
  }
}
