import { DomainError } from '../errors.js';
import { validateTimelineRange } from '../timeline/timeline-service.js';
import type { StatsDateRange, StatsRepository, TripStats } from './types.js';

export class StatsService {
  constructor(private readonly stats: StatsRepository) {}

  async getTripStats(userId: string, tripId: string, range: StatsDateRange): Promise<TripStats> {
    validateTimelineRange(range);
    const result = await this.stats.getStats(userId, tripId, range);
    if (!result) throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);
    return result;
  }
}
