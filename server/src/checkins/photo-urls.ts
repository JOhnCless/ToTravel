import { photoObjectKey } from '../storage/photo-object-keys.js';
import type { PhotoStorage } from '../storage/photo-storage.js';
import type { Checkin } from './types.js';

export async function withPhotoDownloadUrls(
  checkin: Checkin,
  storage?: PhotoStorage,
): Promise<Checkin> {
  if (!storage || checkin.photos.length === 0) return checkin;
  return {
    ...checkin,
    photos: await Promise.all(
      checkin.photos.map(async (photo) => {
        if (photo.status !== 'uploaded') return photo;
        const objectKey = photoObjectKey(checkin, photo.id);
        return objectKey ? { ...photo, url: await storage.createDownloadUrl(objectKey) } : photo;
      }),
    ),
  };
}
