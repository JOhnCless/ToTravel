import type { PoolClient } from 'pg';

import { DomainError } from '../errors.js';
import type {
  IdempotentExecution,
  IdempotentRequest,
  IdempotentResponse,
} from '../idempotency/postgres-idempotency-repository.js';
import { hashIdempotentRequest } from '../idempotency/request.js';
import type { PhotoStorage } from '../storage/photo-storage.js';
import { decodeCheckinCursor, encodeCheckinCursor } from './cursor.js';
import { validateCheckinDraftInput } from './domain.js';
import { withPhotoDownloadUrls } from './photo-urls.js';
import type {
  Checkin,
  CheckinListPage,
  CheckinRepository,
  CreateCheckinRequest,
  UpdateCheckinRequest,
} from './types.js';

interface IdempotencyExecutor {
  execute<T>(
    request: IdempotentRequest,
    operation: (client: PoolClient) => Promise<IdempotentResponse<T>>,
  ): Promise<IdempotentExecution<T>>;
}

export class CheckinService {
  constructor(
    private readonly checkins: CheckinRepository,
    private readonly idempotency: IdempotencyExecutor,
    private readonly storage?: PhotoStorage,
  ) {}

  async createDraft(
    userId: string,
    tripId: string,
    input: CreateCheckinRequest,
    idempotencyKey: string,
    requestId: string,
  ): Promise<IdempotentExecution<Checkin>> {
    await this.checkins.assertTripVisible(userId, tripId);
    const { companionMembershipIds: requestedCompanions, ...fields } = input;
    const companionIds = requestedCompanions ?? [];
    if (companionIds.length > 6 || new Set(companionIds).size !== companionIds.length) {
      throw new DomainError('INVALID_REQUEST', '同伴不能重复且最多选择 6 人', 400);
    }
    const companions = [...companionIds].sort();
    const validated = validateCheckinDraftInput(fields);
    const requestHash = hashIdempotentRequest({ tripId, fields: validated, companions });
    return this.idempotency.execute<Checkin>(
      {
        userId,
        endpoint: 'POST /trips/:tripId/checkins',
        key: idempotencyKey,
        requestHash,
      },
      async (client): Promise<IdempotentResponse<Checkin>> => ({
        statusCode: 201,
        body: await this.checkins.createDraft(
          client,
          userId,
          tripId,
          validated,
          companions,
          requestId,
        ),
      }),
    );
  }

  async updateCheckin(
    userId: string,
    checkinId: string,
    input: UpdateCheckinRequest,
    requestId: string,
  ): Promise<Checkin> {
    if (!Number.isInteger(input.version) || input.version < 1) {
      throw new DomainError('INVALID_REQUEST', '版本号必须是正整数', 400);
    }
    const current = await this.getCheckin(userId, checkinId);
    const { version, companionMembershipIds: requestedCompanions, ...patch } = input;
    const companions = requestedCompanions ?? current.companions.map((item) => item.membershipId);
    if (companions.length > 6 || new Set(companions).size !== companions.length) {
      throw new DomainError('INVALID_REQUEST', '同伴不能重复且最多选择 6 人', 400);
    }
    const sortedCompanions = [...companions].sort();
    const merged = validateCheckinDraftInput({
      tripDayId: current.tripDayId,
      activityId: current.activityId,
      type: current.type,
      title: current.title,
      note: current.note,
      rating: current.rating,
      placeId: current.placeId,
      occurredOn: current.occurredOn,
      occurredTimeLocal: current.occurredTimeLocal,
      occurredTimezone: current.occurredTimezone,
      ...patch,
    });
    return withPhotoDownloadUrls(
      await this.checkins.updateCheckin(
        userId,
        checkinId,
        merged,
        sortedCompanions,
        version,
        requestId,
      ),
      this.storage,
    );
  }

  async deleteCheckin(
    userId: string,
    checkinId: string,
    version: number,
    requestId: string,
  ): Promise<void> {
    if (!Number.isInteger(version) || version < 1) {
      throw new DomainError('INVALID_REQUEST', '版本号必须是正整数', 400);
    }
    return this.checkins.deleteCheckin(userId, checkinId, version, requestId);
  }

  async deletePhoto(
    userId: string,
    photoId: string,
    checkinVersion: number,
    requestId: string,
  ): Promise<Checkin> {
    if (!Number.isInteger(checkinVersion) || checkinVersion < 1) {
      throw new DomainError('INVALID_REQUEST', '打卡版本号必须是正整数', 400);
    }
    return withPhotoDownloadUrls(
      await this.checkins.deletePhoto(userId, photoId, checkinVersion, requestId),
      this.storage,
    );
  }

  async getCheckin(userId: string, checkinId: string): Promise<Checkin> {
    const checkin = await this.checkins.findById(userId, checkinId);
    if (!checkin) throw new DomainError('NOT_FOUND', '打卡不存在或不可见', 404);
    return withPhotoDownloadUrls(checkin, this.storage);
  }

  async listCheckins(
    userId: string,
    tripId: string,
    input: { cursor?: string; limit: number },
  ): Promise<CheckinListPage> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50) {
      throw new DomainError('INVALID_REQUEST', '分页数量必须是 1–50 的整数', 400);
    }
    const cursor = input.cursor ? decodeCheckinCursor(input.cursor, userId, tripId) : undefined;
    const result = await this.checkins.listPublished(userId, tripId, {
      cursor,
      limit: input.limit,
    });
    const last = result.records.at(-1);
    return {
      data: await Promise.all(
        result.records.map((checkin) => withPhotoDownloadUrls(checkin, this.storage)),
      ),
      page: {
        hasMore: result.hasMore,
        nextCursor:
          result.hasMore && last
            ? encodeCheckinCursor(userId, tripId, {
                occurredAt: last.occurredAt,
                id: last.id,
              })
            : null,
      },
    };
  }
}
