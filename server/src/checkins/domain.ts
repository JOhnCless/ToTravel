import { DomainError } from '../errors.js';
import { parseDateOnly, TripValidationError } from '../trips/domain.js';
import type {
  CheckinPublishState,
  CheckinVisibilityState,
  CreateCheckinDraftInput,
  ValidatedCheckinDraftInput,
} from './types.js';

interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function invalid(message: string): never {
  throw new DomainError('INVALID_REQUEST', message, 400);
}

function requiredTitle(value: string): string {
  const title = value.trim();
  if (!title) invalid('打卡名称不能为空');
  if (title.length > 120) invalid('打卡名称不能超过 120 个字符');
  return title;
}

function optionalNote(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const note = value.trim();
  if (note.length > 2000) invalid('打卡笔记不能超过 2000 个字符');
  return note || null;
}

function validRating(value: number | null | undefined): number | null | undefined {
  if (value === undefined || value === null) return value;
  if (!Number.isInteger(value) || value < 1 || value > 5) {
    invalid('评分必须是 1 到 5 的整数');
  }
  return value;
}

function validDate(value: string): LocalDateTimeParts & { hour: 0; minute: 0 } {
  try {
    return { ...parseDateOnly(value), hour: 0, minute: 0 };
  } catch (error) {
    if (error instanceof TripValidationError) invalid(error.message);
    throw error;
  }
}

function validLocalTime(value: string): Pick<LocalDateTimeParts, 'hour' | 'minute'> {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
    invalid('打卡时间必须使用有效的 HH:mm 格式');
  }
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function timeZoneFormatter(timeZone: string): Intl.DateTimeFormat {
  if (!/^[A-Za-z][A-Za-z0-9._+-]*(?:\/[A-Za-z0-9._+-]+)*$/.test(timeZone)) {
    invalid('时区必须是有效的 IANA 名称');
  }
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'iso8601',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    invalid('时区必须是有效的 IANA 名称');
  }
}

function localPartsAt(formatter: Intl.DateTimeFormat, instant: Date): LocalDateTimeParts {
  const parts = Object.fromEntries(
    formatter.formatToParts(instant).map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

function utcTimestamp(parts: LocalDateTimeParts): number {
  const value = new Date(0);
  value.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  value.setUTCHours(parts.hour, parts.minute, 0, 0);
  return value.getTime();
}

function sameLocalTime(left: LocalDateTimeParts, right: LocalDateTimeParts): boolean {
  return (
    left.year === right.year &&
    left.month === right.month &&
    left.day === right.day &&
    left.hour === right.hour &&
    left.minute === right.minute
  );
}

export function occurredAtFromLocal(
  occurredOn: string,
  occurredTimeLocal: string,
  occurredTimezone: string,
): string {
  const local = {
    ...validDate(occurredOn),
    ...validLocalTime(occurredTimeLocal),
  };
  const formatter = timeZoneFormatter(occurredTimezone);
  const naiveTimestamp = utcTimestamp(local);
  const offsets = new Set<number>();
  for (const sample of [naiveTimestamp - 172800000, naiveTimestamp, naiveTimestamp + 172800000]) {
    const sampleDate = new Date(sample);
    const sampleLocal = localPartsAt(formatter, sampleDate);
    const sampleAsUtc = utcTimestamp(sampleLocal);
    offsets.add(Math.round((sampleAsUtc - sample) / 60000));
  }

  const candidates = [...offsets]
    .map((offset) => naiveTimestamp - offset * 60000)
    .filter((candidate, index, values) => values.indexOf(candidate) === index)
    .filter((candidate) => sameLocalTime(localPartsAt(formatter, new Date(candidate)), local))
    .sort((left, right) => left - right);

  if (candidates.length === 0) invalid('打卡当地时间在所选时区不存在');
  if (candidates.length > 1) invalid('打卡当地时间在夏令时切换中不唯一，请调整时间');
  return new Date(candidates[0]).toISOString();
}

export function validateCheckinDraftInput(
  input: CreateCheckinDraftInput,
): ValidatedCheckinDraftInput {
  if (input.type !== 'food' && input.type !== 'attraction') invalid('打卡类型仅支持美食或景点');
  return {
    ...input,
    status: 'draft',
    title: requiredTitle(input.title),
    note: optionalNote(input.note),
    rating: validRating(input.rating),
    occurredAt: occurredAtFromLocal(
      input.occurredOn,
      input.occurredTimeLocal,
      input.occurredTimezone,
    ),
  };
}

export function isCheckinInOfficialViews(checkin: CheckinVisibilityState): boolean {
  return checkin.status === 'published' && !checkin.deletedAt && !checkin.deletedWithTripAt;
}

export function assertCheckinPublishable(checkin: CheckinPublishState): void {
  if (checkin.status !== 'draft') invalid('只有草稿打卡可以发布');
  if (checkin.deletedAt || checkin.deletedWithTripAt) invalid('已删除打卡不能发布');
  if (
    !Number.isInteger(checkin.photoCount) ||
    !Number.isInteger(checkin.uploadedPhotoCount) ||
    checkin.photoCount < 1 ||
    checkin.photoCount > 9 ||
    checkin.uploadedPhotoCount !== checkin.photoCount
  ) {
    invalid('正式发布前必须有 1 到 9 张全部上传成功的照片');
  }
}
