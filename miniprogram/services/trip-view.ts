import type { Activity, Trip, TripDay } from './api';

export interface TripView extends Trip {
  dateRange: string;
  statusLabel: string;
  dayCount: number;
}

export interface ActivityView extends Activity {
  timeLabel: string;
}

export interface TripDayView extends Omit<TripDay, 'activities'> {
  label: string;
  dateLabel: string;
  fullDate: string;
  activities: ActivityView[];
}

function utcDay(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`);
}

function shortTime(time: string): string {
  return time.slice(0, 5);
}

function activityTime(activity: Activity): string {
  if (activity.startTime && activity.endTime) {
    return `${shortTime(activity.startTime)}–${shortTime(activity.endTime)}`;
  }
  if (activity.startTime) {
    return shortTime(activity.startTime);
  }
  if (activity.endTime) {
    return `截至 ${shortTime(activity.endTime)}`;
  }
  return '时间未定';
}

export function toTripView(trip: Trip): TripView {
  const statusLabels = { upcoming: '未开始', ongoing: '进行中', completed: '已结束' };
  return {
    ...trip,
    dateRange: `${trip.startDate} 至 ${trip.endDate}`,
    statusLabel: trip.archivedAt ? '已归档' : statusLabels[trip.status],
    dayCount: Math.round((utcDay(trip.endDate) - utcDay(trip.startDate)) / 86400000) + 1,
  };
}

export function toTripDayView(day: TripDay): TripDayView {
  const [, month, date] = day.date.split('-');
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const weekday = weekdays[new Date(utcDay(day.date)).getUTCDay()];
  return {
    ...day,
    label: day.outOfRange ? '范围外' : weekday,
    dateLabel: `${Number(month)}/${Number(date)}`,
    fullDate: `${Number(month)} 月 ${Number(date)} 日 · ${weekday}`,
    activities: day.activities.map((activity) => ({
      ...activity,
      timeLabel: activityTime(activity),
    })),
  };
}
