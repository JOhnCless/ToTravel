import {
  ApiError,
  apiClient,
  type Checkin,
  type CheckinInput,
  type Place,
  type TripDay,
  type TripMember,
} from '../../services/api';
import {
  CheckinDraftStore,
  createCheckinRequestKey,
  defaultPhotoSubmissionDependencies,
  retryTransient,
  submitCheckinPhotos,
  type CheckinPhotoItem,
} from '../../services/checkin-submit';
import {
  compressPhoto,
  MAX_PHOTOS,
  wxPhotoCompressionDependencies,
} from '../../services/photo-pipeline';

const drafts = new CheckinDraftStore({
  get: (key) => wx.getStorageSync(key),
  set: (key, value) => wx.setStorageSync(key, value),
  remove: (key) => wx.removeStorageSync(key),
});

function localDate(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function timeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
}

function errorMessage(error: unknown): string {
  return error instanceof ApiError && error.statusCode !== 0
    ? error.message
    : '网络连接失败，文字、图片和草稿已保留，请重试';
}

Page({
  data: {
    tripId: '',
    tripDayId: '',
    activityId: '',
    checkinId: '',
    checkinType: 'food' as 'food' | 'attraction',
    status: 'draft' as 'draft' | 'published',
    title: '',
    note: '',
    rating: 0,
    placeId: '',
    placeName: '',
    occurredOn: localDate(),
    occurredTime: `${String(new Date().getHours()).padStart(2, '0')}:${String(new Date().getMinutes()).padStart(2, '0')}`,
    occurredTimezone: timeZone(),
    photos: [] as CheckinPhotoItem[],
    days: [] as TripDay[],
    dayOptions: [] as string[],
    dayIndex: 0,
    activityOptions: [] as { id: string; title: string; tripDayId: string }[],
    activityIndex: 0,
    members: [] as TripMember[],
    companionMembershipIds: [] as string[],
    version: 0,
    loading: false,
    saving: false,
    errorMessage: '',
    showConflict: false,
  },

  restoredDraft: false,

  onLoad(options: Record<string, string | undefined>) {
    const tripId = options.tripId || '';
    const checkinId = options.checkinId || '';
    this.setData({
      tripId,
      tripDayId: options.tripDayId || '',
      activityId: options.activityId || '',
      checkinId,
    });
    if (!tripId) {
      this.setData({ errorMessage: '缺少旅行信息' });
      return;
    }
    const stored = drafts.load(tripId, checkinId);
    if (stored) {
      this.restoredDraft = true;
      const input = stored.input as Partial<CheckinInput>;
      this.setData({
        checkinId: stored.checkinId,
        version: stored.version,
        title: String(input.title || ''),
        note: String(input.note || ''),
        rating: Number(input.rating || 0),
        checkinType: input.type || 'food',
        tripDayId: input.tripDayId || '',
        activityId: input.activityId || '',
        placeId: input.placeId || '',
        occurredOn: input.occurredOn || localDate(),
        occurredTime: input.occurredTimeLocal || this.data.occurredTime,
        occurredTimezone: input.occurredTimezone || timeZone(),
        companionMembershipIds: input.companionMembershipIds || [],
        photos: stored.photos.map((photo) =>
          photo.status === 'uploaded'
            ? photo
            : { ...photo, status: 'failed', errorMessage: '可从此处继续上传或重新选择' },
        ),
      });
    }
    void this.loadReferences();
  },

  async loadReferences() {
    this.setData({ loading: true, errorMessage: '' });
    try {
      const [days, members, checkin] = await Promise.all([
        apiClient.getTripDays(this.data.tripId),
        apiClient.listMembers(this.data.tripId),
        this.data.checkinId ? apiClient.getCheckin(this.data.checkinId) : Promise.resolve(null),
      ]);
      if (checkin && !this.restoredDraft) this.fillCheckin(checkin);
      const activityOptions = [
        { id: '', title: '不关联活动', tripDayId: '' },
        ...days.flatMap((day) =>
          day.activities.map((activity) => ({
            id: activity.id,
            title: `${day.date} · ${activity.title}`,
            tripDayId: day.id,
          })),
        ),
      ];
      let dayIndex = days.findIndex((day) => day.id === this.data.tripDayId);
      if (dayIndex < 0) dayIndex = days.findIndex((day) => day.date === this.data.occurredOn);
      if (dayIndex < 0) dayIndex = 0;
      const activityIndex = Math.max(
        0,
        activityOptions.findIndex((item) => item.id === this.data.activityId),
      );
      this.setData({
        days,
        dayOptions: days.map((day) => day.date),
        dayIndex,
        tripDayId: days[dayIndex]?.id || '',
        occurredOn: this.data.occurredOn || days[dayIndex]?.date || localDate(),
        members,
        activityOptions,
        activityIndex,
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

  fillCheckin(checkin: Checkin) {
    this.setData({
      checkinId: checkin.id,
      status: checkin.status,
      version: checkin.version,
      checkinType: checkin.type,
      title: checkin.title,
      note: checkin.note || '',
      rating: checkin.rating || 0,
      placeId: checkin.placeId,
      placeName: '已关联地点（可更换）',
      tripDayId: checkin.tripDayId || '',
      activityId: checkin.activityId || '',
      occurredOn: checkin.occurredOn,
      occurredTime: checkin.occurredTimeLocal,
      occurredTimezone: checkin.occurredTimezone,
      companionMembershipIds: checkin.companions.map((item) => item.membershipId),
      photos: checkin.photos.map((photo) => ({
        localId: photo.id,
        path: photo.url || '',
        fileName: `${photo.id}.jpg`,
        mimeType: photo.mimeType as CheckinPhotoItem['mimeType'],
        sizeBytes: photo.sizeBytes,
        width: photo.width || undefined,
        height: photo.height || undefined,
        status: photo.status === 'uploaded' ? ('uploaded' as const) : ('failed' as const),
        errorMessage:
          photo.status === 'uploaded' ? undefined : '原临时文件已失效，请删除后重新选择',
        target: { photoId: photo.id, objectKey: '', uploadUrl: '', expiresAt: '' },
      })),
    });
  },

  selectType(event: WechatMiniprogram.TouchEvent) {
    const type = String(event.currentTarget.dataset.type);
    if (type === 'food' || type === 'attraction') this.setData({ checkinType: type });
  },

  handleInput(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ [String(event.currentTarget.dataset.field)]: event.detail.value });
  },

  handleDateChange(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ occurredOn: event.detail.value });
  },

  handleTimeChange(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ occurredTime: event.detail.value });
  },

  selectRating(event: WechatMiniprogram.TouchEvent) {
    const rating = Number(event.currentTarget.dataset.rating);
    this.setData({ rating: this.data.rating === rating ? 0 : rating });
  },

  selectDay(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const dayIndex = Number(event.detail.value);
    const day = this.data.days[dayIndex];
    if (!day) return;
    this.setData({
      dayIndex,
      tripDayId: day.id,
      occurredOn: day.date,
      activityId: '',
      activityIndex: 0,
    });
  },

  selectActivity(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const activityIndex = Number(event.detail.value);
    const activity = this.data.activityOptions[activityIndex];
    if (!activity) return;
    const dayIndex = this.data.days.findIndex((day) => day.id === activity.tripDayId);
    this.setData({
      activityIndex,
      activityId: activity.id,
      ...(activity.id
        ? {
            tripDayId: activity.tripDayId,
            dayIndex,
            occurredOn: this.data.days[dayIndex]?.date || this.data.occurredOn,
          }
        : {}),
    });
  },

  toggleCompanion(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id);
    const selected = this.data.companionMembershipIds.includes(id);
    this.setData({
      companionMembershipIds: selected
        ? this.data.companionMembershipIds.filter((item) => item !== id)
        : [...this.data.companionMembershipIds, id],
    });
  },

  choosePlace() {
    wx.navigateTo({
      url: `/pages/place-picker/index?tripId=${encodeURIComponent(this.data.tripId)}`,
      events: {
        placeSelected: (place: Place) => this.setData({ placeId: place.id, placeName: place.name }),
      },
    });
  },

  async chooseImages() {
    const remaining = MAX_PHOTOS - this.data.photos.length;
    if (remaining <= 0) {
      wx.showToast({ title: '最多选择 9 张图片', icon: 'none' });
      return;
    }
    wx.chooseMedia({
      count: remaining,
      mediaType: ['image'],
      sourceType: ['camera', 'album'],
      sizeType: ['original'],
      success: (result) =>
        void this.processSelectedImages(result.tempFiles.map((file) => file.tempFilePath)),
    });
  },

  async processSelectedImages(paths: string[]) {
    const compression = wxPhotoCompressionDependencies();
    for (const path of paths) {
      if (this.data.photos.length >= MAX_PHOTOS) break;
      if (this.data.photos.some((photo) => photo.path === path)) continue;
      const localId = createCheckinRequestKey('image');
      const pending: CheckinPhotoItem = {
        localId,
        path,
        fileName: `${localId}.jpg`,
        mimeType: 'image/jpeg',
        sizeBytes: 1,
        status: 'compressing',
      };
      this.setData({ photos: [...this.data.photos, pending] });
      try {
        const compressed = await compressPhoto(path, compression);
        this.setData({
          photos: this.data.photos.map((photo) =>
            photo.localId === localId
              ? {
                  ...photo,
                  ...compressed,
                  path: compressed.path,
                  fileName: `${localId}.jpg`,
                  status: 'ready',
                }
              : photo,
          ),
        });
      } catch (error) {
        this.setData({
          photos: this.data.photos.map((photo) =>
            photo.localId === localId
              ? {
                  ...photo,
                  status: 'failed',
                  errorMessage: error instanceof Error ? error.message : '图片处理失败',
                }
              : photo,
          ),
        });
      }
      this.persistDraft();
    }
  },

  previewPhoto(event: WechatMiniprogram.TouchEvent) {
    const current = String(event.currentTarget.dataset.path);
    const urls = this.data.photos.map((photo) => photo.path).filter(Boolean);
    if (current) wx.previewImage({ current, urls });
  },

  async removePhoto(event: WechatMiniprogram.TouchEvent) {
    if (this.data.saving) return;
    const localId = String(event.currentTarget.dataset.localId);
    const photo = this.data.photos.find((item) => item.localId === localId);
    if (!photo) return;
    try {
      if (this.data.checkinId && photo.target?.photoId) {
        const current = await apiClient.deleteCheckinPhoto(photo.target.photoId, this.data.version);
        this.setData({ version: current.version, status: current.status });
      }
      this.setData({ photos: this.data.photos.filter((item) => item.localId !== localId) });
      this.persistDraft();
    } catch (error) {
      this.setData({
        errorMessage: errorMessage(error),
        showConflict: error instanceof ApiError && error.statusCode === 409,
      });
    }
  },

  buildInput(): CheckinInput {
    return {
      tripDayId: this.data.tripDayId || null,
      activityId: this.data.activityId || null,
      type: this.data.checkinType,
      title: this.data.title.trim(),
      note: this.data.note.trim() || null,
      rating: this.data.rating || null,
      placeId: this.data.placeId,
      occurredOn: this.data.occurredOn,
      occurredTimeLocal: this.data.occurredTime,
      occurredTimezone: this.data.occurredTimezone,
      companionMembershipIds: this.data.companionMembershipIds,
    };
  },

  persistDraft(input?: CheckinInput) {
    if (!this.data.tripId) return;
    const value = input ?? this.buildInput();
    const stored = drafts.load(this.data.tripId, this.data.checkinId);
    drafts.save(this.data.tripId, this.data.checkinId, {
      tripId: this.data.tripId,
      checkinId: this.data.checkinId,
      version: this.data.version,
      createKey: stored?.createKey || createCheckinRequestKey('checkin-create'),
      input: value as unknown as Record<string, unknown>,
      photos: this.data.photos,
      updatedAt: new Date().toISOString(),
    });
  },

  async save() {
    if (this.data.saving || this.data.loading) return;
    if (!this.data.title.trim() || !this.data.placeId) {
      this.setData({ errorMessage: '请填写打卡名称并选择真实地点' });
      return;
    }
    if (this.data.photos.length < 1 || this.data.photos.length > MAX_PHOTOS) {
      this.setData({ errorMessage: '请选择 1 到 9 张照片' });
      return;
    }
    if (this.data.photos.some((photo) => photo.status === 'compressing')) {
      this.setData({ errorMessage: '图片仍在处理，请稍后提交' });
      return;
    }
    this.setData({ saving: true, errorMessage: '', showConflict: false });
    const input = this.buildInput();
    try {
      let checkin: Checkin;
      if (this.data.checkinId) {
        checkin = await retryTransient(() =>
          apiClient.updateCheckin(this.data.checkinId, { ...input, version: this.data.version }),
        );
      } else {
        this.persistDraft(input);
        const createKey = drafts.load(this.data.tripId)!.createKey;
        checkin = await retryTransient(() =>
          apiClient.createCheckin(this.data.tripId, input, createKey),
        );
        this.setData({ checkinId: checkin.id });
      }
      this.setData({ version: checkin.version, status: checkin.status });
      this.persistDraft(input);
      const submitted = await submitCheckinPhotos(checkin, this.data.photos, {
        ...defaultPhotoSubmissionDependencies,
        sign: (id, photo, key) =>
          apiClient.createPhotoUploadUrls(
            id,
            [{ fileName: photo.fileName, mimeType: photo.mimeType, sizeBytes: photo.sizeBytes }],
            key,
          ),
        upload: (target, data, mimeType) =>
          apiClient.uploadPhotoBinary(target.uploadUrl, data, mimeType),
        confirm: (id, photo, key) =>
          apiClient.confirmPhotoUploads(
            id,
            [
              {
                photoId: photo.target!.photoId,
                objectKey: photo.target!.objectKey,
                sizeBytes: photo.sizeBytes,
                width: photo.width,
                height: photo.height,
              },
            ],
            key,
          ),
        changed: (photos) => {
          this.setData({ photos });
          this.persistDraft(input);
        },
      });
      this.setData({ photos: submitted.photos, version: submitted.checkin.version });
      if (submitted.failures.length > 0) {
        this.persistDraft(input);
        this.setData({
          errorMessage: `${submitted.failures.length} 张照片尚未确认，草稿和图片上下文已保留，请重试`,
        });
        return;
      }
      drafts.clear(this.data.tripId, this.data.checkinId);
      wx.showToast({ title: '已保存', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 250);
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 401) {
        this.persistDraft(input);
        wx.switchTab({ url: '/pages/profile/index' });
        return;
      }
      this.persistDraft(input);
      this.setData({
        errorMessage:
          error instanceof ApiError && error.statusCode === 409
            ? '打卡已被他人修改。你的输入仍保留，请主动查看最新内容。'
            : errorMessage(error),
        showConflict: error instanceof ApiError && error.statusCode === 409,
      });
    } finally {
      this.setData({ saving: false });
    }
  },

  async viewLatest() {
    if (!this.data.checkinId) return;
    try {
      const latest = await apiClient.getCheckin(this.data.checkinId);
      this.restoredDraft = false;
      this.fillCheckin(latest);
      this.setData({ showConflict: false, errorMessage: '' });
    } catch (error) {
      this.setData({ errorMessage: errorMessage(error) });
    }
  },

  deleteCheckin() {
    if (!this.data.checkinId || this.data.saving) return;
    wx.showModal({
      title: '删除打卡',
      content: `确定删除“${this.data.title}”？删除后将进入回收站。`,
      confirmText: '删除',
      success: (result) => {
        if (result.confirm) void this.confirmDelete();
      },
    });
  },

  async confirmDelete() {
    this.setData({ saving: true, errorMessage: '' });
    try {
      await apiClient.deleteCheckin(this.data.checkinId, this.data.version);
      drafts.clear(this.data.tripId, this.data.checkinId);
      wx.showToast({ title: '已删除', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 250);
    } catch (error) {
      this.setData({
        errorMessage:
          error instanceof ApiError && error.statusCode === 409
            ? '打卡已被修改，请先查看最新内容再删除'
            : errorMessage(error),
        showConflict: error instanceof ApiError && error.statusCode === 409,
      });
    } finally {
      this.setData({ saving: false });
    }
  },
});
