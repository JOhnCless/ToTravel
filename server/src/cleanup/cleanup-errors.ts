import type { CleanupErrorCode, CleanupFailureStage } from './types.js';

export class CleanupOperationError extends Error {
  constructor(
    readonly stage: CleanupFailureStage,
    readonly code: CleanupErrorCode,
  ) {
    super('到期内容清理失败');
    this.name = 'CleanupOperationError';
  }
}
