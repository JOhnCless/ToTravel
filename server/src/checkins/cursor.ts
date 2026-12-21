import { DomainError } from '../errors.js';
import type { CheckinCursor } from './types.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function encodeCheckinCursor(userId: string, tripId: string, cursor: CheckinCursor): string {
  return Buffer.from(JSON.stringify({ userId, tripId, ...cursor })).toString('base64url');
}

export function decodeCheckinCursor(cursor: string, userId: string, tripId: string): CheckinCursor {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      userId?: unknown;
      tripId?: unknown;
      occurredAt?: unknown;
      id?: unknown;
    };
    if (
      value.userId !== userId ||
      value.tripId !== tripId ||
      typeof value.occurredAt !== 'string' ||
      typeof value.id !== 'string' ||
      !uuidPattern.test(value.id) ||
      new Date(value.occurredAt).toISOString() !== value.occurredAt
    ) {
      throw new Error('invalid cursor');
    }
    return { occurredAt: value.occurredAt, id: value.id };
  } catch {
    throw new DomainError('INVALID_REQUEST', '打卡分页游标无效', 400);
  }
}
