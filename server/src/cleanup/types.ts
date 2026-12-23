export type CleanupObjectType = 'trip' | 'activity' | 'checkin' | 'checkin_photo';
export type CleanupTrigger = 'manual' | 'scheduled';
export type CleanupFailureStage = 'storage' | 'database';
export type CleanupErrorCode =
  'OBJECT_STORAGE_DELETE_FAILED' | 'STORAGE_BUCKET_MISMATCH' | 'DATABASE_PURGE_FAILED';

export interface CleanupCandidate {
  objectType: CleanupObjectType;
  objectId: string;
  tripId: string;
}

export interface CleanupRunOptions {
  trigger: CleanupTrigger;
  batchSize: number;
  maxBatches: number;
}

export interface CleanupRunRecord extends CleanupRunOptions {
  id: string;
}

export type CleanupRunStatus =
  'completed' | 'completed_with_errors' | 'skipped' | 'interrupted' | 'failed';

export interface CleanupRunSummary {
  runId: string;
  status: CleanupRunStatus;
  batches: number;
  scannedCount: number;
  purgedCount: number;
  failedCount: number;
  skippedCount: number;
}

export interface CleanupFailureRecord {
  attemptCount: number;
  nextRetryAt: Date | string;
}

export interface CleanupFailureLog {
  runId: string;
  objectType: CleanupObjectType;
  objectId: string;
  tripId: string;
  stage: CleanupFailureStage;
  errorCode: CleanupErrorCode;
  attemptCount: number;
  nextRetryAt: string;
}

export interface CleanupLogger {
  error(event: CleanupFailureLog, message: string): void;
  warn(event: { runId: string; failedCount: number }, message: string): void;
}
