import { DomainError } from '../errors.js';

export interface ActivityFields {
  title: string;
  note?: string | null;
  startTime?: string | null;
  endTime?: string | null;
}

export function optionalText(value: string | null | undefined, maxLength: number): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new DomainError('INVALID_REQUEST', `备注不能超过 ${maxLength} 个字符`, 400);
  }
  return trimmed || null;
}

export function requiredTitle(value: string): string {
  const title = value.trim();
  if (!title) throw new DomainError('INVALID_REQUEST', '活动名称不能为空', 400);
  if (title.length > 120)
    throw new DomainError('INVALID_REQUEST', '活动名称不能超过 120 个字符', 400);
  return title;
}

export function validLocalTime(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(value);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
    throw new DomainError('INVALID_REQUEST', '时间必须使用有效的 HH:mm 格式', 400);
  }
  return `${match[1]}:${match[2]}`;
}

export function validateActivityTiming(
  startTime: string | null | undefined,
  endTime: string | null | undefined,
): void {
  const start = validLocalTime(startTime);
  const end = validLocalTime(endTime);
  if (start && end && end < start) {
    throw new DomainError('INVALID_REQUEST', '结束时间不能早于开始时间', 400);
  }
}

export function validateActivityFields<T extends ActivityFields>(input: T): T {
  validateActivityTiming(input.startTime, input.endTime);
  return {
    ...input,
    title: requiredTitle(input.title),
    note: input.note === undefined ? undefined : optionalText(input.note, 2000),
    startTime: input.startTime === undefined ? undefined : validLocalTime(input.startTime),
    endTime: input.endTime === undefined ? undefined : validLocalTime(input.endTime),
  };
}
