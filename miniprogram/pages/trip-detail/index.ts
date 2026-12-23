import { ApiError, apiClient, type Checkin } from '../../services/api';
import { FOOTPRINT_TRIP_STORAGE_KEY } from '../../services/footprint-navigation';
import {
  toTripDayView,
  toTripView,
  type ActivityView,
  type TripDayView,
  type TripView,
} from '../../services/trip-view';

interface CheckinSummary extends Checkin {
  coverUrl: string;
  activityTitle: string;
  photoCount: number;
}

function dayCheckins(checkins: Checkin[], day: TripDayView | undefined): CheckinSummary[] {
  if (!day) return [];
  return checkins
    .filter((checkin) => checkin.occurredOn === day.date)
    .map((checkin) => ({
      ...checkin,
      coverUrl: checkin.photos.find((photo) => photo.status === 'uploaded')?.url || '',
      activityTitle:
        day.activities.find((activity) => activity.id === checkin.activityId)?.title || '',
      photoCount: checkin.photos.filter((photo) => photo.status === 'uploaded').length,
    }));
}

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : '加载失败，请稍后重试';
}

function localDate(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const date = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${date}`;
}

Page({
  data: {
    tripId: '',
    trip: null as TripView | null,
    isOwner: false,
    days: [] as TripDayView[],
    currentDayIndex: -1,
    currentFullDate: '',
    currentActivities: [] as ActivityView[],
    checkins: [] as Checkin[],
    currentCheckins: [] as CheckinSummary[],
    currentOutOfRange: false,
    loading: false,
    archiving: false,
    activityBusy: false,
    errorMessage: '',
    showRetry: false,
  },

  loadGeneration: 0,

  onLoad(options: Record<string, string | undefined>) {
    this.setData({ tripId: options.tripId || '' });
  },

  onShow() {
    if (!this.data.tripId) {
      this.setData({ errorMessage: '缺少旅行标识，请返回列表重新进入', showRetry: false });
      return;
    }
    if (!apiClient.hasSession()) {
      wx.switchTab({ url: '/pages/profile/index' });
      return;
    }
    void this.loadTrip();
  },

  async loadTrip() {
    const tripId = this.data.tripId;
    if (!tripId) return;
    const generation = ++this.loadGeneration;
    this.setData({ loading: true, errorMessage: '', showRetry: false });
    try {
      const [trip, days, user, members, checkinPage] = await Promise.all([
        apiClient.getTrip(tripId),
        apiClient.getTripDays(tripId),
        apiClient.getMe(),
        apiClient.listMembers(tripId),
        apiClient.listCheckins(tripId),
      ]);
      if (generation !== this.loadGeneration) return;
      const currentMembership = members.find((member) => member.userId === user.id);
      const views = days.map(toTripDayView);
      const previousDayId = this.data.days[this.data.currentDayIndex]?.id;
      let selectedIndex = views.findIndex((day) => day.id === previousDayId);
      if (selectedIndex < 0) {
        selectedIndex = views.findIndex((day) => day.date === localDate() && !day.outOfRange);
      }
      if (selectedIndex < 0 && views.length > 0) selectedIndex = 0;
      const selected = views[selectedIndex];
      this.setData({
        trip: toTripView(trip),
        isOwner: currentMembership?.role === 'owner',
        days: views,
        currentDayIndex: selectedIndex,
        currentFullDate: selected?.fullDate || '',
        currentActivities: selected?.activities || [],
        checkins: checkinPage.data,
        currentCheckins: dayCheckins(checkinPage.data, selected),
        currentOutOfRange: selected?.outOfRange || false,
        errorMessage: '',
      });
    } catch (error) {
      if (generation !== this.loadGeneration) return;
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.setData({ errorMessage: errorMessage(error), showRetry: true });
    } finally {
      if (generation === this.loadGeneration) {
        this.setData({ loading: false });
      }
    }
  },

  retry() {
    void this.loadTrip();
  },

  selectDay(event: WechatMiniprogram.TouchEvent) {
    const index = Number(event.currentTarget.dataset.index);
    const day = this.data.days[index];
    if (!day) return;
    this.setData({
      currentDayIndex: index,
      currentFullDate: day.fullDate,
      currentActivities: day.activities,
      currentCheckins: dayCheckins(this.data.checkins, day),
      currentOutOfRange: day.outOfRange,
    });
  },

  openMembers() {
    wx.navigateTo({
      url: `/pages/trip-members/index?tripId=${encodeURIComponent(this.data.tripId)}`,
    });
  },

  addActivity() {
    const day = this.data.days[this.data.currentDayIndex];
    if (!day) return;
    wx.navigateTo({
      url: `/pages/activity-form/index?tripId=${encodeURIComponent(this.data.tripId)}&tripDayId=${encodeURIComponent(day.id)}`,
    });
  },

  editActivity(event: WechatMiniprogram.TouchEvent) {
    const activityId = String(event.currentTarget.dataset.id || '');
    if (!activityId) return;
    wx.navigateTo({
      url: `/pages/activity-form/index?tripId=${encodeURIComponent(this.data.tripId)}&activityId=${encodeURIComponent(activityId)}`,
    });
  },

  deleteActivity(event: WechatMiniprogram.TouchEvent) {
    if (this.data.activityBusy) return;
    const activityId = String(event.currentTarget.dataset.id || '');
    const activity = this.data.currentActivities.find((item) => item.id === activityId);
    if (!activity) return;
    wx.showModal({
      title: '删除活动',
      content: `确定删除“${activity.title}”？删除后将进入回收站。`,
      confirmText: '删除',
      success: (result) => {
        if (result.confirm) void this.confirmDeleteActivity(activity.id, activity.version);
      },
    });
  },

  async confirmDeleteActivity(activityId: string, version: number) {
    this.setData({ activityBusy: true, errorMessage: '', showRetry: false });
    try {
      await apiClient.deleteActivity(activityId, version);
      wx.showToast({ title: '已删除', icon: 'success' });
      await this.loadTrip();
    } catch (error) {
      this.setData({
        errorMessage:
          error instanceof ApiError && error.statusCode === 409
            ? '活动已被他人修改，请刷新确认最新状态后再删除'
            : errorMessage(error),
        showRetry: true,
      });
    } finally {
      this.setData({ activityBusy: false });
    }
  },

  async moveActivity(event: WechatMiniprogram.TouchEvent) {
    if (this.data.activityBusy) return;
    const index = Number(event.currentTarget.dataset.index);
    const direction = Number(event.currentTarget.dataset.direction);
    const day = this.data.days[this.data.currentDayIndex];
    const targetIndex = index + direction;
    if (!day || index < 0 || targetIndex < 0 || targetIndex >= day.activities.length) return;
    const activityIds = day.activities.map((activity) => activity.id);
    [activityIds[index], activityIds[targetIndex]] = [activityIds[targetIndex], activityIds[index]];
    this.setData({ activityBusy: true, errorMessage: '', showRetry: false });
    try {
      const reordered = await apiClient.reorderActivities(this.data.tripId, day.id, activityIds);
      const days = [...this.data.days];
      const updated = toTripDayView({ ...day, activities: reordered });
      days[this.data.currentDayIndex] = updated;
      this.setData({ days, currentActivities: updated.activities });
    } catch (error) {
      this.setData({
        errorMessage: errorMessage(error),
        showRetry: true,
      });
    } finally {
      this.setData({ activityBusy: false });
    }
  },

  openMap() {
    wx.navigateTo({ url: `/pages/map/index?tripId=${encodeURIComponent(this.data.tripId)}` });
  },

  openStats() {
    if (!this.data.tripId) return;
    wx.setStorageSync(FOOTPRINT_TRIP_STORAGE_KEY, this.data.tripId);
    wx.switchTab({ url: '/pages/footprint/index' });
  },

  openHistory() {
    wx.navigateTo({
      url: `/pages/trip-history/index?tripId=${encodeURIComponent(this.data.tripId)}`,
    });
  },

  openTimeline() {
    wx.navigateTo({
      url: `/pages/timeline/index?tripId=${encodeURIComponent(this.data.tripId)}`,
    });
  },

  openTrash() {
    if (!this.data.isOwner) return;
    wx.navigateTo({
      url: `/pages/trash/index?tripId=${encodeURIComponent(this.data.tripId)}`,
    });
  },

  addCheckin() {
    const day = this.data.days[this.data.currentDayIndex];
    wx.navigateTo({
      url: `/pages/checkin-form/index?tripId=${encodeURIComponent(this.data.tripId)}${day ? `&tripDayId=${encodeURIComponent(day.id)}` : ''}`,
    });
  },

  editCheckin(event: WechatMiniprogram.TouchEvent) {
    const checkinId = String(event.currentTarget.dataset.id || '');
    if (!checkinId) return;
    wx.navigateTo({
      url: `/pages/checkin-form/index?tripId=${encodeURIComponent(this.data.tripId)}&checkinId=${encodeURIComponent(checkinId)}`,
    });
  },

  deleteCheckin(event: WechatMiniprogram.TouchEvent) {
    if (this.data.activityBusy) return;
    const checkinId = String(event.currentTarget.dataset.id || '');
    const checkin = this.data.currentCheckins.find((item) => item.id === checkinId);
    if (!checkin) return;
    wx.showModal({
      title: '删除打卡',
      content: `确定删除“${checkin.title}”？删除后将进入回收站。`,
      confirmText: '删除',
      success: (result) => {
        if (result.confirm) void this.confirmDeleteCheckin(checkin.id, checkin.version);
      },
    });
  },

  async confirmDeleteCheckin(checkinId: string, version: number) {
    this.setData({ activityBusy: true, errorMessage: '', showRetry: false });
    try {
      await apiClient.deleteCheckin(checkinId, version);
      wx.showToast({ title: '已删除', icon: 'success' });
      await this.loadTrip();
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 409) {
        const current = error.current as Checkin | undefined;
        this.setData({
          errorMessage: `打卡已被他人修改${current ? `，最新版本为“${current.title}”` : ''}，请刷新后再删除`,
          showRetry: true,
        });
      } else {
        this.setData({ errorMessage: errorMessage(error), showRetry: true });
      }
    } finally {
      this.setData({ activityBusy: false });
    }
  },

  editTrip() {
    wx.navigateTo({ url: `/pages/trip-form/index?tripId=${encodeURIComponent(this.data.tripId)}` });
  },

  toggleArchive() {
    const trip = this.data.trip;
    if (!trip || this.data.archiving) return;
    const archived = !trip.archivedAt;
    wx.showModal({
      title: archived ? '归档旅行' : '取消归档',
      content: archived
        ? '归档不会删除行程，可随时从已归档列表恢复查看。'
        : '取消归档后，旅行将回到对应日期分区。',
      confirmText: archived ? '归档' : '取消归档',
      success: (result) => {
        if (!result.confirm) return;
        void this.archive(archived, trip.version);
      },
    });
  },

  async archive(archived: boolean, version: number) {
    const tripId = this.data.tripId;
    this.setData({ archiving: true, errorMessage: '', showRetry: false });
    try {
      const trip = await apiClient.setArchived(tripId, archived, version);
      if (this.data.trip?.id === tripId && this.data.trip.version === version) {
        this.setData({ trip: toTripView(trip) });
      }
      wx.showToast({ title: archived ? '已归档' : '已取消归档', icon: 'success' });
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.setData({
        errorMessage:
          error instanceof ApiError && error.statusCode === 409
            ? '内容已被他人修改，请重新加载后再操作'
            : errorMessage(error),
        showRetry: true,
      });
    } finally {
      this.setData({ archiving: false });
    }
  },
});
