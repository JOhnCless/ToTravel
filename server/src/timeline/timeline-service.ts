import { DomainError } from '../errors.js';
import type { PhotoStorage } from '../storage/photo-storage.js';
import { decodeTimelineCursor, encodeTimelineCursor, isValidTimelineDate } from './cursor.js';
import type {
  TimelineDateRange,
  TimelineEntry,
  TimelineEntryRecord,
  TimelineListFilter,
  TimelinePage,
  TimelineRepository,
  TimelineSortKey,
} from './types.js';

export interface ListTimelineInput extends TimelineDateRange {
  cursor?: string;
  limit: number;
}

export function validateTimelineRange(range: TimelineDateRange): void {
  if (
    (range.from !== undefined && !isValidTimelineDate(range.from)) ||
    (range.to !== undefined && !isValidTimelineDate(range.to))
  ) {
    throw new DomainError('INVALID_REQUEST', '日期必须是合法的 YYYY-MM-DD', 400);
  }
  if (range.from && range.to && range.from > range.to) {
    throw new DomainError('INVALID_REQUEST', '开始日期不能晚于结束日期', 400);
  }
}

function sortKey(record: TimelineEntryRecord): TimelineSortKey {
  return {
    occurredOn: record.occurredOn,
    timeLocal: record.timeLocal,
    source: record.source,
    sortOrder: record.sortOrder,
    objectId: record.objectId,
  };
}

export class TimelineService {
  constructor(
    private readonly timeline: TimelineRepository,
    private readonly storage?: Pick<PhotoStorage, 'createDownloadUrl'>,
  ) {}

  private async toEntry(record: TimelineEntryRecord): Promise<TimelineEntry> {
    let coverUrl: string | null = null;
    if (record.coverObjectKey && this.storage) {
      try {
        coverUrl = await this.storage.createDownloadUrl(record.coverObjectKey);
      } catch {
        coverUrl = null;
      }
    }
    return {
      id: `${record.source}:${record.objectId}`,
      objectId: record.objectId,
      source: record.source,
      tripDayId: record.tripDayId,
      activityId: record.activityId,
      type: record.type,
      title: record.title,
      note: record.note,
      rating: record.rating,
      placeId: record.placeId,
      placeName: record.placeName,
      placeAddress: record.placeAddress,
      placeSource: record.placeSource,
      occurredOn: record.occurredOn,
      timeLocal: record.timeLocal,
      startTime: record.startTime,
      endTime: record.endTime,
      sortOrder: record.sortOrder,
      occurredTimezone: record.occurredTimezone,
      occurredAt: record.occurredAt,
      coverUrl,
    };
  }

  async listTimeline(
    userId: string,
    tripId: string,
    input: ListTimelineInput,
  ): Promise<TimelinePage> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50) {
      throw new DomainError('INVALID_REQUEST', '分页数量必须是 1–50 的整数', 400);
    }
    const range = { from: input.from, to: input.to };
    validateTimelineRange(range);
    const cursor =
      input.cursor !== undefined
        ? decodeTimelineCursor(input.cursor, userId, tripId, range)
        : undefined;
    const filter: TimelineListFilter = { ...range, cursor, limit: input.limit };
    const result = await this.timeline.listTimeline(userId, tripId, filter);
    const last = result.records.at(-1);
    return {
      data: await Promise.all(result.records.map((record) => this.toEntry(record))),
      page: {
        hasMore: result.hasMore,
        nextCursor:
          result.hasMore && last
            ? encodeTimelineCursor(userId, tripId, range, sortKey(last))
            : null,
      },
    };
  }
}
