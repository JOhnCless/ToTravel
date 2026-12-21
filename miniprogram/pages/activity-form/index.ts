import { ApiError, apiClient, type Activity, type Place } from '../../services/api';

function errorMessage(error: unknown): string {
  if (error instanceof ApiError && error.statusCode !== 0) return error.message;
  return '网络连接失败，输入已保留，请稍后重试';
}

Page({
  data: {
    tripId: '',
    tripDayId: '',
    activityId: '',
    title: '',
    note: '',
    startTime: '',
    endTime: '',
    placeId: '',
    placeName: '',
    version: 0,
    loading: false,
    saving: false,
    errorMessage: '',
    showConflict: false,
  },

  onLoad(options: Record<string, string | undefined>) {
    this.setData({
      tripId: options.tripId || '',
      tripDayId: options.tripDayId || '',
      activityId: options.activityId || '',
    });
    if (!options.tripId || (!options.tripDayId && !options.activityId)) {
      this.setData({ errorMessage: '缺少旅行或行程日信息' });
      return;
    }
    if (options.activityId) void this.loadActivity();
  },

  async loadActivity() {
    this.setData({ loading: true, errorMessage: '', showConflict: false });
    try {
      const days = await apiClient.getTripDays(this.data.tripId);
      const activity = days
        .flatMap((day) => day.activities)
        .find((item) => item.id === this.data.activityId);
      if (!activity) throw new ApiError('NOT_FOUND', '活动不存在或已删除', 404);
      this.fillActivity(activity);
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      this.setData({ loading: false });
    }
  },

  fillActivity(activity: Activity) {
    this.setData({
      tripDayId: activity.tripDayId,
      title: activity.title,
      note: activity.note || '',
      startTime: activity.startTime?.slice(0, 5) || '',
      endTime: activity.endTime?.slice(0, 5) || '',
      placeId: activity.placeId || '',
      placeName: activity.placeId ? '已关联地点' : '',
      version: activity.version,
    });
  },

  onInput(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const field = event.currentTarget.dataset.field as 'title' | 'note';
    if (field !== 'title' && field !== 'note') return;
    this.setData({ [field]: event.detail.value });
  },

  onTimeChange(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const field = event.currentTarget.dataset.field as 'startTime' | 'endTime';
    if (field !== 'startTime' && field !== 'endTime') return;
    this.setData({ [field]: event.detail.value });
  },

  choosePlace() {
    if (!this.data.tripId) return;
    wx.navigateTo({
      url: `/pages/place-picker/index?tripId=${encodeURIComponent(this.data.tripId)}`,
      events: {
        placeSelected: (place: Place) => {
          this.setData({ placeId: place.id, placeName: place.name });
        },
      },
    });
  },

  clearPlace() {
    this.setData({ placeId: '', placeName: '' });
  },

  async save() {
    if (this.data.saving || this.data.loading) return;
    const title = this.data.title.trim();
    if (!title) {
      this.setData({ errorMessage: '请填写活动名称' });
      return;
    }
    if (this.data.startTime && this.data.endTime && this.data.endTime < this.data.startTime) {
      this.setData({ errorMessage: '结束时间不能早于开始时间' });
      return;
    }
    this.setData({ saving: true, errorMessage: '', showConflict: false });
    const input = {
      title,
      note: this.data.note.trim() || null,
      placeId: this.data.placeId || null,
      startTime: this.data.startTime || null,
      endTime: this.data.endTime || null,
    };
    try {
      if (this.data.activityId) {
        await apiClient.updateActivity(this.data.activityId, {
          ...input,
          version: this.data.version,
        });
      } else {
        await apiClient.createActivity(this.data.tripId, {
          ...input,
          tripDayId: this.data.tripDayId,
        });
      }
      wx.showToast({ title: '已保存', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 250);
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.setData({
        errorMessage:
          error instanceof ApiError && error.statusCode === 409
            ? '活动已被他人修改。你的输入仍保留，请主动查看最新内容后再决定如何修改。'
            : errorMessage(error),
        showConflict: error instanceof ApiError && error.statusCode === 409,
      });
    } finally {
      this.setData({ saving: false });
    }
  },

  viewLatest() {
    void this.loadActivity();
  },

  keepEditing() {
    this.setData({ showConflict: false });
  },
});
