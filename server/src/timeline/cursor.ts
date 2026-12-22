import { DomainError } from '../errors.js';
import { parseDateOnly } from '../trips/domain.js';
import type { TimelineDateRange, TimelineSortKey } from './types.js';

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f][0-9a-f]{2}-[0-9a-f]{12}$/i;
const timePattern = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?$/;

export function isValidTimelineDate(value: string): boolean {
  try {
    parseDateOnly(value);
    return true;
  } catch {
    return false;
  }
}

function isValidTime(value: string): boolean {
  const match = timePattern.exec(value);
  return Boolean(
    match && Number(match[1]) <= 23 && Number(match[2]) <= 59 && Number(match[3]) <= 59,
  );
}

export function encodeTimelineCursor(
  userId: string,
  tripId: string,
  range: TimelineDateRange,
  sortKey: TimelineSortKey,
): string {
  return Buffer.from(
    JSON.stringify({
      version: 1,
      userId,
      tripId,
      from: range.from ?? null,
      to: range.to ?? null,
      ...sortKey,
    }),
  ).toString('base64url');
}

export function decodeTimelineCursor(
  encoded: string,
  userId: string,
  tripId: string,
  range: TimelineDateRange,
): TimelineSortKey {
  try {
    const value = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    const validRange =
      (range.from === undefined || isValidTimelineDate(range.from)) &&
      (range.to === undefined || isValidTimelineDate(range.to)) &&
      (!range.from || !range.to || range.from <= range.to);
    if (
      value.version !== 1 ||
      value.userId !== userId ||
      value.tripId !== tripId ||
      value.from !== (range.from ?? null) ||
      value.to !== (range.to ?? null) ||
      !validRange ||
      !uuidPattern.test(userId) ||
      !uuidPattern.test(tripId) ||
      typeof value.occurredOn !== 'string' ||
      !isValidTimelineDate(value.occurredOn) ||
      (range.from !== undefined && value.occurredOn < range.from) ||
      (range.to !== undefined && value.occurredOn > range.to) ||
      (value.timeLocal !== null &&
        (typeof value.timeLocal !== 'string' || !isValidTime(value.timeLocal))) ||
      (value.source !== 'activity' && value.source !== 'checkin') ||
      (value.sortOrder !== null &&
        (typeof value.sortOrder !== 'number' ||
          !Number.isInteger(value.sortOrder) ||
          value.sortOrder < -2147483648 ||
          value.sortOrder > 2147483647)) ||
      typeof value.objectId !== 'string' ||
      !uuidPattern.test(value.objectId)
    ) {
      throw new Error('invalid cursor');
    }
    return {
      occurredOn: value.occurredOn,
      timeLocal: value.timeLocal,
      source: value.source,
      sortOrder: value.sortOrder,
      objectId: value.objectId,
    };
  } catch {
    throw new DomainError('INVALID_REQUEST', '时间线分页游标无效或与当前筛选不匹配', 400);
  }
}
