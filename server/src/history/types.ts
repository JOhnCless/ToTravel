export type HistoryObjectType =
  | 'trip'
  | 'membership'
  | 'invitation'
  | 'trip_day'
  | 'activity'
  | 'checkin'
  | 'checkin_photo'
  | 'account';

export type HistoryObjectFilter = {
  objectType: 'activity' | 'checkin';
  objectId: string;
};

export interface HistoryCursor {
  createdAt: string;
  id: string;
}

export interface HistoryListFilter {
  cursor?: HistoryCursor;
  limit: number;
  object?: HistoryObjectFilter;
}

export interface HistoryActor {
  id: string | null;
  nickname: string | null;
  avatarUrl: string | null;
}

export interface HistoryEvent {
  id: string;
  action: string;
  object: {
    type: HistoryObjectType;
    id: string | null;
  };
  actor: HistoryActor | null;
  requestId: string | null;
  createdAt: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

export interface HistoryEventRecord {
  id: string;
  action: string;
  objectType: HistoryObjectType;
  objectId: string | null;
  actorUserId: string | null;
  actorDisplay: unknown;
  requestId: string | null;
  createdAt: string;
  before: unknown;
  after: unknown;
}

export interface HistoryRecordPage {
  records: HistoryEventRecord[];
  hasMore: boolean;
}

export interface HistoryPage {
  data: HistoryEvent[];
  page: {
    nextCursor: string | null;
    hasMore: boolean;
  };
}

export interface HistoryRepository {
  listHistory(
    userId: string,
    tripId: string,
    filter: HistoryListFilter,
  ): Promise<HistoryRecordPage>;
}
