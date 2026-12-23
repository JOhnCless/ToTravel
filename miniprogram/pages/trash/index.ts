import { ApiError, apiClient, type TrashObjectType, type TrashPage } from '../../services/api';
import {
  toTrashItemView,
  toTrashTripView,
  type TrashItemView,
  type TrashTripView,
} from '../../services/trash-view';

type ObjectFilter = '' | TrashObjectType;

const categories: Array<{ key: ObjectFilter; label: string }> = [
  { key: '', label: '全部' },
  { key: 'activity', label: '活动' },
  { key: 'checkin', label: '打卡' },
];

function errorMessage(error: unknown): string {
  if (error instanceof ApiError && error.statusCode === 404) {
    return '内容不存在或已超过 30 天恢复期限';
  }
  return error instanceof ApiError ? error.message : '网络连接失败，请稍后重试';
}

Page({
  data: {
    tripId: '',
    categories,
    objectType: '' as ObjectFilter,
    items: [] as TrashItemView[],
    trip: null as TrashTripView | null,
    nextCursor: null as string | null,
    hasMore: false,
    loading: false,
    loadingMore: false,
    restoringId: '',
    loaded: false,
    errorMessage: '',
  },

  loadGeneration: 0,

  onLoad(options: Record<string, string | undefined>) {
    const tripId = options.tripId || '';
    this.setData({ tripId });
    if (!tripId) {
      this.setData({ errorMessage: '缺少旅行标识，无法打开回收站' });
      return;
    }
    if (!apiClient.hasSession()) {
      wx.switchTab({ url: '/pages/profile/index' });
      return;
    }
    void this.loadInitial();
  },

  requestTrash(cursor?: string): Promise<TrashPage> {
    return apiClient.listTrash(this.data.tripId, {
      objectType: this.data.objectType || undefined,
      cursor,
      limit: 20,
    });
  },

  async loadInitial() {
    if (this.data.loading || this.data.loadingMore || this.data.restoringId || !this.data.tripId) {
      return;
    }
    const generation = ++this.loadGeneration;
    this.setData({ loading: true, errorMessage: '' });
    try {
      const result = await this.requestTrash();
      if (generation !== this.loadGeneration) return;
      this.setData({
        items: result.data.map((item) => toTrashItemView(item)),
        trip: result.trip ? toTrashTripView(result.trip) : null,
        nextCursor: result.page.nextCursor,
        hasMore: result.page.hasMore,
        loaded: true,
      });
    } catch (error) {
      if (generation !== this.loadGeneration) return;
      if (this.handleAuthError(error)) return;
      this.setData({ errorMessage: errorMessage(error), loaded: true });
    } finally {
      if (generation === this.loadGeneration) this.setData({ loading: false });
    }
  },

  async loadMore() {
    if (
      this.data.loading ||
      this.data.loadingMore ||
      this.data.restoringId ||
      !this.data.hasMore ||
      !this.data.nextCursor
    ) {
      return;
    }
    const generation = this.loadGeneration;
    this.setData({ loadingMore: true, errorMessage: '' });
    try {
      const result = await this.requestTrash(this.data.nextCursor);
      if (generation !== this.loadGeneration) return;
      const known = new Set(this.data.items.map((item) => item.objectId));
      const additions = result.data
        .filter((item) => !known.has(item.objectId))
        .map((item) => toTrashItemView(item));
      this.setData({
        items: [...this.data.items, ...additions],
        nextCursor: result.page.nextCursor,
        hasMore: result.page.hasMore,
      });
    } catch (error) {
      if (generation !== this.loadGeneration) return;
      if (this.handleAuthError(error)) return;
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      if (generation === this.loadGeneration) this.setData({ loadingMore: false });
    }
  },

  handleCategory(event: WechatMiniprogram.TouchEvent) {
    const objectType = String(event.currentTarget.dataset.type || '') as ObjectFilter;
    if (!categories.some((category) => category.key === objectType)) return;
    if (objectType === this.data.objectType || this.data.loading || this.data.restoringId) return;
    this.loadGeneration += 1;
    this.setData({
      objectType,
      items: [],
      nextCursor: null,
      hasMore: false,
      loaded: false,
      errorMessage: '',
    });
    void this.loadInitial();
  },

  confirmRestoreItem(event: WechatMiniprogram.TouchEvent) {
    if (this.data.restoringId) return;
    const objectId = String(event.currentTarget.dataset.id || '');
    const item = this.data.items.find((candidate) => candidate.objectId === objectId);
    if (!item) return;
    wx.showModal({
      title: `恢复${item.typeLabel}`,
      content: `确定恢复“${item.title}”？原有地点、行程和关联内容将一并保留。`,
      confirmText: '恢复',
      success: (result) => {
        if (result.confirm) void this.restoreObject(item.objectType, item.objectId);
      },
    });
  },

  confirmRestoreTrip() {
    const trip = this.data.trip;
    if (!trip || this.data.restoringId) return;
    wx.showModal({
      title: '恢复整个旅行',
      content: `确定恢复“${trip.name}”？仅恢复随本次旅行删除的内容，此前独立删除的内容仍留在回收站。`,
      confirmText: '恢复',
      success: (result) => {
        if (result.confirm) void this.restoreObject('trip', trip.objectId);
      },
    });
  },

  async restoreObject(objectType: TrashObjectType | 'trip', objectId: string) {
    if (this.data.restoringId) return;
    this.setData({ restoringId: objectId, errorMessage: '' });
    try {
      if (objectType === 'trip') await apiClient.restoreTrip(objectId);
      else await apiClient.restoreTrashObject(objectType, objectId);
      wx.showToast({ title: '已恢复', icon: 'success' });
      if (objectType === 'trip') {
        wx.redirectTo({
          url: `/pages/trip-detail/index?tripId=${encodeURIComponent(objectId)}`,
        });
        return;
      }
      this.setData({ items: this.data.items.filter((item) => item.objectId !== objectId) });
    } catch (error) {
      if (this.handleAuthError(error)) return;
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      this.setData({ restoringId: '' });
    }
  },

  handleAuthError(error: unknown): boolean {
    if (!(error instanceof ApiError) || error.statusCode !== 401) return false;
    wx.switchTab({ url: '/pages/profile/index' });
    return true;
  },

  retry() {
    if (this.data.items.length > 0 && this.data.nextCursor) void this.loadMore();
    else void this.loadInitial();
  },

  onReachBottom() {
    void this.loadMore();
  },

  onUnload() {
    this.loadGeneration += 1;
  },
});
