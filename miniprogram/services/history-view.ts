import type { HistoryEvent, HistoryObjectType } from './api';

export type HistorySummary = Record<string, unknown> | null | undefined;

type FieldKind = 'text' | 'companions' | 'checkinType' | 'checkinStatus' | 'rating' | 'photos';

interface FieldDefinition {
  key: string;
  label: string;
  kind?: FieldKind;
}

const fields: Partial<Record<HistoryObjectType, readonly FieldDefinition[]>> = {
  trip: [
    { key: 'name', label: '旅行名称' },
    { key: 'destinationName', label: '目的地' },
    { key: 'startDate', label: '开始日期' },
    { key: 'endDate', label: '结束日期' },
    { key: 'archivedAt', label: '归档时间' },
  ],
  activity: [
    { key: 'title', label: '活动标题' },
    { key: 'note', label: '活动备注' },
    { key: 'placeId', label: '地点' },
    { key: 'startTime', label: '开始时间' },
    { key: 'endTime', label: '结束时间' },
    { key: 'sortOrder', label: '排序' },
  ],
  checkin: [
    { key: 'type', label: '打卡类型', kind: 'checkinType' },
    { key: 'status', label: '状态', kind: 'checkinStatus' },
    { key: 'title', label: '打卡标题' },
    { key: 'rating', label: '评分', kind: 'rating' },
    { key: 'note', label: '打卡笔记' },
    { key: 'placeId', label: '地点' },
    { key: 'occurredOn', label: '发生日期' },
    { key: 'occurredTimeLocal', label: '本地时间' },
    { key: 'occurredTimezone', label: '时区' },
    { key: 'activityId', label: '关联活动' },
    { key: 'companionMembershipIds', label: '同伴', kind: 'companions' },
    { key: 'photoCount', label: '照片数量', kind: 'photos' },
    { key: 'uploadedPhotoCount', label: '已上传照片数量', kind: 'photos' },
  ],
  trip_day: [{ key: 'activityIds', label: '活动顺序' }],
  membership: [
    { key: 'role', label: '成员角色' },
    { key: 'active', label: '有效成员' },
    { key: 'fromRole', label: '原所有者角色' },
    { key: 'toRole', label: '新所有者角色' },
  ],
  invitation: [{ key: 'status', label: '邀请状态' }],
  checkin_photo: [
    { key: 'status', label: '照片状态' },
    { key: 'sortOrder', label: '照片排序' },
  ],
};

const activityConflictFields = new Set(['title', 'note', 'placeId', 'startTime', 'endTime']);
const checkinConflictFields = new Set([
  'type',
  'title',
  'rating',
  'note',
  'placeId',
  'occurredOn',
  'occurredTimeLocal',
  'occurredTimezone',
  'activityId',
  'companionMembershipIds',
  'photoCount',
  'uploadedPhotoCount',
]);

export interface FieldDiffItem {
  key: string;
  label: string;
  before: string;
  after: string;
  beforeMissing: boolean;
  afterMissing: boolean;
  added: string[];
  removed: string[];
  addedText: string;
  removedText: string;
}

export interface HistoryEventView {
  id: string;
  actionLabel: string;
  objectLabel: string;
  actorLabel: string;
  timeLabel: string;
  fields: FieldDiffItem[];
}

const actionLabels: Record<string, string> = {
  create: '新增',
  update: '修改',
  delete: '删除',
  archive: '归档',
  unarchive: '取消归档',
  reorder: '排序',
  add_member: '添加成员',
  remove_member: '移除成员',
  leave: '退出旅行',
  transfer_ownership: '转让所有权',
  approve: '批准',
  reject: '拒绝',
  revoke: '撤销邀请',
  photos_confirm: '确认照片',
  photo_delete: '删除照片',
};

const objectLabels: Record<HistoryObjectType, string> = {
  trip: '旅行',
  membership: '成员',
  invitation: '邀请',
  trip_day: '行程日',
  activity: '活动',
  checkin: '打卡',
  checkin_photo: '打卡照片',
  account: '账号',
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringSet(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) return null;
  return [...new Set(value as string[])];
}

function sameValue(definition: FieldDefinition, left: unknown, right: unknown): boolean {
  if (definition.kind === 'companions') {
    const leftSet = stringSet(left);
    const rightSet = stringSet(right);
    if (leftSet && rightSet) {
      return leftSet.length === rightSet.length && leftSet.every((item) => rightSet.includes(item));
    }
  }
  return Object.is(left, right);
}

function formatValue(definition: FieldDefinition, value: unknown, missing: boolean): string {
  if (missing) return '未记录';
  if (value === null) return '未填写';
  if (value === '') return '空字符串';
  if (definition.kind === 'companions') {
    const values = stringSet(value);
    return values ? (values.length > 0 ? values.join('、') : '无同伴') : '未记录';
  }
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === 'string')
      ? value.length > 0
        ? value.join('、')
        : '无'
      : '未记录';
  }
  if (definition.kind === 'checkinType') {
    return value === 'food' ? '美食' : value === 'attraction' ? '景点' : '未记录';
  }
  if (definition.kind === 'checkinStatus') {
    return value === 'draft' ? '草稿' : value === 'published' ? '已发布' : '未记录';
  }
  if (definition.kind === 'rating' && typeof value === 'number') return `${value} 星`;
  if (definition.kind === 'photos' && typeof value === 'number') return `${value} 张`;
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? '是' : '否';
  return '未记录';
}

function collectionChanges(valueBefore: unknown, valueAfter: unknown) {
  const before = stringSet(valueBefore) ?? [];
  const after = stringSet(valueAfter) ?? [];
  return {
    added: after.filter((item) => !before.includes(item)),
    removed: before.filter((item) => !after.includes(item)),
  };
}

function buildDiffs(
  objectType: HistoryObjectType,
  before: HistorySummary,
  after: HistorySummary,
  allowed?: ReadonlySet<string>,
): FieldDiffItem[] {
  const previous = record(before);
  const next = record(after);
  const result: FieldDiffItem[] = [];
  for (const definition of fields[objectType] ?? []) {
    if (allowed && !allowed.has(definition.key)) continue;
    const beforeMissing =
      !Object.prototype.hasOwnProperty.call(previous, definition.key) ||
      previous[definition.key] === undefined;
    const afterMissing =
      !Object.prototype.hasOwnProperty.call(next, definition.key) ||
      next[definition.key] === undefined;
    if (beforeMissing && afterMissing) continue;
    const beforeValue = previous[definition.key];
    const afterValue = next[definition.key];
    if (!beforeMissing && !afterMissing && sameValue(definition, beforeValue, afterValue)) continue;
    const changes =
      definition.kind === 'companions'
        ? collectionChanges(beforeValue, afterValue)
        : { added: [], removed: [] };
    result.push({
      key: definition.key,
      label: definition.label,
      before: formatValue(definition, beforeValue, beforeMissing),
      after: formatValue(definition, afterValue, afterMissing),
      beforeMissing,
      afterMissing,
      ...changes,
      addedText: changes.added.join('、'),
      removedText: changes.removed.join('、'),
    });
  }
  return result;
}

export function buildHistoryFieldDiffs(
  objectType: HistoryObjectType,
  before: HistorySummary,
  after: HistorySummary,
): FieldDiffItem[] {
  return buildDiffs(objectType, before, after);
}

function normalizeActivitySnapshot(snapshot: HistorySummary): HistorySummary {
  if (snapshot === null || snapshot === undefined) return snapshot;
  const value = { ...record(snapshot) };
  for (const key of ['startTime', 'endTime']) {
    if (typeof value[key] === 'string') value[key] = (value[key] as string).slice(0, 5);
  }
  return value;
}

function normalizeCurrent(objectType: 'activity' | 'checkin', current: unknown): HistorySummary {
  if (current === null || typeof current !== 'object' || Array.isArray(current)) return null;
  const value = record(current);
  if (objectType === 'activity') return normalizeActivitySnapshot(value);
  const companions = Array.isArray(value.companions)
    ? value.companions
        .map((item) => record(item).membershipId)
        .filter((item): item is string => typeof item === 'string')
    : undefined;
  const photos = Array.isArray(value.photos) ? value.photos : undefined;
  return {
    ...value,
    companionMembershipIds: companions,
    photoCount: photos?.length,
    uploadedPhotoCount: photos?.filter((photo) => record(photo).status === 'uploaded').length,
  };
}

export function buildConflictDiffs(
  objectType: 'activity' | 'checkin',
  local: HistorySummary,
  current: unknown,
): FieldDiffItem[] {
  return buildDiffs(
    objectType,
    objectType === 'activity' ? normalizeActivitySnapshot(local) : local,
    normalizeCurrent(objectType, current),
    objectType === 'activity' ? activityConflictFields : checkinConflictFields,
  );
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '时间未知';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function toHistoryEventView(event: HistoryEvent): HistoryEventView {
  const fields = buildHistoryFieldDiffs(event.object.type, event.before, event.after);
  const creation = event.action === 'create';
  const deletion = event.action === 'delete';
  return {
    id: event.id,
    actionLabel: actionLabels[event.action] ?? '其他操作',
    objectLabel: objectLabels[event.object.type] ?? '内容',
    actorLabel: event.actor?.nickname?.trim() || (event.actor ? '未命名成员' : '系统'),
    timeLabel: formatTime(event.createdAt),
    fields: fields.map((field) => ({
      ...field,
      before: creation && field.beforeMissing ? '新增前无内容' : field.before,
      after: deletion && field.afterMissing ? '已删除' : field.after,
    })),
  };
}
