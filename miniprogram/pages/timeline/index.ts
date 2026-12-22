import { ApiError, apiClient, type TimelinePage } from '../../services/api';
import {
  appendTimelineEntries,
  markTimelineCoverFailed,
  type TimelineGroup,
} from '../../services/timeline-view';

function errorMessage(error: unknown): string {
  return error instanceof ApiError && error.statusCode !== 0
    ? error.message
    : '网络连接失败，请稍后重试';
}

Page({
  data: {
    tripId: '',
    from: '',
    to: '',
    groups: [] as TimelineGroup[],
    nextCursor: null as string | null,
    hasMore: false,
    loading: false,
    loadingMore: false,
    errorMessage: '',
  },

  loadGeneration: 0,

  onLoad(options: Record<string, string | undefined>) {
    this.setData({
      tripId: options.tripId || '',
      from: options.from || '',
      to: options.to || '',
    });
    if (!options.tripId) {
      this.setData({ errorMessage: '缺少旅行标识' });
      return;
    }
    void this.loadInitial();
  },

  async loadInitial() {
    if (this.data.loading || this.data.loadingMore || !this.data.tripId) return;
    const generation = ++this.loadGeneration;
    this.setData({ loading: true, errorMessage: '' });
    try {
      const result = await this.requestTimeline();
      if (generation !== this.loadGeneration) return;
      this.setData({
        groups: appendTimelineEntries([], result.data),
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
      const result = await this.requestTimeline(this.data.nextCursor);
      if (generation !== this.loadGeneration) return;
      this.setData({
        groups: appendTimelineEntries(this.data.groups, result.data),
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

  requestTimeline(cursor?: string): Promise<TimelinePage> {
    return apiClient.getTimeline(this.data.tripId, {
      from: this.data.from || undefined,
      to: this.data.to || undefined,
      cursor,
      limit: 20,
    });
  },

  retry() {
    if (this.data.groups.length > 0 && this.data.nextCursor) void this.loadMore();
    else void this.loadInitial();
  },

  onReachBottom() {
    void this.loadMore();
  },

  onCoverError(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id || '');
    if (id) this.setData({ groups: markTimelineCoverFailed(this.data.groups, id) });
  },

  openEntry(event: WechatMiniprogram.TouchEvent) {
    const source = String(event.currentTarget.dataset.source || '');
    const objectId = String(event.currentTarget.dataset.objectId || '');
    if (!objectId || (source !== 'activity' && source !== 'checkin')) return;
    const parameter = source === 'activity' ? 'activityId' : 'checkinId';
    wx.navigateTo({
      url: `/pages/${source === 'activity' ? 'activity-form' : 'checkin-form'}/index?tripId=${encodeURIComponent(this.data.tripId)}&${parameter}=${encodeURIComponent(objectId)}`,
    });
  },

  onUnload() {
    this.loadGeneration += 1;
  },
});
