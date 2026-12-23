import { API_BASE_URL } from '../config';

export const SESSION_STORAGE_KEY = 'totravel.auth.session.v1';

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface AuthUser {
  id: string;
  nickname: string;
  avatarUrl: string | null;
  status: 'active' | 'cancelled';
  createdAt: string;
  updatedAt: string;
}

export interface LoginResult extends SessionTokens {
  user: AuthUser;
}

export interface ProfileInput {
  nickname?: string;
  avatarUrl?: string;
}

export interface CancellationOwnedTrip {
  tripId: string;
  name: string;
  activeMemberCount: number;
  requiredAction: 'transfer' | 'delete';
}

export interface CancellationPreflight {
  canCancel: boolean;
  ownedTrips: CancellationOwnedTrip[];
}

export type TripSection = 'active' | 'completed' | 'archived' | 'trash';
export type TripDateStatus = 'upcoming' | 'ongoing' | 'completed';

export interface TripInput {
  name: string;
  destinationName: string;
  startDate: string;
  endDate: string;
}

export interface Trip extends TripInput {
  id: string;
  status: TripDateStatus;
  archivedAt: string | null;
  createdBy: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface TripUpdateResult extends Trip {
  outOfRangeDays?: string[];
}

export interface TripListPage {
  data: Trip[];
  page: {
    nextCursor: string | null;
    hasMore: boolean;
  };
}

export type TrashObjectType = 'activity' | 'checkin';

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

export interface TrashPage {
  trip: TrashTripEntry | null;
  data: TrashItem[];
  page: { nextCursor: string | null; hasMore: boolean };
}

export interface ListTrashOptions {
  objectType?: TrashObjectType;
  cursor?: string;
  limit?: number;
}

export type HistoryObjectType =
  | 'trip'
  | 'membership'
  | 'invitation'
  | 'trip_day'
  | 'activity'
  | 'checkin'
  | 'checkin_photo'
  | 'account';

export interface HistoryEvent {
  id: string;
  action: string;
  object: { type: HistoryObjectType; id: string | null };
  actor: { id: string | null; nickname: string | null; avatarUrl: string | null } | null;
  requestId: string | null;
  createdAt: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

export interface HistoryPage {
  data: HistoryEvent[];
  page: { nextCursor: string | null; hasMore: boolean };
}

export interface ListTripHistoryOptions {
  cursor?: string;
  limit?: number;
  objectType?: 'activity' | 'checkin';
  objectId?: string;
}

export interface TimelineEntry {
  id: string;
  objectId: string;
  source: 'activity' | 'checkin';
  tripDayId: string | null;
  activityId: string | null;
  type: 'food' | 'attraction' | null;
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

export interface TimelinePage {
  data: TimelineEntry[];
  page: { nextCursor: string | null; hasMore: boolean };
}

export interface GetTimelineOptions {
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

export interface TripStats {
  days: number;
  cities: number;
  places: number;
  checkins: number;
  photos: number;
  foodCheckins: number;
}

export interface GetTripStatsOptions {
  from?: string;
  to?: string;
}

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

export interface InvitationCreation {
  id: string;
  token: string;
  status: 'pending';
  expiresAt: string;
}

export interface InvitationApplication {
  id: string;
  status: 'pending';
  expiresAt: string;
}

export interface PendingInvitation {
  id: string;
  status: 'pending';
  applicant: Pick<AuthUser, 'id' | 'nickname' | 'avatarUrl'>;
  createdAt: string;
  expiresAt: string;
}

export interface TripMember {
  id: string;
  userId: string;
  role: 'owner' | 'member';
  nickname: string;
  avatarUrl: string | null;
  joinedAt: string;
}

export interface Place {
  id: string;
  tripId: string;
  source: 'tencent' | 'manual';
  sourcePlaceId: string | null;
  name: string;
  address: string | null;
  city: string | null;
  province: string | null;
  coordinateSystem: 'WGS84';
  latitude: number;
  longitude: number;
  createdAt: string;
}

export type PlaceCandidate = Omit<
  Place,
  'id' | 'tripId' | 'createdAt' | 'coordinateSystem' | 'source' | 'sourcePlaceId'
> & {
  source: 'tencent';
  sourcePlaceId: string;
  coordinateSystem: 'GCJ-02';
};

export interface PlaceSearchPage {
  data: PlaceCandidate[];
  page: { nextCursor: string | null; hasMore: boolean };
}

export interface CreatePlaceInput {
  tripId: string;
  source: 'tencent' | 'manual';
  sourcePlaceId?: string;
  name: string;
  address?: string;
  city?: string;
  province?: string;
  coordinateSystem: 'WGS84' | 'GCJ-02';
  latitude: number;
  longitude: number;
}

export interface ActivityInput {
  tripDayId?: string;
  title: string;
  note?: string | null;
  placeId?: string | null;
  startTime?: string | null;
  endTime?: string | null;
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
  type: 'food' | 'attraction';
  status: 'draft' | 'published';
  title: string;
  note: string | null;
  rating: number | null;
  placeId: string;
  occurredOn: string;
  occurredTimeLocal: string;
  occurredTimezone: string;
  occurredAt: string;
  photos: CheckinPhoto[];
  companions: {
    membershipId: string;
    userId: string;
    nickname: string;
    avatarUrl: string | null;
  }[];
  version: number;
  createdBy: string;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CheckinInput {
  tripDayId?: string | null;
  activityId?: string | null;
  type: 'food' | 'attraction';
  title: string;
  note?: string | null;
  rating?: number | null;
  placeId: string;
  occurredOn: string;
  occurredTimeLocal: string;
  occurredTimezone: string;
  companionMembershipIds?: string[];
}

export interface PhotoUploadTarget {
  photoId: string;
  objectKey: string;
  uploadUrl: string;
  expiresAt: string;
}

export interface ConfirmPhotoUpload {
  photoId: string;
  objectKey: string;
  sizeBytes: number;
  width?: number;
  height?: number;
}

export interface TripMapMarker {
  id: string;
  objectId: string;
  source: 'activity' | 'checkin';
  type: 'food' | 'attraction' | null;
  title: string;
  tripDayId: string | null;
  placeId: string;
  placeName: string;
  placeSource: 'tencent' | 'manual';
  occurredOn: string;
  timeLocal: string | null;
  coordinateSystem: 'GCJ-02';
  latitude: number;
  longitude: number;
}

export interface TripMapPolylinePoint {
  id: string;
  objectId: string;
  occurredAt: string;
  latitude: number;
  longitude: number;
}

export interface TripMap {
  data: TripMapMarker[];
  polyline: {
    coordinateSystem: 'GCJ-02';
    isActualTrack: false;
    points: TripMapPolylinePoint[];
  };
}

export interface StorageAdapter {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  remove(key: string): void;
}

export interface WxResponse {
  statusCode: number;
  data: unknown;
}

export interface WxRequestOptions {
  url: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT';
  header: Record<string, string>;
  data?: unknown;
  success(response: WxResponse): void;
  fail(error: unknown): void;
}

export type RequestFunction = (options: WxRequestOptions) => void;
export type LoginFunction = (callbacks: {
  success(result: { code: string }): void;
  fail(error: unknown): void;
}) => void;

export interface ApiClientDependencies {
  baseUrl?: string;
  request?: RequestFunction;
  login?: LoginFunction;
  storage?: StorageAdapter;
}

interface RequestOptions {
  method?: WxRequestOptions['method'];
  data?: unknown;
  authenticate?: boolean;
  headers?: Record<string, string>;
}

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number,
    public readonly requestId?: string,
    public readonly current?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const defaultStorage: StorageAdapter = {
  get: (key) => wx.getStorageSync(key) as unknown,
  set: (key, value) => wx.setStorageSync(key, value),
  remove: (key) => wx.removeStorageSync(key),
};

const defaultRequest: RequestFunction = (options) => {
  wx.request({
    url: options.url,
    method: options.method as WechatMiniprogram.RequestOption['method'],
    header: options.header,
    data: options.data as WechatMiniprogram.RequestOption['data'],
    success: (response) => {
      options.success({ statusCode: response.statusCode, data: response.data });
    },
    fail: options.fail,
  });
};

const defaultLogin: LoginFunction = (callbacks) => {
  wx.login({
    success: (result) => callbacks.success({ code: result.code }),
    fail: callbacks.fail,
  });
};

function isTokens(value: unknown): value is SessionTokens {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const tokens = value as Partial<SessionTokens>;
  return (
    typeof tokens.accessToken === 'string' &&
    tokens.accessToken.length > 0 &&
    typeof tokens.refreshToken === 'string' &&
    tokens.refreshToken.length > 0 &&
    typeof tokens.expiresIn === 'number' &&
    Number.isFinite(tokens.expiresIn)
  );
}

function responseError(statusCode: number, data: unknown): ApiError {
  const body = data as
    | { error?: { code?: unknown; message?: unknown; requestId?: unknown; current?: unknown } }
    | undefined;
  const code = typeof body?.error?.code === 'string' ? body.error.code : 'REQUEST_FAILED';
  const message =
    typeof body?.error?.message === 'string' ? body.error.message : '请求失败，请稍后重试';
  const requestId = typeof body?.error?.requestId === 'string' ? body.error.requestId : undefined;
  return new ApiError(code, message, statusCode, requestId, body?.error?.current);
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly requestImpl: RequestFunction;
  private readonly loginImpl: LoginFunction;
  private readonly storage: StorageAdapter;
  private refreshPromise: Promise<SessionTokens> | null = null;

  constructor(dependencies: ApiClientDependencies = {}) {
    this.baseUrl = (dependencies.baseUrl ?? API_BASE_URL).replace(/\/$/, '');
    this.requestImpl = dependencies.request ?? defaultRequest;
    this.loginImpl = dependencies.login ?? defaultLogin;
    this.storage = dependencies.storage ?? defaultStorage;
  }

  hasSession(): boolean {
    return this.getTokens() !== null;
  }

  clearSession(): void {
    this.storage.remove(SESSION_STORAGE_KEY);
  }

  async login(profile: ProfileInput = {}): Promise<LoginResult> {
    const code = await new Promise<string>((resolve, reject) => {
      this.loginImpl({
        success: (result) => {
          if (result.code) {
            resolve(result.code);
          } else {
            reject(new ApiError('WECHAT_LOGIN_FAILED', '未获取到微信登录凭证', 0));
          }
        },
        fail: () => reject(new ApiError('WECHAT_LOGIN_FAILED', '微信登录已取消或失败', 0)),
      });
    });
    const result = await this.rawRequest<LoginResult>('/auth/login', {
      method: 'POST',
      data: { code, ...profile },
      authenticate: false,
    });
    this.saveTokens(result);
    return result;
  }

  async logout(): Promise<void> {
    try {
      await this.request<unknown>('/auth/logout', { method: 'POST' });
    } finally {
      this.clearSession();
    }
  }

  getMe(): Promise<AuthUser> {
    return this.request<AuthUser>('/me');
  }

  updateMe(input: ProfileInput): Promise<AuthUser> {
    return this.request<AuthUser>('/me', { method: 'PATCH', data: input });
  }

  getCancellationPreflight(): Promise<CancellationPreflight> {
    return this.request<CancellationPreflight>('/me/cancel/preflight');
  }

  async cancelAccount(): Promise<void> {
    await this.request<void>('/me/cancel', {
      method: 'POST',
      data: { confirmation: '注销账号' },
    });
    this.clearSession();
  }

  listTrips(section: TripSection, cursor?: string, limit = 20): Promise<TripListPage> {
    const query = [`section=${encodeURIComponent(section)}`, `limit=${limit}`];
    if (cursor) {
      query.push(`cursor=${encodeURIComponent(cursor)}`);
    }
    return this.request<TripListPage>(`/trips?${query.join('&')}`);
  }

  createTrip(input: TripInput): Promise<Trip> {
    return this.request<Trip>('/trips', { method: 'POST', data: input });
  }

  getTrip(tripId: string): Promise<Trip> {
    return this.request<Trip>(`/trips/${encodeURIComponent(tripId)}`);
  }

  updateTrip(tripId: string, input: TripInput & { version: number }): Promise<TripUpdateResult> {
    return this.request<TripUpdateResult>(`/trips/${encodeURIComponent(tripId)}`, {
      method: 'PATCH',
      data: input,
    });
  }

  setArchived(tripId: string, archived: boolean, version: number): Promise<Trip> {
    return this.request<Trip>(`/trips/${encodeURIComponent(tripId)}/archive`, {
      method: 'POST',
      data: { archived, version },
    });
  }

  deleteTrip(tripId: string, version: number): Promise<void> {
    return this.request<void>(`/trips/${encodeURIComponent(tripId)}`, {
      method: 'DELETE',
      data: { version },
    });
  }

  restoreTrip(tripId: string): Promise<Trip> {
    return this.request<Trip>(`/trips/${encodeURIComponent(tripId)}/restore`, { method: 'POST' });
  }

  listTrash(tripId: string, options: ListTrashOptions = {}): Promise<TrashPage> {
    const query = [`limit=${options.limit ?? 20}`];
    if (options.objectType) query.push(`objectType=${options.objectType}`);
    if (options.cursor) query.push(`cursor=${encodeURIComponent(options.cursor)}`);
    return this.request<TrashPage>(`/trips/${encodeURIComponent(tripId)}/trash?${query.join('&')}`);
  }

  restoreTrashObject(
    objectType: TrashObjectType,
    objectId: string,
  ): Promise<{ objectType: TrashObjectType; objectId: string; tripId: string; version: number }> {
    return this.request(`/trash/${objectType}/${encodeURIComponent(objectId)}/restore`, {
      method: 'POST',
    });
  }

  getTripDays(tripId: string): Promise<TripDay[]> {
    return this.request<TripDay[]>(`/trips/${encodeURIComponent(tripId)}/days`);
  }

  listTripHistory(tripId: string, options: ListTripHistoryOptions = {}): Promise<HistoryPage> {
    const query = [`limit=${options.limit ?? 20}`];
    if (options.cursor) query.push(`cursor=${encodeURIComponent(options.cursor)}`);
    if (options.objectType) query.push(`objectType=${encodeURIComponent(options.objectType)}`);
    if (options.objectId) query.push(`objectId=${encodeURIComponent(options.objectId)}`);
    return this.request<HistoryPage>(
      `/trips/${encodeURIComponent(tripId)}/history?${query.join('&')}`,
    );
  }

  getTimeline(tripId: string, options: GetTimelineOptions = {}): Promise<TimelinePage> {
    const query = [`limit=${options.limit ?? 20}`];
    if (options.from) query.push(`from=${encodeURIComponent(options.from)}`);
    if (options.to) query.push(`to=${encodeURIComponent(options.to)}`);
    if (options.cursor) query.push(`cursor=${encodeURIComponent(options.cursor)}`);
    return this.request<TimelinePage>(
      `/trips/${encodeURIComponent(tripId)}/timeline?${query.join('&')}`,
    );
  }

  getTripStats(tripId: string, options: GetTripStatsOptions = {}): Promise<TripStats> {
    const query: string[] = [];
    if (options.from) query.push(`from=${encodeURIComponent(options.from)}`);
    if (options.to) query.push(`to=${encodeURIComponent(options.to)}`);
    const suffix = query.length > 0 ? `?${query.join('&')}` : '';
    return this.request<TripStats>(`/trips/${encodeURIComponent(tripId)}/stats${suffix}`);
  }

  createInvitation(tripId: string): Promise<InvitationCreation> {
    return this.request<InvitationCreation>(`/trips/${encodeURIComponent(tripId)}/invitations`, {
      method: 'POST',
    });
  }

  applyInvitation(token: string): Promise<InvitationApplication> {
    return this.request<InvitationApplication>('/invitations/apply', {
      method: 'POST',
      data: { token },
    });
  }

  listPendingInvitations(tripId: string): Promise<PendingInvitation[]> {
    return this.request<{ data: PendingInvitation[] }>(
      `/trips/${encodeURIComponent(tripId)}/invitations?status=pending`,
    ).then((result) => result.data);
  }

  respondInvitation(
    invitationId: string,
    decision: 'approved' | 'rejected',
  ): Promise<{ id: string; status: 'approved' | 'rejected' }> {
    return this.request(`/invitations/${encodeURIComponent(invitationId)}/respond`, {
      method: 'POST',
      data: { decision },
    });
  }

  revokeInvitation(invitationId: string): Promise<{ id: string; status: 'revoked' }> {
    return this.request(`/invitations/${encodeURIComponent(invitationId)}/revoke`, {
      method: 'POST',
    });
  }

  listMembers(tripId: string): Promise<TripMember[]> {
    return this.request<{ data: TripMember[] }>(
      `/trips/${encodeURIComponent(tripId)}/members`,
    ).then((result) => result.data);
  }

  leaveTrip(tripId: string): Promise<void> {
    return this.request<void>(`/trips/${encodeURIComponent(tripId)}/leave`, { method: 'POST' });
  }

  transferOwnership(tripId: string, membershipId: string): Promise<void> {
    return this.request<void>(`/trips/${encodeURIComponent(tripId)}/owner-transfer`, {
      method: 'POST',
      data: { membershipId },
    });
  }

  removeMember(tripId: string, membershipId: string): Promise<void> {
    return this.request<void>(
      `/trips/${encodeURIComponent(tripId)}/members/${encodeURIComponent(membershipId)}`,
      { method: 'DELETE' },
    );
  }

  createActivity(tripId: string, input: ActivityInput & { tripDayId: string }): Promise<Activity> {
    return this.request<Activity>(`/trips/${encodeURIComponent(tripId)}/activities`, {
      method: 'POST',
      data: input,
    });
  }

  updateActivity(
    activityId: string,
    input: ActivityInput & { version: number },
  ): Promise<Activity> {
    return this.request<Activity>(`/activities/${encodeURIComponent(activityId)}`, {
      method: 'PATCH',
      data: input,
    });
  }

  deleteActivity(activityId: string, version: number): Promise<void> {
    return this.request<void>(`/activities/${encodeURIComponent(activityId)}`, {
      method: 'DELETE',
      data: { version },
    });
  }

  reorderActivities(tripId: string, tripDayId: string, activityIds: string[]): Promise<Activity[]> {
    return this.request<{ data: Activity[] }>(
      `/trips/${encodeURIComponent(tripId)}/activities/reorder`,
      { method: 'POST', data: { tripDayId, activityIds } },
    ).then((result) => result.data);
  }

  searchPlaces(
    tripId: string,
    q: string,
    city?: string,
    cursor?: string,
    limit = 10,
  ): Promise<PlaceSearchPage> {
    const query = [
      `tripId=${encodeURIComponent(tripId)}`,
      `q=${encodeURIComponent(q)}`,
      `limit=${limit}`,
    ];
    if (city) query.push(`city=${encodeURIComponent(city)}`);
    if (cursor) query.push(`cursor=${encodeURIComponent(cursor)}`);
    return this.request<PlaceSearchPage>(`/places/search?${query.join('&')}`);
  }

  createPlace(input: CreatePlaceInput): Promise<Place> {
    return this.request<Place>('/places', { method: 'POST', data: input });
  }

  getTripMap(tripId: string): Promise<TripMap> {
    return this.request<TripMap>(`/trips/${encodeURIComponent(tripId)}/map`);
  }

  createCheckin(tripId: string, input: CheckinInput, idempotencyKey: string): Promise<Checkin> {
    return this.request<Checkin>(`/trips/${encodeURIComponent(tripId)}/checkins`, {
      method: 'POST',
      data: input,
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  getCheckin(checkinId: string): Promise<Checkin> {
    return this.request<Checkin>(`/checkins/${encodeURIComponent(checkinId)}`);
  }

  listCheckins(
    tripId: string,
    limit = 50,
    cursor?: string,
  ): Promise<{ data: Checkin[]; page: { nextCursor: string | null; hasMore: boolean } }> {
    const query = [`limit=${limit}`];
    if (cursor) query.push(`cursor=${encodeURIComponent(cursor)}`);
    return this.request(`/trips/${encodeURIComponent(tripId)}/checkins?${query.join('&')}`);
  }

  updateCheckin(
    checkinId: string,
    input: Partial<CheckinInput> & { version: number },
  ): Promise<Checkin> {
    return this.request<Checkin>(`/checkins/${encodeURIComponent(checkinId)}`, {
      method: 'PATCH',
      data: input,
    });
  }

  deleteCheckin(checkinId: string, version: number): Promise<void> {
    return this.request<void>(`/checkins/${encodeURIComponent(checkinId)}`, {
      method: 'DELETE',
      data: { version },
    });
  }

  createPhotoUploadUrls(
    checkinId: string,
    files: {
      fileName: string;
      mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
      sizeBytes: number;
    }[],
    idempotencyKey: string,
  ): Promise<PhotoUploadTarget[]> {
    return this.request<{ data: PhotoUploadTarget[] }>(
      `/checkins/${encodeURIComponent(checkinId)}/photos/upload-url`,
      { method: 'POST', data: { files }, headers: { 'Idempotency-Key': idempotencyKey } },
    ).then((result) => result.data);
  }

  confirmPhotoUploads(
    checkinId: string,
    uploads: ConfirmPhotoUpload[],
    idempotencyKey: string,
  ): Promise<Checkin> {
    return this.request<Checkin>(`/checkins/${encodeURIComponent(checkinId)}/photos/confirm`, {
      method: 'POST',
      data: { uploads },
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  deleteCheckinPhoto(photoId: string, checkinVersion: number): Promise<Checkin> {
    return this.request<Checkin>(`/checkin-photos/${encodeURIComponent(photoId)}`, {
      method: 'DELETE',
      data: { checkinVersion },
    });
  }

  uploadPhotoBinary(uploadUrl: string, data: ArrayBuffer, mimeType: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.requestImpl({
        url: uploadUrl,
        method: 'PUT',
        header: { 'content-type': mimeType },
        data,
        success: (response) => {
          if (response.statusCode >= 200 && response.statusCode < 300) resolve();
          else reject(responseError(response.statusCode, response.data));
        },
        fail: () => reject(new ApiError('NETWORK_ERROR', '照片上传网络连接失败', 0)),
      });
    });
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const authenticate = options.authenticate !== false;
    const tokens = authenticate ? this.getTokens() : null;
    if (authenticate && !tokens) {
      throw new ApiError('UNAUTHORIZED', '请先登录', 401);
    }

    try {
      return await this.rawRequest<T>(path, options, tokens?.accessToken);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'ACCOUNT_CANCELLED') {
        this.clearSession();
        throw error;
      }
      if (!authenticate || !(error instanceof ApiError) || error.statusCode !== 401) {
        throw error;
      }
      const rotated = await this.refreshSession();
      try {
        return await this.rawRequest<T>(path, options, rotated.accessToken);
      } catch (retryError) {
        if (
          retryError instanceof ApiError &&
          (retryError.statusCode === 401 || retryError.code === 'ACCOUNT_CANCELLED')
        ) {
          this.clearSession();
        }
        throw retryError;
      }
    }
  }

  private getTokens(): SessionTokens | null {
    const stored = this.storage.get(SESSION_STORAGE_KEY);
    return isTokens(stored) ? stored : null;
  }

  private saveTokens(tokens: SessionTokens): void {
    if (!isTokens(tokens)) {
      throw new ApiError('INVALID_RESPONSE', '登录服务返回了无效会话', 0);
    }
    this.storage.set(SESSION_STORAGE_KEY, {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
    });
  }

  private refreshSession(): Promise<SessionTokens> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    const tokens = this.getTokens();
    if (!tokens) {
      return Promise.reject(new ApiError('UNAUTHORIZED', '请先登录', 401));
    }

    this.refreshPromise = this.rawRequest<SessionTokens>('/auth/refresh', {
      method: 'POST',
      data: { refreshToken: tokens.refreshToken },
      authenticate: false,
    })
      .then((rotated) => {
        this.saveTokens(rotated);
        return rotated;
      })
      .catch((error: unknown) => {
        this.clearSession();
        throw error;
      })
      .finally(() => {
        this.refreshPromise = null;
      });
    return this.refreshPromise;
  }

  private rawRequest<T>(path: string, options: RequestOptions, accessToken?: string): Promise<T> {
    const header: Record<string, string> = {
      'content-type': 'application/json',
      ...options.headers,
    };
    if (accessToken) {
      header.Authorization = `Bearer ${accessToken}`;
    }
    return new Promise<T>((resolve, reject) => {
      this.requestImpl({
        url: `${this.baseUrl}${path}`,
        method: options.method ?? 'GET',
        header,
        data: options.data,
        success: (response) => {
          if (response.statusCode >= 200 && response.statusCode < 300) {
            resolve(response.data as T);
          } else {
            reject(responseError(response.statusCode, response.data));
          }
        },
        fail: () => reject(new ApiError('NETWORK_ERROR', '网络连接失败，请稍后重试', 0)),
      });
    });
  }
}

export const apiClient = new ApiClient();
