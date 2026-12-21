import type { Activity } from '../trips/types.js';

export interface CreateActivityInput {
  tripDayId: string;
  title: string;
  note?: string | null;
  placeId?: string | null;
  startTime?: string | null;
  endTime?: string | null;
}

export interface UpdateActivityInput {
  title?: string;
  note?: string | null;
  placeId?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  version: number;
}

export interface ActivityRepository {
  createActivity(
    userId: string,
    tripId: string,
    input: CreateActivityInput,
    requestId: string,
  ): Promise<Activity>;
  updateActivity(
    userId: string,
    activityId: string,
    input: UpdateActivityInput,
    requestId: string,
  ): Promise<Activity>;
  deleteActivity(
    userId: string,
    activityId: string,
    version: number,
    requestId: string,
  ): Promise<void>;
  reorderActivities(
    userId: string,
    tripId: string,
    tripDayId: string,
    activityIds: string[],
    requestId: string,
  ): Promise<Activity[]>;
}
