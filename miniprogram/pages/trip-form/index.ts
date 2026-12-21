import {
  ApiError,
  apiClient,
  type Trip,
  type TripInput,
  type TripUpdateResult,
} from '../../services/api';

type ConflictTrip = Pick<
  Trip,
  'id' | 'name' | 'destinationName' | 'startDate' | 'endDate' | 'version'
>;

function localDate(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const date = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${date}`;
}

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : '操作失败，请稍后重试';
}

function conflictTrip(value: unknown): ConflictTrip | null {
  if (!value || typeof value !== 'object') return null;
  const trip = value as Partial<ConflictTrip>;
  if (
    typeof trip.id !== 'string' ||
    typeof trip.name !== 'string' ||
    typeof trip.destinationName !== 'string' ||
    typeof trip.startDate !== 'string' ||
    typeof trip.endDate !== 'string' ||
    !Number.isInteger(trip.version)
  ) {
    return null;
  }
  return trip as ConflictTrip;
}

Page({
  data: {
    tripId: '',
    pageTitle: '创建旅行',
    name: '',
    destination: '',
    startDate: '',
    endDate: '',
    version: 0,
    loaded: true,
    loading: false,
    saving: false,
    errorMessage: '',
    conflictCurrent: null as ConflictTrip | null,
  },

  onLoad(options: Record<string, string | undefined>) {
    const tripId = options.tripId || '';
    const today = localDate();
    this.setData({
      tripId,
      pageTitle: tripId ? '编辑旅行' : '创建旅行',
      startDate: today,
      endDate: today,
      loaded: !tripId,
    });
    wx.setNavigationBarTitle({ title: tripId ? '编辑旅行' : '创建旅行' });
    if (!apiClient.hasSession()) {
      wx.switchTab({ url: '/pages/profile/index' });
      return;
    }
    if (tripId) {
      void this.loadTrip();
    }
  },

  async loadTrip() {
    const tripId = this.data.tripId;
    if (!tripId || this.data.loading) return;
    this.setData({ loading: true, errorMessage: '', conflictCurrent: null });
    try {
      const trip = await apiClient.getTrip(tripId);
      if (tripId !== this.data.tripId) return;
      this.setData({
        name: trip.name,
        destination: trip.destinationName,
        startDate: trip.startDate,
        endDate: trip.endDate,
        version: trip.version,
        loaded: true,
        errorMessage: '',
      });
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

  retryLoad() {
    void this.loadTrip();
  },

  handleInput(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const field = String(event.currentTarget.dataset.field);
    this.setData({ [field]: event.detail.value });
  },

  handleDateChange(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const field = String(event.currentTarget.dataset.field);
    this.setData({ [field]: event.detail.value });
  },

  viewLatestConflict() {
    const current = this.data.conflictCurrent;
    if (!current || current.id !== this.data.tripId) return;
    this.setData({
      name: current.name,
      destination: current.destinationName,
      startDate: current.startDate,
      endDate: current.endDate,
      version: current.version,
      conflictCurrent: null,
      errorMessage: '',
    });
    wx.showToast({ title: '已载入最新版本，请确认后再保存', icon: 'none' });
  },

  async saveTrip() {
    if (this.data.saving || this.data.loading) return;
    const name = this.data.name.trim();
    const destinationName = this.data.destination.trim();
    const { startDate, endDate, tripId, version } = this.data;
    if (!name || !destinationName) {
      wx.showToast({ title: '请填写名称和目的地', icon: 'none' });
      return;
    }
    if (startDate > endDate) {
      wx.showToast({ title: '结束日期不能早于开始日期', icon: 'none' });
      return;
    }
    if (tripId && version < 1) {
      this.setData({ errorMessage: '旅行信息尚未加载完成，请重新加载' });
      return;
    }

    const input: TripInput = { name, destinationName, startDate, endDate };
    this.setData({ saving: true, errorMessage: '', conflictCurrent: null });
    try {
      const result: TripUpdateResult = tripId
        ? await apiClient.updateTrip(tripId, { ...input, version })
        : await apiClient.createTrip(input);
      const savedTripId = tripId || result.id;
      wx.redirectTo({
        url: `/pages/trip-detail/index?tripId=${encodeURIComponent(savedTripId)}`,
      });
      wx.showToast({
        title: result.outOfRangeDays?.length ? '已保存，范围外行程仍保留' : '旅行已保存',
        icon: 'none',
      });
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      const current =
        error instanceof ApiError && error.statusCode === 409 ? conflictTrip(error.current) : null;
      this.setData({
        errorMessage: errorMessage(error),
        conflictCurrent: current,
      });
    } finally {
      this.setData({ saving: false });
    }
  },
});
