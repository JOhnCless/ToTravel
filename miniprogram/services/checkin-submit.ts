import { ApiError, type Checkin, type PhotoUploadTarget, type StorageAdapter } from './api';
import { readPhotoBinary } from './photo-pipeline';

export interface CheckinPhotoItem {
  localId: string;
  path: string;
  fileName: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  sizeBytes: number;
  width?: number;
  height?: number;
  quality?: number;
  status: 'ready' | 'compressing' | 'uploading' | 'uploaded' | 'failed';
  errorMessage?: string;
  target?: PhotoUploadTarget;
}

export interface StoredCheckinDraft {
  tripId: string;
  checkinId: string;
  version: number;
  createKey: string;
  input: Record<string, unknown>;
  photos: CheckinPhotoItem[];
  updatedAt: string;
}

export function checkinDraftKey(tripId: string, checkinId = 'new'): string {
  return `totravel.checkin.draft.v1.${tripId}.${checkinId}`;
}

export class CheckinDraftStore {
  constructor(private readonly storage: StorageAdapter) {}

  save(tripId: string, checkinId: string, draft: StoredCheckinDraft): void {
    this.storage.set(checkinDraftKey(tripId, checkinId || 'new'), draft);
    if (checkinId) this.storage.remove(checkinDraftKey(tripId));
  }

  load(tripId: string, checkinId = ''): StoredCheckinDraft | null {
    const value = this.storage.get(checkinDraftKey(tripId, checkinId || 'new'));
    if (!value || typeof value !== 'object') return null;
    const draft = value as Partial<StoredCheckinDraft>;
    return draft.tripId === tripId &&
      Array.isArray(draft.photos) &&
      typeof draft.createKey === 'string'
      ? (draft as StoredCheckinDraft)
      : null;
  }

  clear(tripId: string, checkinId = ''): void {
    this.storage.remove(checkinDraftKey(tripId, checkinId || 'new'));
    if (checkinId) this.storage.remove(checkinDraftKey(tripId));
  }
}

export function createCheckinRequestKey(scope = 'checkin'): string {
  const random = Math.random().toString(36).slice(2);
  return `${scope}-${Date.now().toString(36)}-${random}`;
}

export async function retryTransient<T>(
  operation: () => Promise<T>,
  sleep: (milliseconds: number) => Promise<void> = defaultSleep,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      const retryable =
        error instanceof ApiError &&
        (error.statusCode === 0 || error.statusCode === 429 || error.statusCode >= 500);
      if (!retryable || attempt === 2) throw error;
      await sleep(100 * 2 ** attempt);
    }
  }
  throw lastError;
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export interface PhotoSubmissionDependencies {
  sign(checkinId: string, photo: CheckinPhotoItem, key: string): Promise<PhotoUploadTarget[]>;
  upload(target: PhotoUploadTarget, data: ArrayBuffer, mimeType: string): Promise<void>;
  confirm(checkinId: string, photo: CheckinPhotoItem, key: string): Promise<Checkin>;
  read(path: string): Promise<ArrayBuffer>;
  sleep(milliseconds: number): Promise<void>;
  changed(photos: CheckinPhotoItem[]): void;
}

export async function submitCheckinPhotos(
  checkin: Checkin,
  photos: CheckinPhotoItem[],
  dependencies: PhotoSubmissionDependencies,
): Promise<{ checkin: Checkin; photos: CheckinPhotoItem[]; failures: CheckinPhotoItem[] }> {
  let current = checkin;
  const items = photos.map((photo) => ({ ...photo }));
  const update = (index: number, patch: Partial<CheckinPhotoItem>) => {
    items[index] = { ...items[index], ...patch };
    dependencies.changed(items.map((photo) => ({ ...photo })));
  };

  for (const [index, original] of items.entries()) {
    if (original.status === 'uploaded') continue;
    let photo = items[index];
    let apiRequest = true;
    try {
      if (!photo.target) {
        update(index, { status: 'uploading', errorMessage: undefined });
        const targets = await retryTransient(
          () => dependencies.sign(current.id, photo, `photo-sign-${photo.localId}`),
          dependencies.sleep,
        );
        if (targets.length !== 1) throw new ApiError('INVALID_RESPONSE', '上传地址响应无效', 0);
        update(index, { target: targets[0] });
        photo = items[index];
      }
      update(index, { status: 'uploading', errorMessage: undefined });
      apiRequest = false;
      const binary = await dependencies.read(photo.path);
      await retryTransient(
        () => dependencies.upload(photo.target!, binary, photo.mimeType),
        dependencies.sleep,
      );
      apiRequest = true;
      current = await retryTransient(
        () => dependencies.confirm(current.id, photo, `photo-confirm-${photo.target!.photoId}`),
        dependencies.sleep,
      );
      update(index, { status: 'uploaded', errorMessage: undefined });
    } catch (error) {
      if (
        apiRequest &&
        error instanceof ApiError &&
        (error.code === 'VERSION_CONFLICT' || error.statusCode === 401)
      ) {
        throw error;
      }
      update(index, {
        status: 'failed',
        errorMessage: error instanceof Error ? error.message : '照片上传失败，请重试',
      });
    }
  }
  const failures = items.filter((photo) => photo.status !== 'uploaded');
  return { checkin: current, photos: items, failures };
}

export const defaultPhotoSubmissionDependencies = {
  read: readPhotoBinary,
  sleep: defaultSleep,
};
