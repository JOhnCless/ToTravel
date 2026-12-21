import { ApiError, apiClient } from '../../services/api';

function messageFor(error: unknown): string {
  if (!(error instanceof ApiError)) return '网络连接失败，请稍后重试';
  const messages: Record<string, string> = {
    INVITATION_EXPIRED: '邀请已过期，请联系旅行所有者重新邀请',
    INVITATION_USED: '邀请已使用或已撤销',
    ALREADY_MEMBER: '你已经是该旅行成员',
    NOT_FOUND: '邀请不存在或链接不完整',
  };
  return messages[error.code] || error.message;
}

Page({
  data: {
    token: '',
    loading: false,
    applied: false,
    applicationId: '',
    hasSession: false,
    errorMessage: '',
  },

  onLoad(options: Record<string, string | undefined>) {
    const token = options.token || '';
    this.setData({
      token,
      hasSession: apiClient.hasSession(),
      errorMessage: token ? '' : '邀请链接缺少凭据，请重新打开完整邀请',
    });
  },

  async apply() {
    if (this.data.loading || this.data.applied || !this.data.token) return;
    if (!apiClient.hasSession()) {
      wx.switchTab({ url: '/pages/profile/index' });
      return;
    }
    this.setData({ loading: true, errorMessage: '' });
    try {
      const result = await apiClient.applyInvitation(this.data.token);
      this.setData({ applied: true, applicationId: result.id });
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.setData({ errorMessage: messageFor(error) });
    } finally {
      this.setData({ loading: false });
    }
  },
});
