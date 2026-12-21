import type { Checkin } from '../checkins/types.js';

export function photoObjectKey(checkin: Checkin, photoId: string): string | null {
  const photo = checkin.photos.find((item) => item.id === photoId);
  if (!photo) return null;
  const extension =
    photo.mimeType === 'image/jpeg' ? 'jpg' : photo.mimeType === 'image/png' ? 'png' : 'webp';
  return `trips/${checkin.tripId}/checkins/${checkin.id}/photos/${photoId}.${extension}`;
}
