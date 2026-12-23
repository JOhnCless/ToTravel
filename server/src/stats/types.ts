export interface StatsDateRange {
  from?: string;
  to?: string;
}

export interface TripStats {
  days: number;
  cities: number;
  places: number;
  checkins: number;
  photos: number;
  foodCheckins: number;
}

export interface StatsRepository {
  getStats(userId: string, tripId: string, range: StatsDateRange): Promise<TripStats | null>;
}
