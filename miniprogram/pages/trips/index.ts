import { ApiError, apiClient, type TripSection } from '../../services/api';
import { toTripView, type TripView } from '../../services/trip-view';

const sections: Array<{ key: TripSection; label: string }> = [
  { key: 'active', label: '当前' },
  { key: 'completed', label: '已结束' },
  { key: 'archived', label: '已归档' },
];
const trashSection = { key: 'trash' as const, label: '回收站' };

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : '加载失败，请稍后重试';
}

Page({
  data: {
    title: '我的旅行',
    sections,
    section: 'active' as TripSection,
    hasDeletedTrips: false,
    trips: [] as TripView[],
    loading: false,
    loadingMore: false,
    hasMore: false,
    nextCursor: null as string | null,
    errorMessage: '',
    emptyText: '还没有当前旅行，从一次新出发开始吧。',
  },

  loadGeneration: 0,

  onShow() {
    void this.loadTrips();
  },

  onReachBottom() {
    void this.loadMore();
  },

  async onPullDownRefresh() {
    try {
      await this.loadTrips();
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  goLogin() {
    wx.switchTab({ url: '/pages/profile/index' });
  },

  async loadTrips() {
    if (!apiClient.hasSession()) {
      this.goLogin();
      return;
    }
    const generation = ++this.loadGeneration;
    const section = this.data.section;
    this.setData({ loading: true, loadingMore: false, errorMessage: '' });
    try {
      const trashPreview =
        section === 'trash'
          ? Promise.resolve(null)
          : apiClient.listTrips('trash', undefined, 1).catch(() => null);
      const [result, trash] = await Promise.all([apiClient.listTrips(section), trashPreview]);
      if (generation !== this.loadGeneration) return;
      const hasDeletedTrips = section === 'trash' || Boolean(trash?.data.length);
      this.setData({
        trips: result.data.map(toTripView),
        hasMore: result.page.hasMore,
        nextCursor: result.page.nextCursor,
        hasDeletedTrips,
        sections: hasDeletedTrips ? [...sections, trashSection] : sections,
        errorMessage: '',
      });
    } catch (error) {
      if (generation !== this.loadGeneration) return;
      if (error instanceof ApiError && error.statusCode === 401) {
        this.goLogin();
        return;
      }
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      if (generation === this.loadGeneration) {
        this.setData({ loading: false });
      }
    }
  },

  async loadMore() {
    const { loading, loadingMore, hasMore, nextCursor, section } = this.data;
    if (loading || loadingMore || !hasMore || !nextCursor) return;
    const generation = this.loadGeneration;
    this.setData({ loadingMore: true, errorMessage: '' });
    try {
      const result = await apiClient.listTrips(section, nextCursor);
      if (generation !== this.loadGeneration || section !== this.data.section) return;
      this.setData({
        trips: [...this.data.trips, ...result.data.map(toTripView)],
        hasMore: result.page.hasMore,
        nextCursor: result.page.nextCursor,
      });
    } catch (error) {
      if (generation !== this.loadGeneration || section !== this.data.section) return;
      if (error instanceof ApiError && error.statusCode === 401) {
        this.goLogin();
        return;
      }
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      if (generation === this.loadGeneration && section === this.data.section) {
        this.setData({ loadingMore: false });
      }
    }
  },

  handleSection(event: WechatMiniprogram.TouchEvent) {
    const section = String(event.currentTarget.dataset.section) as TripSection;
    if (
      ![...sections, trashSection].some((item) => item.key === section) ||
      section === this.data.section
    ) {
      return;
    }
    const emptyTexts: Record<TripSection, string> = {
      active: '还没有当前旅行，从一次新出发开始吧。',
      completed: '还没有已结束的旅行。',
      archived: '归档的旅行会出现在这里。',
      trash: '你删除的整个旅行会在这里保留 30 天。',
    };
    this.setData({
      section,
      trips: [],
      hasMore: false,
      nextCursor: null,
      errorMessage: '',
      emptyText: emptyTexts[section],
    });
    void this.loadTrips();
  },

  retry() {
    void this.loadTrips();
  },

  openTrip(event: WechatMiniprogram.TouchEvent) {
    const tripId = String(event.currentTarget.dataset.tripId || '');
    if (!tripId) return;
    const page = this.data.section === 'trash' ? 'trash' : 'trip-detail';
    wx.navigateTo({ url: `/pages/${page}/index?tripId=${encodeURIComponent(tripId)}` });
  },

  createTrip() {
    wx.navigateTo({ url: '/pages/trip-form/index' });
  },
});
