import { ApiError, apiClient, type HistoryPage } from '../../services/api';
import { toHistoryEventView, type HistoryEventView } from '../../services/history-view';

type ObjectFilter = '' | 'activity' | 'checkin';

function errorMessage(error: unknown): string {
  return error instanceof ApiError && error.statusCode !== 0
    ? error.message
    : '网络连接失败，请稍后重试';
}

Page({
  data: {
    tripId: '',
    objectType: '' as ObjectFilter,
    objectId: '',
    events: [] as HistoryEventView[],
    nextCursor: null as string | null,
    hasMore: false,
    loading: false,
    loadingMore: false,
    errorMessage: '',
  },

  loadGeneration: 0,

  onLoad(options: Record<string, string | undefined>) {
    const objectType = (options.objectType || '') as ObjectFilter;
    const objectId = options.objectId || '';
    this.setData({ tripId: options.tripId || '', objectType, objectId });
    if (
      !options.tripId ||
      (objectType !== '' && objectType !== 'activity' && objectType !== 'checkin') ||
      Boolean(objectType) !== Boolean(objectId)
    ) {
      this.setData({ errorMessage: '历史筛选参数不完整或不正确' });
      return;
    }
    wx.setNavigationBarTitle({ title: objectType ? '内容历史' : '旅行历史' });
    void this.loadInitial();
  },

  async loadInitial() {
    if (this.data.loading || this.data.loadingMore || !this.data.tripId) return;
    const generation = ++this.loadGeneration;
    this.setData({ loading: true, errorMessage: '' });
    try {
      const result = await this.requestHistory();
      if (generation !== this.loadGeneration) return;
      this.setData({
        events: result.data.map(toHistoryEventView),
        nextCursor: result.page.nextCursor,
        hasMore: result.page.hasMore,
      });
    } catch (error) {
      if (generation !== this.loadGeneration) return;
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      if (generation === this.loadGeneration) this.setData({ loading: false });
    }
  },

  async loadMore() {
    if (this.data.loading || this.data.loadingMore || !this.data.hasMore || !this.data.nextCursor) {
      return;
    }
    const generation = this.loadGeneration;
    this.setData({ loadingMore: true, errorMessage: '' });
    try {
      const result = await this.requestHistory(this.data.nextCursor);
      if (generation !== this.loadGeneration) return;
      const known = new Set(this.data.events.map((event) => event.id));
      const additions: HistoryEventView[] = [];
      for (const event of result.data) {
        if (known.has(event.id)) continue;
        known.add(event.id);
        additions.push(toHistoryEventView(event));
      }
      this.setData({
        events: [...this.data.events, ...additions],
        nextCursor: result.page.nextCursor,
        hasMore: result.page.hasMore,
      });
    } catch (error) {
      if (generation !== this.loadGeneration) return;
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      if (generation === this.loadGeneration) this.setData({ loadingMore: false });
    }
  },

  requestHistory(cursor?: string): Promise<HistoryPage> {
    return apiClient.listTripHistory(this.data.tripId, {
      cursor,
      limit: 20,
      objectType: this.data.objectType || undefined,
      objectId: this.data.objectId || undefined,
    });
  },

  retry() {
    if (this.data.events.length > 0 && this.data.nextCursor) void this.loadMore();
    else void this.loadInitial();
  },

  onReachBottom() {
    void this.loadMore();
  },

  onUnload() {
    this.loadGeneration += 1;
  },
});
