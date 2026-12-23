export type TrashObjectType = 'activity' | 'checkin';
export type TrashObjectFilter = TrashObjectType | '';

export interface TrashActor {
  id: string;
  nickname: string;
  avatarUrl: string | null;
}

export interface TrashItem {
  objectType: TrashObjectType;
  objectId: string;
  tripId: string;
  title: string;
  tripDayId: string | null;
  activityId: string | null;
  checkinType: 'food' | 'attraction' | null;
  status: 'draft' | 'published' | null;
  deletedAt: string;
  deletedBy: TrashActor | null;
  purgeAfter: string;
}

export interface TrashTripEntry {
  objectType: 'trip';
  objectId: string;
  name: string;
  destinationName: string;
  startDate: string;
  endDate: string;
  deletedAt: string;
  deletedBy: TrashActor | null;
  purgeAfter: string;
}

export interface TrashCursor {
  deletedAt: string;
  id: string;
}

export interface TrashListFilter {
  objectType: TrashObjectFilter;
  cursor?: TrashCursor;
  limit: number;
}

export interface TrashListResult {
  trip: TrashTripEntry | null;
  records: TrashItem[];
  hasMore: boolean;
}

export interface TrashPage {
  trip: TrashTripEntry | null;
  data: TrashItem[];
  page: {
    nextCursor: string | null;
    hasMore: boolean;
  };
}

export interface TrashRestoreResult {
  objectType: TrashObjectType;
  objectId: string;
  tripId: string;
  version: number;
}

export interface TrashRepository {
  listTrash(userId: string, tripId: string, filter: TrashListFilter): Promise<TrashListResult>;
  restore(
    userId: string,
    objectType: TrashObjectType,
    objectId: string,
    requestId: string,
  ): Promise<TrashRestoreResult>;
}
