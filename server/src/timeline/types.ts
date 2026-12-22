import type { CheckinType } from '../checkins/types.js';

export type TimelineSource = 'activity' | 'checkin';

export interface TimelineDateRange {
  from?: string;
  to?: string;
}

export interface TimelineSortKey {
  occurredOn: string;
  timeLocal: string | null;
  source: TimelineSource;
  sortOrder: number | null;
  objectId: string;
}

export interface TimelineListFilter extends TimelineDateRange {
  cursor?: TimelineSortKey;
  limit: number;
}

export interface TimelineEntryRecord extends TimelineSortKey {
  tripId: string;
  tripDayId: string | null;
  activityId: string | null;
  type: CheckinType | null;
  title: string;
  note: string | null;
  rating: number | null;
  placeId: string | null;
  placeName: string | null;
  placeAddress: string | null;
  placeSource: 'tencent' | 'manual' | null;
  startTime: string | null;
  endTime: string | null;
  occurredTimezone: string | null;
  occurredAt: string | null;
  coverObjectKey: string | null;
}

export interface TimelineEntry {
  id: string;
  objectId: string;
  source: TimelineSource;
  tripDayId: string | null;
  activityId: string | null;
  type: CheckinType | null;
  title: string;
  note: string | null;
  rating: number | null;
  placeId: string | null;
  placeName: string | null;
  placeAddress: string | null;
  placeSource: 'tencent' | 'manual' | null;
  occurredOn: string;
  timeLocal: string | null;
  startTime: string | null;
  endTime: string | null;
  sortOrder: number | null;
  occurredTimezone: string | null;
  occurredAt: string | null;
  coverUrl: string | null;
}

export interface TimelineRecordPage {
  records: TimelineEntryRecord[];
  hasMore: boolean;
}

export interface TimelinePage {
  data: TimelineEntry[];
  page: {
    nextCursor: string | null;
    hasMore: boolean;
  };
}

export interface TimelineRepository {
  listTimeline(
    userId: string,
    tripId: string,
    filter: TimelineListFilter,
  ): Promise<TimelineRecordPage>;
}
