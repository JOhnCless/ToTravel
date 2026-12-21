import {
  ApiError,
  apiClient,
  type CreatePlaceInput,
  type Place,
  type PlaceCandidate,
} from '../../services/api';

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : '网络连接失败，请稍后重试';
}

Page({
  data: {
    tripId: '',
    query: '',
    city: '',
    candidates: [] as PlaceCandidate[],
    nextCursor: '',
    searching: false,
    saving: false,
    errorMessage: '',
    showManual: false,
    manualName: '',
    manualAddress: '',
    manualCity: '',
    manualProvince: '',
    manualLatitude: '',
    manualLongitude: '',
    coordinateSystem: 'GCJ-02' as 'GCJ-02' | 'WGS84',
    locationMessage: '',
  },

  onLoad(options: Record<string, string | undefined>) {
    this.setData({ tripId: options.tripId || '' });
    if (!options.tripId) this.setData({ errorMessage: '缺少旅行标识' });
  },

  onSearchInput(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const field = event.currentTarget.dataset.field;
    if (field === 'query') this.setData({ query: event.detail.value });
    if (field === 'city') this.setData({ city: event.detail.value });
  },

  async search() {
    if (this.data.searching || !this.data.query.trim()) {
      if (!this.data.query.trim()) this.setData({ errorMessage: '请输入地点关键词' });
      return;
    }
    this.setData({ searching: true, errorMessage: '', nextCursor: '' });
    try {
      const result = await apiClient.searchPlaces(
        this.data.tripId,
        this.data.query.trim(),
        this.data.city.trim() || undefined,
      );
      this.setData({ candidates: result.data, nextCursor: result.page.nextCursor || '' });
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      this.setData({ searching: false });
    }
  },

  async loadMore() {
    if (this.data.searching || !this.data.nextCursor) return;
    this.setData({ searching: true, errorMessage: '' });
    try {
      const result = await apiClient.searchPlaces(
        this.data.tripId,
        this.data.query.trim(),
        this.data.city.trim() || undefined,
        this.data.nextCursor,
      );
      this.setData({
        candidates: [...this.data.candidates, ...result.data],
        nextCursor: result.page.nextCursor || '',
      });
    } catch (error) {
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      this.setData({ searching: false });
    }
  },

  async selectCandidate(event: WechatMiniprogram.TouchEvent) {
    if (this.data.saving) return;
    const candidate = this.data.candidates[Number(event.currentTarget.dataset.index)];
    if (!candidate) return;
    await this.confirmPlace({
      tripId: this.data.tripId,
      source: 'tencent',
      sourcePlaceId: candidate.sourcePlaceId,
      name: candidate.name,
      address: candidate.address || undefined,
      city: candidate.city || undefined,
      province: candidate.province || undefined,
      coordinateSystem: 'GCJ-02',
      latitude: candidate.latitude,
      longitude: candidate.longitude,
    });
  },

  toggleManual() {
    this.setData({ showManual: !this.data.showManual });
  },

  onManualInput(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const field = event.currentTarget.dataset.field as string;
    const allowed = [
      'manualName',
      'manualAddress',
      'manualCity',
      'manualProvince',
      'manualLatitude',
      'manualLongitude',
    ];
    if (allowed.includes(field)) this.setData({ [field]: event.detail.value });
  },

  setCoordinateSystem(event: WechatMiniprogram.TouchEvent) {
    const value = event.currentTarget.dataset.value;
    if (value === 'GCJ-02' || value === 'WGS84') this.setData({ coordinateSystem: value });
  },

  chooseLocation() {
    wx.chooseLocation({
      success: (result) => {
        this.setData({
          showManual: true,
          manualName: result.name || this.data.manualName,
          manualAddress: result.address || this.data.manualAddress,
          manualLatitude: String(result.latitude),
          manualLongitude: String(result.longitude),
          coordinateSystem: 'GCJ-02',
          locationMessage: '',
          errorMessage: '',
        });
      },
      fail: () => {
        this.setData({
          showManual: true,
          locationMessage: '未获得定位或选点结果，仍可手动输入名称和经纬度完成地点创建。',
        });
      },
    });
  },

  async saveManual() {
    if (this.data.saving) return;
    const latitude = Number(this.data.manualLatitude);
    const longitude = Number(this.data.manualLongitude);
    if (!this.data.manualName.trim()) {
      this.setData({ errorMessage: '请填写地点名称' });
      return;
    }
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      !this.data.manualLatitude.trim() ||
      !this.data.manualLongitude.trim()
    ) {
      this.setData({ errorMessage: '请填写有效经纬度，不需要授予定位权限' });
      return;
    }
    await this.confirmPlace({
      tripId: this.data.tripId,
      source: 'manual',
      name: this.data.manualName.trim(),
      address: this.data.manualAddress.trim() || undefined,
      city: this.data.manualCity.trim() || undefined,
      province: this.data.manualProvince.trim() || undefined,
      coordinateSystem: this.data.coordinateSystem,
      latitude,
      longitude,
    });
  },

  async confirmPlace(input: CreatePlaceInput) {
    this.setData({ saving: true, errorMessage: '' });
    try {
      const place: Place = await apiClient.createPlace(input);
      const channel = this.getOpenerEventChannel();
      channel.emit('placeSelected', place);
      wx.navigateBack();
    } catch (error) {
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      this.setData({ saving: false });
    }
  },
});
