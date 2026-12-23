import { ApiError, apiClient, type TripMapMarker } from '../../services/api';
import {
  toMapMarkerViews,
  toMapPathNote,
  toMapPlaceView,
  toMapPolylineViews,
  type MapMarkerView,
  type MapPlaceView,
  type MapPolylineView,
} from '../../services/map-view';

Page({
  data: {
    tripId: '',
    tripName: '旅行地图',
    latitude: null as number | null,
    longitude: null as number | null,
    markers: [] as MapMarkerView[],
    polyline: [] as MapPolylineView[],
    pathNote: '暂无可连接的有坐标打卡点；活动、无坐标和未发布内容不参与连线。',
    markerData: [] as (TripMapMarker & { markerId: number })[],
    places: [] as MapPlaceView[],
    selectedPlace: null as MapPlaceView | null,
    loading: false,
    errorMessage: '',
    showRetry: false,
  },

  loadGeneration: 0,

  onLoad(options: Record<string, string | undefined>) {
    this.setData({ tripId: options.tripId || '' });
    if (!options.tripId) this.setData({ errorMessage: '缺少旅行信息' });
  },

  onShow() {
    if (this.data.tripId) void this.loadMap();
  },

  async loadMap() {
    const tripId = this.data.tripId;
    const generation = ++this.loadGeneration;
    this.setData({ loading: true, errorMessage: '', showRetry: false });
    try {
      const [trip, map] = await Promise.all([
        apiClient.getTrip(tripId),
        apiClient.getTripMap(tripId),
      ]);
      if (generation !== this.loadGeneration) return;
      const markerData = map.data.map((marker, index) => ({ ...marker, markerId: index + 1 }));
      const places = markerData.map(toMapPlaceView);
      this.setData({
        tripName: trip.name,
        markers: toMapMarkerViews(map.data),
        polyline: toMapPolylineViews(map.polyline),
        pathNote: toMapPathNote(map.polyline.points.length),
        markerData,
        places,
        selectedPlace: places[0] || null,
        latitude: map.data[0]?.latitude ?? null,
        longitude: map.data[0]?.longitude ?? null,
        errorMessage: '',
      });
    } catch (error) {
      if (generation !== this.loadGeneration) return;
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.setData({
        errorMessage: error instanceof ApiError ? error.message : '地图加载失败，请稍后重试',
        showRetry: true,
      });
    } finally {
      if (generation === this.loadGeneration) this.setData({ loading: false });
    }
  },

  retry() {
    void this.loadMap();
  },

  openTimeline() {
    if (this.data.tripId) {
      wx.navigateTo({
        url: `/pages/timeline/index?tripId=${encodeURIComponent(this.data.tripId)}`,
      });
    }
  },

  selectMarker(event: WechatMiniprogram.CustomEvent<{ markerId: number }>) {
    const selected = this.data.markerData.find(
      (marker) => marker.markerId === event.detail.markerId,
    );
    if (selected) this.setData({ selectedPlace: toMapPlaceView(selected) });
  },

  selectPlace(event: WechatMiniprogram.TouchEvent) {
    const markerId = Number(event.currentTarget.dataset.markerId);
    const selected = this.data.markerData.find((marker) => marker.markerId === markerId);
    if (selected) this.setData({ selectedPlace: toMapPlaceView(selected) });
  },
});
