import { DomainError } from '../errors.js';
import { normalizeToWgs84 } from './coordinates.js';
import type {
  CreatePlaceInput,
  Place,
  PlaceCandidate,
  PlaceRepository,
  PlaceSearchProvider,
} from './types.js';

interface SearchInput {
  tripId: string;
  q: string;
  city?: string;
  cursor?: string;
  limit: number;
}

function encodeCursor(input: {
  tripId: string;
  q: string;
  city: string | null;
  pageIndex: number;
}): string {
  return Buffer.from(JSON.stringify(input)).toString('base64url');
}

function decodeCursor(cursor: string, input: SearchInput): number {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    if (
      value.tripId !== input.tripId ||
      value.q !== input.q ||
      value.city !== (input.city || null) ||
      !Number.isInteger(value.pageIndex) ||
      (value.pageIndex as number) < 2
    )
      throw new Error('invalid');
    return value.pageIndex as number;
  } catch {
    throw new DomainError('INVALID_REQUEST', '搜索分页游标无效', 400);
  }
}

function trimmed(value: string | undefined, max: number): string | null {
  const result = value?.trim() || '';
  if (result.length > max) throw new DomainError('INVALID_REQUEST', '地点字段过长', 400);
  return result || null;
}

export class PlaceService {
  constructor(
    private readonly places: PlaceRepository,
    private readonly searchProvider: PlaceSearchProvider,
  ) {}

  async search(
    userId: string,
    input: SearchInput,
  ): Promise<{ data: PlaceCandidate[]; page: { nextCursor: string | null; hasMore: boolean } }> {
    const q = input.q.trim();
    if (!q || q.length > 100 || input.limit < 1 || input.limit > 20) {
      throw new DomainError('INVALID_REQUEST', '搜索关键词或分页数量不正确', 400);
    }
    const normalized = { ...input, q, city: input.city?.trim() || undefined };
    const pageIndex = input.cursor ? decodeCursor(input.cursor, normalized) : 1;
    await this.places.assertTripMember(userId, input.tripId);
    const result = await this.searchProvider.search({
      keyword: q,
      city: normalized.city,
      pageIndex,
      pageSize: input.limit,
    });
    return {
      data: result.data,
      page: {
        hasMore: result.hasMore,
        nextCursor: result.nextPageIndex
          ? encodeCursor({
              tripId: input.tripId,
              q,
              city: normalized.city || null,
              pageIndex: result.nextPageIndex,
            })
          : null,
      },
    };
  }

  async create(userId: string, input: CreatePlaceInput): Promise<Place> {
    const name = trimmed(input.name, 200);
    if (!name) throw new DomainError('INVALID_REQUEST', '地点名称不能为空', 400);
    if (input.source === 'tencent' && !input.sourcePlaceId?.trim()) {
      throw new DomainError('INVALID_REQUEST', '腾讯地点必须提供外部地点 ID', 400);
    }
    if (input.source === 'manual' && input.sourcePlaceId) {
      throw new DomainError('INVALID_REQUEST', '手动地点不能提供外部地点 ID', 400);
    }
    const coordinate = normalizeToWgs84(
      { latitude: input.latitude, longitude: input.longitude },
      input.coordinateSystem,
    );
    return this.places.createPlace(userId, {
      ...input,
      name,
      sourcePlaceId: input.sourcePlaceId?.trim(),
      address: trimmed(input.address, 500) ?? undefined,
      city: trimmed(input.city, 100) ?? undefined,
      province: trimmed(input.province, 100) ?? undefined,
      latitude: coordinate.latitude,
      longitude: coordinate.longitude,
      coordinateSystem: 'WGS84',
      sourceCoordinateSystem: input.coordinateSystem,
      sourceLatitude: input.latitude,
      sourceLongitude: input.longitude,
    });
  }
}
