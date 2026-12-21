import { ApiError, apiClient, type PendingInvitation, type TripMember } from '../../services/api';

type MemberView = TripMember & { initial: string; roleLabel: string };

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.statusCode === 409) return '状态已变化，请刷新后重试';
    return error.message;
  }
  return '网络连接失败，请检查网络后重试';
}

Page({
  data: {
    tripId: '',
    tripName: '',
    isOwner: false,
    members: [] as MemberView[],
    pending: [] as PendingInvitation[],
    shareToken: '',
    shareExpiresAt: '',
    loading: false,
    busy: false,
    errorMessage: '',
  },
  generation: 0,

  onLoad(options: Record<string, string | undefined>) {
    this.setData({ tripId: options.tripId || '' });
  },

  onShow() {
    if (!this.data.tripId) {
      this.setData({ errorMessage: '缺少旅行标识' });
      return;
    }
    if (!apiClient.hasSession()) {
      wx.switchTab({ url: '/pages/profile/index' });
      return;
    }
    void this.load();
  },

  async load() {
    const generation = ++this.generation;
    this.setData({ loading: true, errorMessage: '' });
    try {
      const [trip, user, members] = await Promise.all([
        apiClient.getTrip(this.data.tripId),
        apiClient.getMe(),
        apiClient.listMembers(this.data.tripId),
      ]);
      const isOwner = trip.createdBy === user.id;
      const pending = isOwner ? await apiClient.listPendingInvitations(this.data.tripId) : [];
      if (generation !== this.generation) return;
      const memberViews = members.map((member) => ({
        ...member,
        initial: member.nickname.trim().charAt(0) || '友',
        roleLabel: member.role === 'owner' ? '所有者' : '成员',
      }));
      this.setData({ tripName: trip.name, isOwner, members: memberViews, pending });
    } catch (error) {
      if (generation !== this.generation) return;
      if (error instanceof ApiError && error.statusCode === 401) {
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      if (generation === this.generation) this.setData({ loading: false });
    }
  },

  retry() {
    void this.load();
  },

  async createInvitation() {
    if (!this.data.isOwner || this.data.busy) return;
    this.setData({ busy: true, errorMessage: '' });
    try {
      const invitation = await apiClient.createInvitation(this.data.tripId);
      this.setData({ shareToken: invitation.token, shareExpiresAt: invitation.expiresAt });
      wx.showToast({ title: '邀请已生成', icon: 'success' });
    } catch (error) {
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      this.setData({ busy: false });
    }
  },

  onShareAppMessage() {
    return {
      title: '邀请你申请加入 ToTravel 旅行',
      path: `/pages/invitation/index?token=${encodeURIComponent(this.data.shareToken)}`,
    };
  },

  async respond(event: WechatMiniprogram.TouchEvent) {
    if (this.data.busy) return;
    const invitationId = String(event.currentTarget.dataset.id || '');
    const decision = event.currentTarget.dataset.decision === 'approved' ? 'approved' : 'rejected';
    this.setData({ busy: true, errorMessage: '' });
    try {
      await apiClient.respondInvitation(invitationId, decision);
      wx.showToast({ title: decision === 'approved' ? '已批准' : '已拒绝', icon: 'success' });
      await this.load();
    } catch (error) {
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      this.setData({ busy: false });
    }
  },

  async revoke(event: WechatMiniprogram.TouchEvent) {
    if (this.data.busy) return;
    const invitationId = String(event.currentTarget.dataset.id || '');
    this.setData({ busy: true, errorMessage: '' });
    try {
      await apiClient.revokeInvitation(invitationId);
      await this.load();
    } catch (error) {
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      this.setData({ busy: false });
    }
  },

  remove(event: WechatMiniprogram.TouchEvent) {
    if (this.data.busy) return;
    const membershipId = String(event.currentTarget.dataset.id || '');
    const nickname = String(event.currentTarget.dataset.nickname || '该成员');
    wx.showModal({
      title: '移除成员',
      content: `确定移除 ${nickname}？其历史行程内容会保留，但访问权限立即失效。`,
      confirmText: '移除',
      success: (result) => {
        if (!result.confirm) return;
        void this.confirmRemove(membershipId);
      },
    });
  },

  async confirmRemove(membershipId: string) {
    this.setData({ busy: true, errorMessage: '' });
    try {
      await apiClient.removeMember(this.data.tripId, membershipId);
      await this.load();
    } catch (error) {
      this.setData({ errorMessage: errorMessage(error) });
    } finally {
      this.setData({ busy: false });
    }
  },
});
