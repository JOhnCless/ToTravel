import type { PhotoStorage } from '../storage/photo-storage.js';
import { CleanupOperationError } from './cleanup-errors.js';
import type { PostgresCleanupRepository } from './postgres-cleanup-repository.js';
import type {
  CleanupLogger,
  CleanupRunOptions,
  CleanupRunSummary,
  CleanupRunStatus,
} from './types.js';

interface CleanupServiceOptions {
  retryBaseSeconds?: number;
  retryMaxSeconds?: number;
  logger?: CleanupLogger;
}

function isoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export class CleanupService {
  private readonly retryBaseSeconds: number;
  private readonly retryMaxSeconds: number;
  private readonly logger?: CleanupLogger;

  constructor(
    private readonly repository: PostgresCleanupRepository,
    private readonly storage: PhotoStorage,
    options: CleanupServiceOptions = {},
  ) {
    this.retryBaseSeconds = options.retryBaseSeconds ?? 60;
    this.retryMaxSeconds = Math.max(this.retryBaseSeconds, options.retryMaxSeconds ?? 60 * 60);
    this.logger = options.logger;
  }

  async run(options: CleanupRunOptions): Promise<CleanupRunSummary> {
    if (
      !Number.isInteger(options.batchSize) ||
      options.batchSize < 1 ||
      !Number.isInteger(options.maxBatches) ||
      options.maxBatches < 1
    ) {
      throw new Error('清理批次配置无效');
    }
    const run = await this.repository.createRun(options);
    const locked = await this.repository.withExclusiveLock(async (client) => {
      await this.repository.markInterruptedRuns(client, run.id);
      let batches = 0;
      let scannedCount = 0;
      let purgedCount = 0;
      let failedCount = 0;
      let skippedCount = 0;
      const skippedCandidates = [];
      try {
        while (batches < options.maxBatches) {
          const candidates = await this.repository.listDueCandidates(
            client,
            options.batchSize,
            skippedCandidates,
          );
          if (!candidates.length) break;
          batches += 1;
          scannedCount += candidates.length;
          for (const candidate of candidates) {
            try {
              const outcome = await this.repository.purgeCandidate(
                client,
                candidate,
                this.storage,
                run.id,
              );
              if (outcome === 'purged') purgedCount += 1;
              else {
                skippedCount += 1;
                skippedCandidates.push(candidate);
              }
            } catch (error) {
              if (!(error instanceof CleanupOperationError)) throw error;
              failedCount += 1;
              const failure = await this.repository.recordFailure(
                client,
                candidate,
                run.id,
                error.stage,
                error.code,
                this.retryBaseSeconds,
                this.retryMaxSeconds,
              );
              this.logger?.error(
                {
                  runId: run.id,
                  objectType: candidate.objectType,
                  objectId: candidate.objectId,
                  tripId: candidate.tripId,
                  stage: error.stage,
                  errorCode: error.code,
                  attemptCount: failure.attemptCount,
                  nextRetryAt: isoString(failure.nextRetryAt),
                },
                '到期内容清理失败，已记录退避重试',
              );
            }
          }
        }
      } catch {
        await this.repository
          .finishRun(client, run, 'failed', {
            scannedCount,
            purgedCount,
            failedCount,
            skippedCount,
          })
          .catch(() => undefined);
        throw new Error('清理任务执行失败');
      }

      const status: CleanupRunStatus = failedCount > 0 ? 'completed_with_errors' : 'completed';
      await this.repository.finishRun(client, run, status, {
        scannedCount,
        purgedCount,
        failedCount,
        skippedCount,
      });
      const summary = {
        runId: run.id,
        status,
        batches,
        scannedCount,
        purgedCount,
        failedCount,
        skippedCount,
      };
      if (failedCount > 0) {
        this.logger?.warn({ runId: run.id, failedCount }, '到期清理运行包含待重试失败');
      }
      return summary;
    });

    if (!locked.acquired) {
      await this.repository.finishSkippedRun(run);
      return {
        runId: run.id,
        status: 'skipped',
        batches: 0,
        scannedCount: 0,
        purgedCount: 0,
        failedCount: 0,
        skippedCount: 0,
      };
    }
    return locked.value;
  }
}
