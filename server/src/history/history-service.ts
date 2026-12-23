import { DomainError } from '../errors.js';
import { decodeHistoryCursor, encodeHistoryCursor } from './cursor.js';
import type {
  HistoryActor,
  HistoryEvent,
  HistoryEventRecord,
  HistoryObjectType,
  HistoryPage,
  HistoryRepository,
} from './types.js';

export interface ListHistoryInput {
  cursor?: string;
  limit: number;
  objectType?: 'activity' | 'checkin';
  objectId?: string;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const summaryFields = {
  trip: ['name', 'destinationName', 'startDate', 'endDate', 'archivedAt', 'deleted'],
  membership: [
    'role',
    'active',
    'invitationId',
    'fromMembershipId',
    'fromUserId',
    'fromRole',
    'toMembershipId',
    'toUserId',
    'toRole',
  ],
  invitation: ['status'],
  trip_day: ['activityIds'],
  activity: [
    'tripDayId',
    'title',
    'note',
    'placeId',
    'startTime',
    'endTime',
    'sortOrder',
    'deleted',
  ],
  checkin: [
    'tripDayId',
    'activityId',
    'type',
    'status',
    'title',
    'note',
    'rating',
    'placeId',
    'occurredOn',
    'occurredTimeLocal',
    'occurredTimezone',
    'occurredAt',
    'companionMembershipIds',
    'photoCount',
    'uploadedPhotoCount',
    'photoIds',
    'deleted',
  ],
  checkin_photo: ['status', 'sortOrder'],
  account: ['status'],
} as const satisfies Record<HistoryObjectType, readonly string[]>;

const stringArrayFields = new Set(['activityIds', 'companionMembershipIds', 'photoIds']);

function projectSummary(
  objectType: HistoryObjectType,
  value: unknown,
): Record<string, unknown> | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const projected: Record<string, unknown> = {};
  for (const field of summaryFields[objectType]) {
    if (!Object.prototype.hasOwnProperty.call(source, field)) continue;
    const fieldValue = source[field];
    if (stringArrayFields.has(field)) {
      if (Array.isArray(fieldValue) && fieldValue.every((item) => typeof item === 'string')) {
        projected[field] = [...fieldValue];
      }
      continue;
    }
    if (
      fieldValue === null ||
      typeof fieldValue === 'string' ||
      typeof fieldValue === 'boolean' ||
      (typeof fieldValue === 'number' && Number.isFinite(fieldValue))
    ) {
      projected[field] = fieldValue;
    }
  }
  return projected;
}

function toActor(record: HistoryEventRecord): HistoryActor | null {
  if (record.actorUserId === null && record.actorDisplay === null) return null;
  const snapshot =
    typeof record.actorDisplay === 'object' &&
    record.actorDisplay !== null &&
    !Array.isArray(record.actorDisplay)
      ? (record.actorDisplay as Record<string, unknown>)
      : {};
  return {
    id: record.actorUserId,
    nickname: typeof snapshot.nickname === 'string' ? snapshot.nickname : null,
    avatarUrl: typeof snapshot.avatarUrl === 'string' ? snapshot.avatarUrl : null,
  };
}

function toHistoryEvent(record: HistoryEventRecord): HistoryEvent {
  return {
    id: record.id,
    action: record.action,
    object: { type: record.objectType, id: record.objectId },
    actor: toActor(record),
    requestId: record.requestId,
    createdAt: record.createdAt,
    before: projectSummary(record.objectType, record.before),
    after: projectSummary(record.objectType, record.after),
  };
}

export class HistoryService {
  constructor(private readonly history: HistoryRepository) {}

  async listHistory(userId: string, tripId: string, input: ListHistoryInput): Promise<HistoryPage> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50) {
      throw new DomainError('INVALID_REQUEST', '分页数量必须是 1–50 的整数', 400);
    }
    if (Boolean(input.objectType) !== Boolean(input.objectId)) {
      throw new DomainError('INVALID_REQUEST', 'objectType 和 objectId 必须成对出现', 400);
    }
    if (input.objectId && !uuidPattern.test(input.objectId)) {
      throw new DomainError('INVALID_REQUEST', '对象 ID 无效', 400);
    }
    const object =
      input.objectType && input.objectId
        ? { objectType: input.objectType, objectId: input.objectId }
        : undefined;
    const cursor =
      input.cursor !== undefined
        ? decodeHistoryCursor(input.cursor, userId, tripId, object)
        : undefined;
    const result = await this.history.listHistory(userId, tripId, {
      cursor,
      limit: input.limit,
      object,
    });
    const last = result.records.at(-1);
    return {
      data: result.records.map(toHistoryEvent),
      page: {
        hasMore: result.hasMore,
        nextCursor:
          result.hasMore && last
            ? encodeHistoryCursor(userId, tripId, object, {
                createdAt: last.createdAt,
                id: last.id,
              })
            : null,
      },
    };
  }
}

export { projectSummary };
