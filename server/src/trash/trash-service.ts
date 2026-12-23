import { DomainError } from '../errors.js';
import { decodeTrashCursor, encodeTrashCursor } from './cursor.js';
import type {
  TrashObjectFilter,
  TrashObjectType,
  TrashPage,
  TrashRepository,
  TrashRestoreResult,
} from './types.js';

export class TrashService {
  constructor(private readonly trash: TrashRepository) {}

  async listTrash(
    userId: string,
    tripId: string,
    input: { objectType: TrashObjectFilter; cursor?: string; limit: number },
  ): Promise<TrashPage> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50) {
      throw new DomainError('INVALID_REQUEST', '分页数量必须是 1–50 的整数', 400);
    }
    const cursor = input.cursor
      ? decodeTrashCursor(input.cursor, userId, tripId, input.objectType)
      : undefined;
    const result = await this.trash.listTrash(userId, tripId, {
      objectType: input.objectType,
      cursor,
      limit: input.limit,
    });
    const last = result.records.at(-1);
    return {
      trip: result.trip,
      data: result.records,
      page: {
        hasMore: result.hasMore,
        nextCursor:
          result.hasMore && last
            ? encodeTrashCursor(userId, tripId, input.objectType, {
                deletedAt: last.deletedAt,
                id: last.objectId,
              })
            : null,
      },
    };
  }

  restore(
    userId: string,
    objectType: TrashObjectType,
    objectId: string,
    requestId: string,
  ): Promise<TrashRestoreResult> {
    return this.trash.restore(userId, objectType, objectId, requestId);
  }
}
