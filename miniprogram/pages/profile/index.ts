import { ApiError, apiClient, type AuthUser } from '../../services/api';

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : '操作失败，请稍后重试';
}

Page({
  data: {
    loggedIn: false,
    loading: false,
    nickname: '微信旅行者',
    avatarText: '旅',
    errorMessage: '',
    features: [
      { title: '个人资料', description: '昵称与头像由本人维护，登录后自动同步' },
      { title: '参与旅行', description: '旅行列表、每日行程与个人资料由服务端同步' },
      { title: '账号与隐私', description: '会话过期或刷新失败时需要重新登录' },
      { title: '关于 ToTravel', description: '版本 0.1.0 · 登录与会话开发版' },
    ],
  },

  onShow() {
    void this.restoreSession();
  },

  showUser(user: AuthUser) {
    this.setData({
      loggedIn: true,
      loading: false,
      nickname: user.nickname,
      avatarText: user.nickname.trim().charAt(0) || '旅',
      errorMessage: '',
    });
  },

  showLoggedOut(message = '') {
    this.setData({
      loggedIn: false,
      loading: false,
      nickname: '微信旅行者',
      avatarText: '旅',
      errorMessage: message,
    });
  },

  async restoreSession() {
    if (!apiClient.hasSession()) {
      this.showLoggedOut();
      return;
    }
    this.setData({ loading: true, errorMessage: '' });
    try {
      this.showUser(await apiClient.getMe());
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 403) {
        apiClient.clearSession();
      }
      if (!apiClient.hasSession()) {
        this.showLoggedOut(errorMessage(error));
      } else {
        this.setData({ loading: false, loggedIn: true, errorMessage: errorMessage(error) });
      }
    }
  },

  async handleLogin() {
    if (this.data.loading) return;
    this.setData({ loading: true, errorMessage: '' });
    try {
      const result = await apiClient.login();
      this.showUser(result.user);
    } catch (error) {
      this.showLoggedOut(errorMessage(error));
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
});
