import type { TimelineEntry } from './api';

export interface TimelineCard extends TimelineEntry {
  kindLabel: string;
  timeLabel: string;
  placeLabel: string;
  ratingLabel: string;
  coverFailed: boolean;
}

export interface TimelineGroup {
  occurredOn: string;
  entries: TimelineCard[];
}

function shortTime(value: string | null): string {
  return value ? value.slice(0, 5) : '';
}

export function toTimelineCard(entry: TimelineEntry): TimelineCard {
  const start = shortTime(entry.startTime || entry.timeLocal);
  const end = shortTime(entry.endTime);
  return {
    ...entry,
    kindLabel:
      entry.source === 'activity' ? '活动' : entry.type === 'food' ? '美食打卡' : '景点打卡',
    timeLabel: start ? (end ? `${start}–${end}` : start) : '时间未知',
    placeLabel: entry.placeName || entry.placeAddress || '未记录地点',
    ratingLabel: entry.rating === null ? '' : `${entry.rating} 星`,
    coverFailed: false,
  };
}

export function appendTimelineEntries(
  groups: TimelineGroup[],
  entries: TimelineEntry[],
): TimelineGroup[] {
  const result = groups.map((group) => ({ ...group, entries: [...group.entries] }));
  const known = new Set(result.flatMap((group) => group.entries.map((entry) => entry.id)));
  for (const entry of entries) {
    if (known.has(entry.id)) continue;
    known.add(entry.id);
    let group = result.find((item) => item.occurredOn === entry.occurredOn);
    if (!group) {
      group = { occurredOn: entry.occurredOn, entries: [] };
      result.push(group);
    }
    group.entries.push(toTimelineCard(entry));
  }
  return result;
}

export function markTimelineCoverFailed(groups: TimelineGroup[], id: string): TimelineGroup[] {
  return groups.map((group) => ({
    ...group,
    entries: group.entries.map((entry) =>
      entry.id === id ? { ...entry, coverFailed: true } : entry,
    ),
  }));
}
