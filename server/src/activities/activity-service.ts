import { DomainError } from '../errors.js';
import type { Activity } from '../trips/types.js';
import { requiredTitle, optionalText, validLocalTime, validateActivityFields } from './domain.js';
import type { ActivityRepository, CreateActivityInput, UpdateActivityInput } from './types.js';

export class ActivityService {
  constructor(private readonly activities: ActivityRepository) {}

  create(
    userId: string,
    tripId: string,
    input: CreateActivityInput,
    requestId: string,
  ): Promise<Activity> {
    const validated = validateActivityFields(input);
    return this.activities.createActivity(userId, tripId, validated, requestId);
  }

  update(
    userId: string,
    activityId: string,
    input: UpdateActivityInput,
    requestId: string,
  ): Promise<Activity> {
    if (!Number.isInteger(input.version) || input.version < 1) {
      throw new DomainError('INVALID_REQUEST', '版本号必须是正整数', 400);
    }
    const validated: UpdateActivityInput = {
      version: input.version,
      ...(input.title !== undefined ? { title: requiredTitle(input.title) } : {}),
      ...(input.note !== undefined ? { note: optionalText(input.note, 2000) } : {}),
      ...(input.placeId !== undefined ? { placeId: input.placeId } : {}),
      ...(input.startTime !== undefined ? { startTime: validLocalTime(input.startTime) } : {}),
      ...(input.endTime !== undefined ? { endTime: validLocalTime(input.endTime) } : {}),
    };
    return this.activities.updateActivity(userId, activityId, validated, requestId);
  }

  remove(userId: string, activityId: string, version: number, requestId: string): Promise<void> {
    if (!Number.isInteger(version) || version < 1) {
      throw new DomainError('INVALID_REQUEST', '版本号必须是正整数', 400);
    }
    return this.activities.deleteActivity(userId, activityId, version, requestId);
  }

  reorder(
    userId: string,
    tripId: string,
    tripDayId: string,
    activityIds: string[],
    requestId: string,
  ): Promise<Activity[]> {
    return this.activities.reorderActivities(userId, tripId, tripDayId, activityIds, requestId);
  }
}
