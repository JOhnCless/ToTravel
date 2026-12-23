import {
  getTripDateStatus,
  localDateInTimeZone,
  parseDateOnly,
  TripValidationError,
  validateTripInput,
  type TripInput,
  type TripSection,
} from './domain.js';
import {
  TripError,
  type Trip,
  type TripCursor,
  type TripDay,
  type TripListPage,
  type TripRecord,
  type TripRepository,
  type TripUpdateResult,
  type UpdateTripInput,
} from './types.js';

interface ListTripsInput {
  section: TripSection;
  cursor?: string;
  limit: number;
}

function encodeCursor(userId: string, section: TripSection, cursor: TripCursor): string {
  return Buffer.from(JSON.stringify({ userId, section, ...cursor })).toString('base64url');
}

function decodeCursor(cursor: string, userId: string, section: TripSection): TripCursor {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      userId?: unknown;
      section?: unknown;
      startDate?: unknown;
      id?: unknown;
    };
    if (
      value.userId !== userId ||
      value.section !== section ||
      typeof value.startDate !== 'string' ||
      typeof value.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.id)
    ) {
      throw new Error('invalid cursor');
    }
    parseDateOnly(value.startDate);
    return { startDate: value.startDate, id: value.id };
  } catch (error) {
    if (error instanceof TripValidationError) {
      throw new TripValidationError('分页游标无效');
    }
    throw new TripValidationError('分页游标无效');
  }
}

export class TripService {
  constructor(
    private readonly trips: TripRepository,
    private readonly timeZone = 'Asia/Shanghai',
    private readonly now: () => Date = () => new Date(),
  ) {}

  private toTrip(trip: TripRecord): Trip {
    return {
      ...trip,
      status: getTripDateStatus(trip.startDate, trip.endDate, this.timeZone, this.now()),
    };
  }

  async createTrip(userId: string, input: TripInput, requestId?: string): Promise<Trip> {
    const validated = validateTripInput(input);
    return this.toTrip(await this.trips.createTrip(userId, validated, requestId));
  }

  async listTrips(userId: string, input: ListTripsInput): Promise<TripListPage> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50) {
      throw new TripValidationError('分页数量必须是 1–50 的整数');
    }
    const cursor = input.cursor ? decodeCursor(input.cursor, userId, input.section) : undefined;
    const result = await this.trips.listTrips(userId, {
      section: input.section,
      currentDate: localDateInTimeZone(this.now(), this.timeZone),
      cursor,
      limit: input.limit,
    });
    const last = result.records.at(-1);
    return {
      data: result.records.map((trip) => this.toTrip(trip)),
      page: {
        hasMore: result.hasMore,
        nextCursor:
          result.hasMore && last
            ? encodeCursor(userId, input.section, { startDate: last.startDate, id: last.id })
            : null,
      },
    };
  }

  async updateTrip(
    userId: string,
    tripId: string,
    input: UpdateTripInput,
    requestId?: string,
  ): Promise<TripUpdateResult> {
    if (!Number.isInteger(input.version) || input.version < 1) {
      throw new TripValidationError('版本号必须是正整数');
    }
    const current = await this.trips.findTripById(userId, tripId);
    if (!current) {
      throw new TripError('NOT_FOUND', '旅行不存在或不可见', 404);
    }
    const validated = validateTripInput({
      name: input.name ?? current.name,
      destinationName: input.destinationName ?? current.destinationName,
      startDate: input.startDate ?? current.startDate,
      endDate: input.endDate ?? current.endDate,
    });
    const result = await this.trips.updateTrip(
      userId,
      tripId,
      {
        ...validated,
        version: input.version,
      },
      requestId,
    );
    if (result.status === 'not_found') {
      throw new TripError('NOT_FOUND', '旅行不存在或不可见', 404);
    }
    if (result.status === 'conflict') {
      throw new TripError(
        'VERSION_CONFLICT',
        '内容已被他人修改，请查看最新内容',
        409,
        this.toTrip(result.current),
      );
    }
    return {
      ...this.toTrip(result.trip),
      ...(result.outOfRangeDays.length > 0 ? { outOfRangeDays: result.outOfRangeDays } : {}),
    };
  }

  async setArchived(
    userId: string,
    tripId: string,
    archived: boolean,
    version: number,
    requestId?: string,
  ): Promise<Trip> {
    if (!Number.isInteger(version) || version < 1) {
      throw new TripValidationError('版本号必须是正整数');
    }
    const result = await this.trips.setArchived(userId, tripId, archived, version, requestId);
    if (result.status === 'not_found') {
      throw new TripError('NOT_FOUND', '旅行不存在或不可见', 404);
    }
    if (result.status === 'forbidden') {
      throw new TripError('FORBIDDEN', '只有旅行所有者可以修改归档状态', 403);
    }
    if (result.status === 'conflict') {
      throw new TripError(
        'VERSION_CONFLICT',
        '内容已被他人修改，请查看最新内容',
        409,
        this.toTrip(result.current),
      );
    }
    return this.toTrip(result.trip);
  }

  async deleteTrip(
    userId: string,
    tripId: string,
    version: number,
    requestId?: string,
  ): Promise<void> {
    if (!Number.isInteger(version) || version < 1) {
      throw new TripValidationError('版本号必须是正整数');
    }
    const result = await this.trips.deleteTrip(userId, tripId, version, requestId);
    if (result.status === 'not_found') {
      throw new TripError('NOT_FOUND', '旅行不存在或不可见', 404);
    }
    if (result.status === 'forbidden') {
      throw new TripError('FORBIDDEN', '只有旅行所有者可以删除旅行', 403);
    }
    if (result.status === 'conflict') {
      throw new TripError(
        'VERSION_CONFLICT',
        '内容已被他人修改，请查看最新内容',
        409,
        this.toTrip(result.current),
      );
    }
  }

  async restoreTrip(userId: string, tripId: string, requestId?: string): Promise<Trip> {
    const result = await this.trips.restoreTrip(userId, tripId, requestId);
    if (result.status === 'not_found') {
      throw new TripError('NOT_FOUND', '旅行不存在、不可见或已超过恢复期限', 404);
    }
    if (result.status === 'forbidden') {
      throw new TripError('FORBIDDEN', '只有旅行所有者可以恢复旅行', 403);
    }
    return this.toTrip(result.trip);
  }

  async getTrip(userId: string, tripId: string): Promise<Trip> {
    const trip = await this.trips.findTripById(userId, tripId);
    if (!trip) {
      throw new TripError('NOT_FOUND', '旅行不存在或不可见', 404);
    }
    return this.toTrip(trip);
  }

  async getTripDays(userId: string, tripId: string): Promise<TripDay[]> {
    const days = await this.trips.listTripDays(userId, tripId);
    if (!days) {
      throw new TripError('NOT_FOUND', '旅行不存在或不可见', 404);
    }
    return days;
  }
}
