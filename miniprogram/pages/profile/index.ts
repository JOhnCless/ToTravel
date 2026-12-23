import {
  ApiError,
  apiClient,
  type AuthUser,
  type CancellationPreflight,
  type Trip,
  type TripSection,
} from '../../services/api';

const tripSections: TripSection[] = ['active', 'completed', 'archived'];

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : '操作失败，请稍后重试';
}

function isCancelled(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'ACCOUNT_CANCELLED';
}

Page({
  tripCursors: new Map<TripSection, string | null>(),

  data: {
    loggedIn: false,
    loading: false,
    saving: false,
    tripsLoading: false,
    loadingMore: false,
    hasMoreTrips: false,
    nickname: '微信旅行者',
    avatarUrl: '',
    avatarText: '旅',
    trips: [] as Trip[],
    errorMessage: '',
    successMessage: '',
    cancelVisible: false,
    cancelLoading: false,
    cancelling: false,
    cancelPreflight: null as CancellationPreflight | null,
    confirmation: '',
  },

  onShow() {
    void this.restoreSession();
  },

  showUser(user: AuthUser) {
    this.setData({
      loggedIn: true,
      loading: false,
      nickname: user.nickname,
      avatarUrl: user.avatarUrl ?? '',
      avatarText: user.nickname.trim().charAt(0) || '旅',
      errorMessage: '',
    });
  },

  showLoggedOut(message = '') {
    this.setData({
      loggedIn: false,
      loading: false,
      saving: false,
      tripsLoading: false,
      cancelling: false,
      nickname: '微信旅行者',
      avatarUrl: '',
      avatarText: '旅',
      trips: [],
      cancelVisible: false,
      cancelPreflight: null,
      confirmation: '',
      errorMessage: message,
      successMessage: '',
    });
  },

  handlePageError(error: unknown) {
    if (isCancelled(error) && apiClient.hasSession()) {
      apiClient.clearSession();
    }
    if (!apiClient.hasSession()) {
      this.showLoggedOut(errorMessage(error));
      return;
    }
    this.setData({
      loading: false,
      saving: false,
      tripsLoading: false,
      loadingMore: false,
      cancelLoading: false,
      cancelling: false,
      errorMessage: errorMessage(error),
    });
  },

  async restoreSession() {
    if (!apiClient.hasSession()) {
      this.showLoggedOut();
      return;
    }
    this.setData({ loading: true, errorMessage: '', successMessage: '' });
    try {
      const user = await apiClient.getMe();
      this.showUser(user);
      await this.loadTrips();
    } catch (error) {
      this.handlePageError(error);
    }
  },

  async handleLogin() {
    if (this.data.loading) return;
    this.setData({ loading: true, errorMessage: '' });
    try {
      const result = await apiClient.login();
      this.showUser(result.user);
      await this.loadTrips();
    } catch (error) {
      if (!apiClient.hasSession()) this.showLoggedOut(errorMessage(error));
      else this.handlePageError(error);
    }
  },

  async handleLogout() {
    if (this.data.loading) return;
    this.setData({ loading: true, errorMessage: '' });
    let message = '';
    try {
      await apiClient.logout();
    } catch (error) {
      message = `${errorMessage(error)}；本机登录已退出`;
    } finally {
      this.showLoggedOut(message);
    }
  },

  handleNicknameInput(event: WechatMiniprogram.Input) {
    this.setData({ nickname: event.detail.value, successMessage: '' });
  },

  handleAvatarInput(event: WechatMiniprogram.Input) {
    this.setData({ avatarUrl: event.detail.value, successMessage: '' });
  },

  async saveProfile() {
    if (this.data.saving || !this.data.loggedIn) return;
    this.setData({ saving: true, errorMessage: '', successMessage: '' });
    try {
      const user = await apiClient.updateMe({
        nickname: this.data.nickname,
        ...(this.data.avatarUrl.trim() ? { avatarUrl: this.data.avatarUrl.trim() } : {}),
      });
      this.showUser(user);
      this.setData({ saving: false, successMessage: '资料已保存，历史快照保持不变' });
    } catch (error) {
      this.handlePageError(error);
    }
  },

  async loadTrips() {
    if (this.data.tripsLoading) return;
    this.setData({ tripsLoading: true });
    try {
      const pages = await Promise.all(tripSections.map((section) => apiClient.listTrips(section)));
      const cursors = new Map<TripSection, string | null>();
      const trips = new Map<string, Trip>();
      pages.forEach((page, index) => {
        cursors.set(tripSections[index], page.page.nextCursor);
        page.data.forEach((trip) => trips.set(trip.id, trip));
      });
      this.tripCursors = cursors;
      this.setData({
        trips: [...trips.values()],
        hasMoreTrips: pages.some((page) => page.page.hasMore),
        tripsLoading: false,
      });
    } catch (error) {
      this.handlePageError(error);
    }
  },

  async loadMoreTrips() {
    if (this.data.loadingMore || this.data.tripsLoading || !this.data.hasMoreTrips) return;
    this.setData({ loadingMore: true, errorMessage: '' });
    try {
      const trips = new Map(this.data.trips.map((trip: Trip) => [trip.id, trip]));
      let hasMore = false;
      for (const section of tripSections) {
        const cursor = this.tripCursors?.get(section);
        if (!cursor) continue;
        const page = await apiClient.listTrips(section, cursor);
        this.tripCursors?.set(section, page.page.nextCursor);
        page.data.forEach((trip) => trips.set(trip.id, trip));
        hasMore ||= page.page.hasMore;
      }
      this.setData({ trips: [...trips.values()], hasMoreTrips: hasMore, loadingMore: false });
    } catch (error) {
      this.handlePageError(error);
    }
  },

  openTrip(event: WechatMiniprogram.TouchEvent) {
    const tripId = event.currentTarget.dataset.id as string;
    wx.navigateTo({ url: `/pages/trip-detail/index?tripId=${encodeURIComponent(tripId)}` });
  },

  async prepareCancellation() {
    if (this.data.cancelLoading || !this.data.loggedIn) return;
    this.setData({ cancelLoading: true, errorMessage: '', successMessage: '' });
    try {
      const preflight = await apiClient.getCancellationPreflight();
      this.setData({
        cancelPreflight: preflight,
        cancelVisible: true,
        cancelLoading: false,
        confirmation: '',
      });
    } catch (error) {
      this.handlePageError(error);
    }
  },

  closeCancellation() {
    if (this.data.cancelling) return;
    this.setData({ cancelVisible: false, cancelPreflight: null, confirmation: '' });
  },

  handleConfirmationInput(event: WechatMiniprogram.Input) {
    this.setData({ confirmation: event.detail.value });
  },

  async confirmCancellation() {
    if (
      this.data.cancelling ||
      !this.data.cancelPreflight?.canCancel ||
      this.data.confirmation !== '注销账号'
    ) {
      return;
    }
    this.setData({ cancelling: true, errorMessage: '' });
    try {
      await apiClient.cancelAccount();
      this.showLoggedOut('账号已注销，本机会话已清除');
    } catch (error) {
      this.handlePageError(error);
      if (
        apiClient.hasSession() &&
        error instanceof ApiError &&
        error.code === 'OWNER_TRANSFER_REQUIRED'
      ) {
        this.setData({ cancelVisible: false, cancelPreflight: null, confirmation: '' });
      }
    }
  },
});
