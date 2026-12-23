import 'dotenv/config';

import { CleanupService } from '../src/cleanup/cleanup-service.js';
import { PostgresCleanupRepository } from '../src/cleanup/postgres-cleanup-repository.js';
import { loadConfig } from '../src/config.js';
import { createDbPool } from '../src/db.js';
import { createPhotoStorage } from '../src/storage/photo-storage.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createDbPool();
  const storage = createPhotoStorage(config);
  try {
    const service = new CleanupService(new PostgresCleanupRepository(pool), storage, {
      retryBaseSeconds: config.CLEANUP_RETRY_BASE_SECONDS,
      retryMaxSeconds: config.CLEANUP_RETRY_MAX_SECONDS,
    });
    const summary = await service.run({
      trigger: 'manual',
      batchSize: config.CLEANUP_BATCH_SIZE,
      maxBatches: config.CLEANUP_MAX_BATCHES_PER_RUN,
    });
    console.log(JSON.stringify(summary));
    if (summary.status === 'completed_with_errors' || summary.status === 'failed') {
      process.exitCode = 1;
    }
  } finally {
    storage.destroy();
    await pool.end();
  }
}

main().catch(() => {
  console.error('手动到期清理失败，请按 cleanup_runs 与 cleanup_failures 中的运行 ID 排查');
  process.exitCode = 1;
});
