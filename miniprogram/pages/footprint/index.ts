import {
  ApiError,
  apiClient,
  type Trip,
  type TripSection,
  type TripStats,
} from '../../services/api';
import { FOOTPRINT_TRIP_STORAGE_KEY } from '../../services/footprint-navigation';
const tripSections: TripSection[] = ['active', 'completed', 'archived'];

function errorMessage(error: unknown): string {
  return error instanceof ApiError && error.statusCode !== 0
    ? error.message
    : '网络连接失败，请稍后重试';
}

async function listAllTrips(section: TripSection): Promise<Trip[]> {
  const trips: Trip[] = [];
  let cursor: string | undefined;
  do {
    const result = await apiClient.listTrips(section, cursor, 50);
    trips.push(...result.data);
    cursor = result.page.hasMore && result.page.nextCursor ? result.page.nextCursor : undefined;
  } while (cursor);
  return trips;
}

Page({
  data: {
    tripId: '',
    trips: [] as Trip[],
    tripNames: [] as string[],
    selectedTripIndex: -1,
    from: '',
    to: '',
    stats: null as TripStats | null,
    emptyStats: false,
    loadingTrips: false,
    loadingStats: false,
    errorMessage: '',
  },

  listGeneration: 0,
  statsGeneration: 0,

  onLoad(options: Record<string, string | undefined>) {
    this.setData({
      tripId: options.tripId || '',
      from: options.from || '',
      to: options.to || '',
    });
  },

  onShow() {
    const handedOff = wx.getStorageSync(FOOTPRINT_TRIP_STORAGE_KEY) as unknown;
    if (typeof handedOff === 'string' && handedOff) {
      wx.removeStorageSync(FOOTPRINT_TRIP_STORAGE_KEY);
      this.setData({ tripId: handedOff, stats: null });
    }
    if (!apiClient.hasSession()) {
      wx.switchTab({ url: '/pages/profile/index' });
      return;
    }
    void this.refresh();
  },

  onUnload() {
    this.listGeneration += 1;
    this.statsGeneration += 1;
  },

  async refresh() {
    const generation = ++this.listGeneration;
    this.statsGeneration += 1;
    const previousTripId = this.data.tripId;
    this.setData({ loadingTrips: true, errorMessage: '', stats: null, emptyStats: false });
    let selectedTripId = '';
    try {
      const groups = await Promise.all(tripSections.map((section) => listAllTrips(section)));
      if (generation !== this.listGeneration) return;
      const trips = groups.flat();
      const selectedIndex = Math.max(
        0,
        trips.findIndex((trip) => trip.id === previousTripId),
      );
      const selected = trips[selectedIndex];
      selectedTripId = selected?.id || '';
      this.setData({
        trips,
        tripNames: trips.map(
          (trip) => `${trip.archivedAt ? '已归档 · ' : ''}${trip.name}（${trip.startDate}）`,
        ),
        selectedTripIndex: selected ? selectedIndex : -1,
        tripId: selectedTripId,
        errorMessage: '',
      });
    } catch (error) {
      if (generation !== this.listGeneration) return;
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.setData({
        trips: [],
        tripNames: [],
        selectedTripIndex: -1,
        tripId: '',
        stats: null,
        errorMessage: errorMessage(error),
      });
    } finally {
      if (generation === this.listGeneration) this.setData({ loadingTrips: false });
    }
    if (selectedTripId && generation === this.listGeneration) await this.loadStats();
  },

  async loadStats() {
    const { tripId, from, to } = this.data;
    if (!tripId) return;
    const generation = ++this.statsGeneration;
    if (from && to && from > to) {
      this.setData({
        stats: null,
        emptyStats: false,
        loadingStats: false,
        errorMessage: '开始日期不能晚于结束日期',
      });
      return;
    }
    this.setData({ loadingStats: true, errorMessage: '', stats: null, emptyStats: false });
    try {
      const stats = await apiClient.getTripStats(tripId, {
        from: from || undefined,
        to: to || undefined,
      });
      if (
        generation !== this.statsGeneration ||
        tripId !== this.data.tripId ||
        from !== this.data.from ||
        to !== this.data.to
      ) {
        return;
      }
      this.setData({
        stats,
        emptyStats: stats.checkins === 0 && stats.places === 0,
        errorMessage: '',
      });
    } catch (error) {
      if (generation !== this.statsGeneration || tripId !== this.data.tripId) return;
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.setData({ stats: null, emptyStats: false, errorMessage: errorMessage(error) });
    } finally {
      if (generation === this.statsGeneration) this.setData({ loadingStats: false });
    }
  },

  selectTrip(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const selectedTripIndex = Number(event.detail.value);
    const trip = this.data.trips[selectedTripIndex];
    if (!trip || trip.id === this.data.tripId) return;
    this.setData({ selectedTripIndex, tripId: trip.id, stats: null, emptyStats: false });
    void this.loadStats();
  },

  changeFrom(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ from: event.detail.value });
    void this.loadStats();
  },

  changeTo(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ to: event.detail.value });
    void this.loadStats();
  },

  clearRange() {
    if (!this.data.from && !this.data.to) return;
    this.setData({ from: '', to: '' });
    void this.loadStats();
  },

  retry() {
    if (this.data.trips.length === 0) void this.refresh();
    else void this.loadStats();
  },

  openTimeline() {
    if (!this.data.tripId) return;
    const query = [`tripId=${encodeURIComponent(this.data.tripId)}`];
    if (this.data.from) query.push(`from=${encodeURIComponent(this.data.from)}`);
    if (this.data.to) query.push(`to=${encodeURIComponent(this.data.to)}`);
    wx.navigateTo({ url: `/pages/timeline/index?${query.join('&')}` });
  },

  openMap() {
    if (!this.data.tripId) return;
    wx.navigateTo({ url: `/pages/map/index?tripId=${encodeURIComponent(this.data.tripId)}` });
  },
});
