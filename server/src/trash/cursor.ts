import { DomainError } from '../errors.js';
import type { TrashCursor, TrashObjectFilter } from './types.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function encodeTrashCursor(
  userId: string,
  tripId: string,
  objectType: TrashObjectFilter,
  cursor: TrashCursor,
): string {
  return Buffer.from(JSON.stringify({ userId, tripId, objectType, ...cursor })).toString(
    'base64url',
  );
}

export function decodeTrashCursor(
  encoded: string,
  userId: string,
  tripId: string,
  objectType: TrashObjectFilter,
): TrashCursor {
  try {
    const value = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      userId?: unknown;
      tripId?: unknown;
      objectType?: unknown;
      deletedAt?: unknown;
      id?: unknown;
    };
    if (
      value.userId !== userId ||
      value.tripId !== tripId ||
      value.objectType !== objectType ||
      typeof value.deletedAt !== 'string' ||
      !Number.isFinite(Date.parse(value.deletedAt)) ||
      typeof value.id !== 'string' ||
      !uuidPattern.test(value.id)
    ) {
      throw new Error('invalid cursor');
    }
    return { deletedAt: new Date(value.deletedAt).toISOString(), id: value.id };
  } catch {
    throw new DomainError('INVALID_REQUEST', '分页游标无效', 400);
  }
}
