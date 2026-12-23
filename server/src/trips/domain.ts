export type DateString = string;
export type TripDateStatus = 'upcoming' | 'ongoing' | 'completed';
export type TripSection = 'active' | 'completed' | 'archived' | 'trash';

export interface TripInput {
  name: string;
  destinationName: string;
  startDate: DateString;
  endDate: DateString;
}

export interface TripDateRange {
  startDate: DateString;
  endDate: DateString;
}

export class TripValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TripValidationError';
  }
}

interface DateParts {
  year: number;
  month: number;
  day: number;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1] ?? 0;
}

export function parseDateOnly(value: string): DateParts {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    throw new TripValidationError('日期必须使用 YYYY-MM-DD 格式');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new TripValidationError('日期不是有效的日历日期');
  }
  return { year, month, day };
}

export function assertDateRange(startDate: string, endDate: string): TripDateRange {
  parseDateOnly(startDate);
  parseDateOnly(endDate);
  if (endDate < startDate) {
    throw new TripValidationError('结束日期不能早于开始日期');
  }
  return { startDate, endDate };
}

function requiredTrimmed(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new TripValidationError(`${label}不能为空`);
  }
  return trimmed;
}

export function validateTripInput(input: TripInput): TripInput {
  const { startDate, endDate } = assertDateRange(input.startDate, input.endDate);
  return {
    name: requiredTrimmed(input.name, '旅行名称'),
    destinationName: requiredTrimmed(input.destinationName, '目的地'),
    startDate,
    endDate,
  };
}

export function listTripDates(startDate: string, endDate: string): DateString[] {
  assertDateRange(startDate, endDate);
  const dates: string[] = [];
  const cursor = new Date(`${startDate}T00:00:00.000Z`);
  while (true) {
    const current = cursor.toISOString().slice(0, 10);
    dates.push(current);
    if (current === endDate) {
      return dates;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
}

export function localDateInTimeZone(now: Date, timeZone: string): DateString {
  if (!Number.isFinite(now.getTime())) {
    throw new TripValidationError('当前时间无效');
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'iso8601',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const date = `${values.year}-${values.month}-${values.day}`;
    parseDateOnly(date);
    return date;
  } catch (error) {
    if (error instanceof TripValidationError) {
      throw error;
    }
    throw new TripValidationError('时区必须是有效的 IANA 名称');
  }
}

export function getTripDateStatus(
  startDate: string,
  endDate: string,
  timeZone: string,
  now = new Date(),
): TripDateStatus {
  assertDateRange(startDate, endDate);
  const localDate = localDateInTimeZone(now, timeZone);
  if (localDate < startDate) {
    return 'upcoming';
  }
  return localDate > endDate ? 'completed' : 'ongoing';
}

export function getTripSection(
  input: TripDateRange & { archivedAt?: string | Date | null },
  timeZone: string,
  now = new Date(),
): TripSection {
  if (input.archivedAt) {
    return 'archived';
  }
  return getTripDateStatus(input.startDate, input.endDate, timeZone, now) === 'completed'
    ? 'completed'
    : 'active';
}
