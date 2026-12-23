import type { TrashItem, TrashTripEntry } from './api';

export function formatRemainingTime(purgeAfter: string, now = Date.now()): string {
  const remaining = Date.parse(purgeAfter) - now;
  if (!Number.isFinite(remaining) || remaining <= 0) return '已到清理时间';
  const hours = Math.floor(remaining / 3_600_000);
  if (hours < 1) return '剩余不足 1 小时';
  if (hours < 24) return `剩余 ${hours} 小时`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `剩余 ${days} 天 ${restHours} 小时` : `剩余 ${days} 天`;
}

export function toTrashItemView(item: TrashItem, now?: number) {
  return {
    ...item,
    typeLabel: item.objectType === 'activity' ? '活动' : '打卡',
    deletedByName: item.deletedBy?.nickname || '未知用户',
    remainingText: formatRemainingTime(item.purgeAfter, now),
  };
}

export type TrashItemView = ReturnType<typeof toTrashItemView>;

export function toTrashTripView(trip: TrashTripEntry, now?: number) {
  return {
    ...trip,
    deletedByName: trip.deletedBy?.nickname || '未知用户',
    remainingText: formatRemainingTime(trip.purgeAfter, now),
  };
}

export type TrashTripView = ReturnType<typeof toTrashTripView>;
