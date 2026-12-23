import type { TripDateStatus, TripInput, TripSection } from './domain.js';

export interface TripRecord {
  id: string;
  name: string;
  destinationName: string;
  startDate: string;
  endDate: string;
  archivedAt: string | null;
  createdBy: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface Trip extends TripRecord {
  status: TripDateStatus;
}

export interface UpdateTripInput extends Partial<TripInput> {
  version: number;
}

export interface TripUpdateResult extends Trip {
  outOfRangeDays?: string[];
}

export type UpdateTripRecordResult =
  | { status: 'updated'; trip: TripRecord; outOfRangeDays: string[] }
  | { status: 'conflict'; current: TripRecord }
  | { status: 'not_found' };

export type ArchiveTripRecordResult =
  | { status: 'updated'; trip: TripRecord }
  | { status: 'conflict'; current: TripRecord }
  | { status: 'not_found' }
  | { status: 'forbidden' };

export type DeleteTripRecordResult =
  | { status: 'deleted' }
  | { status: 'conflict'; current: TripRecord }
  | { status: 'not_found' }
  | { status: 'forbidden' };

export type RestoreTripRecordResult =
  { status: 'updated'; trip: TripRecord } | { status: 'not_found' } | { status: 'forbidden' };

export interface Activity {
  id: string;
  tripId: string;
  tripDayId: string;
  title: string;
  note: string | null;
  placeId: string | null;
  startTime: string | null;
  endTime: string | null;
  sortOrder: number;
  outOfRange: boolean;
  version: number;
  createdBy: string;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TripDay {
  id: string;
  date: string;
  outOfRange: boolean;
  activities: Activity[];
}

export interface TripCursor {
  startDate: string;
  id: string;
}

export interface TripListFilter {
  section: TripSection;
  currentDate: string;
  cursor?: TripCursor;
  limit: number;
}

export interface TripRecordPage {
  records: TripRecord[];
  hasMore: boolean;
}

export interface TripListPage {
  data: Trip[];
  page: {
    nextCursor: string | null;
    hasMore: boolean;
  };
}

export interface TripRepository {
  createTrip(ownerId: string, input: TripInput, requestId?: string): Promise<TripRecord>;
  listTrips(userId: string, filter: TripListFilter): Promise<TripRecordPage>;
  findTripById(userId: string, tripId: string): Promise<TripRecord | null>;
  listTripDays(userId: string, tripId: string): Promise<TripDay[] | null>;
  updateTrip(
    userId: string,
    tripId: string,
    input: TripInput & { version: number },
    requestId?: string,
  ): Promise<UpdateTripRecordResult>;
  setArchived(
    userId: string,
    tripId: string,
    archived: boolean,
    version: number,
    requestId?: string,
  ): Promise<ArchiveTripRecordResult>;
  deleteTrip(
    userId: string,
    tripId: string,
    version: number,
    requestId?: string,
  ): Promise<DeleteTripRecordResult>;
  restoreTrip(userId: string, tripId: string, requestId?: string): Promise<RestoreTripRecordResult>;
}

export class TripError extends Error {
  constructor(
    public readonly code: 'NOT_FOUND' | 'FORBIDDEN' | 'VERSION_CONFLICT',
    message: string,
    public readonly statusCode: number,
    public readonly current?: Trip,
  ) {
    super(message);
    this.name = 'TripError';
  }
}
