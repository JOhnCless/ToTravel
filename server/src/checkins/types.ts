import type { PoolClient } from 'pg';

export type CheckinType = 'food' | 'attraction';
export type CheckinStatus = 'draft' | 'published';

export interface CheckinFields {
  type: CheckinType;
  title: string;
  note?: string | null;
  rating?: number | null;
  placeId: string;
  occurredOn: string;
  occurredTimeLocal: string;
  occurredTimezone: string;
}

export interface CreateCheckinDraftInput extends CheckinFields {
  tripDayId?: string | null;
  activityId?: string | null;
}

export interface ValidatedCheckinDraftInput extends CreateCheckinDraftInput {
  status: 'draft';
  occurredAt: string;
}

export interface CheckinPublishState {
  status: CheckinStatus;
  deletedAt?: string | Date | null;
  deletedWithTripAt?: string | Date | null;
  photoCount: number;
  uploadedPhotoCount: number;
}

export type CheckinVisibilityState = Pick<
  CheckinPublishState,
  'status' | 'deletedAt' | 'deletedWithTripAt'
>;

export interface CreateCheckinRequest extends CreateCheckinDraftInput {
  companionMembershipIds?: string[];
}

export interface UpdateCheckinRequest extends Partial<CreateCheckinRequest> {
  version: number;
}

export interface CheckinCompanion {
  membershipId: string;
  userId: string;
  nickname: string;
  avatarUrl: string | null;
}

export interface CheckinPhoto {
  id: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  sortOrder: number;
  status: 'pending' | 'uploaded' | 'failed' | 'purged';
  url?: string;
}

export interface Checkin {
  id: string;
  tripId: string;
  tripDayId: string | null;
  activityId: string | null;
  type: CheckinType;
  status: CheckinStatus;
  title: string;
  note: string | null;
  rating: number | null;
  placeId: string;
  occurredOn: string;
  occurredTimeLocal: string;
  occurredTimezone: string;
  occurredAt: string;
  photos: CheckinPhoto[];
  companions: CheckinCompanion[];
  version: number;
  createdBy: string;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CheckinCursor {
  occurredAt: string;
  id: string;
}

export interface CheckinListFilter {
  cursor?: CheckinCursor;
  limit: number;
}

export interface CheckinListResult {
  records: Checkin[];
  hasMore: boolean;
}

export interface CheckinListPage {
  data: Checkin[];
  page: {
    nextCursor: string | null;
    hasMore: boolean;
  };
}

export interface CheckinAccessContext {
  id: string;
  tripId: string;
  status: CheckinStatus;
}

export interface PreparedPhotoUpload {
  photoId: string;
  objectKey: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  sizeBytes: number;
}

export interface ConfirmPhotoUpload {
  photoId: string;
  objectKey: string;
  sizeBytes: number;
  width?: number;
  height?: number;
}

export interface CheckinRepository {
  assertTripVisible(userId: string, tripId: string): Promise<void>;
  findAccessContext(userId: string, checkinId: string): Promise<CheckinAccessContext | null>;
  createDraft(
    client: PoolClient,
    userId: string,
    tripId: string,
    input: ValidatedCheckinDraftInput,
    companionMembershipIds: string[],
    requestId: string,
  ): Promise<Checkin>;
  findById(userId: string, checkinId: string): Promise<Checkin | null>;
  listPublished(
    userId: string,
    tripId: string,
    filter: CheckinListFilter,
  ): Promise<CheckinListResult>;
  updateCheckin(
    userId: string,
    checkinId: string,
    input: ValidatedCheckinDraftInput,
    companionMembershipIds: string[],
    version: number,
    requestId: string,
  ): Promise<Checkin>;
  deleteCheckin(
    userId: string,
    checkinId: string,
    version: number,
    requestId: string,
  ): Promise<void>;
  deletePhoto(
    userId: string,
    photoId: string,
    checkinVersion: number,
    requestId: string,
  ): Promise<Checkin>;
  createPhotoUploads(
    client: PoolClient,
    userId: string,
    checkinId: string,
    bucket: string,
    uploads: PreparedPhotoUpload[],
  ): Promise<void>;
  confirmPhotoUploads(
    client: PoolClient,
    userId: string,
    checkinId: string,
    uploads: ConfirmPhotoUpload[],
    head: (objectKey: string) => Promise<{ sizeBytes: number; mimeType: string | null } | null>,
    requestId: string,
  ): Promise<Checkin>;
}
