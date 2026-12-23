import { AccountCancellationService } from './accounts/account-cancellation-service.js';
import { PostgresAccountCancellationRepository } from './accounts/postgres-account-cancellation-repository.js';
import { buildApp } from './app.js';
import { ActivityService } from './activities/activity-service.js';
import { PostgresActivityRepository } from './activities/postgres-activity-repository.js';
import { CheckinService } from './checkins/checkin-service.js';
import { CleanupService } from './cleanup/cleanup-service.js';
import { PostgresCleanupRepository } from './cleanup/postgres-cleanup-repository.js';
import { PhotoService } from './checkins/photo-service.js';
import { PostgresCheckinRepository } from './checkins/postgres-checkin-repository.js';
import { AuthService } from './auth/auth-service.js';
import { PostgresSessionRepository } from './auth/postgres-session-repository.js';
import { PostgresUserRepository } from './auth/postgres-user-repository.js';
import { createWechatAuthProvider } from './auth/wechat.js';
import { MapService } from './maps/map-service.js';
import { PostgresMapRepository } from './maps/postgres-map-repository.js';
import { loadConfig } from './config.js';
import { createDbPool } from './db.js';
import { HistoryService } from './history/history-service.js';
import { PostgresHistoryRepository } from './history/postgres-history-repository.js';
import { PostgresIdempotencyRepository } from './idempotency/postgres-idempotency-repository.js';
import { MemberService } from './members/member-service.js';
import { PostgresMemberRepository } from './members/postgres-member-repository.js';
import { PlaceService } from './places/place-service.js';
import { PostgresPlaceRepository } from './places/postgres-place-repository.js';
import { createTencentPlaceSearch } from './places/tencent.js';
import { createPhotoStorage } from './storage/photo-storage.js';
import { PostgresTimelineRepository } from './timeline/postgres-timeline-repository.js';
import { TimelineService } from './timeline/timeline-service.js';
import { PostgresTripRepository } from './trips/postgres-trip-repository.js';
import { TripService } from './trips/trip-service.js';
import { PostgresTrashRepository } from './trash/postgres-trash-repository.js';
import { TrashService } from './trash/trash-service.js';
import { PostgresStatsRepository } from './stats/postgres-stats-repository.js';
import { StatsService } from './stats/stats-service.js';

const config = loadConfig();
const pool = createDbPool();
const users = new PostgresUserRepository(pool);
const sessions = new PostgresSessionRepository(pool);
const authService = new AuthService(users, sessions, createWechatAuthProvider(config), {
  accessTokenTtlSeconds: config.ACCESS_TOKEN_TTL_SECONDS,
  refreshTokenTtlSeconds: config.REFRESH_TOKEN_TTL_SECONDS,
});
const accountService = new AccountCancellationService(
  new PostgresAccountCancellationRepository(pool),
);
const tripService = new TripService(new PostgresTripRepository(pool));
const memberService = new MemberService(new PostgresMemberRepository(pool));
const activityService = new ActivityService(new PostgresActivityRepository(pool));
const placeService = new PlaceService(
  new PostgresPlaceRepository(pool),
  createTencentPlaceSearch(config),
);
const checkinRepository = new PostgresCheckinRepository(pool);
const idempotencyRepository = new PostgresIdempotencyRepository(pool);
const photoStorage = createPhotoStorage(config);
const checkinService = new CheckinService(checkinRepository, idempotencyRepository, photoStorage);
const photoService = new PhotoService(checkinRepository, idempotencyRepository, photoStorage);
const mapService = new MapService(new PostgresMapRepository(pool));
const historyService = new HistoryService(new PostgresHistoryRepository(pool));
const timelineService = new TimelineService(new PostgresTimelineRepository(pool), photoStorage);
const trashService = new TrashService(new PostgresTrashRepository(pool));
const statsService = new StatsService(new PostgresStatsRepository(pool));
const app = await buildApp(config, {
  authService,
  accountService,
  tripService,
  memberService,
  activityService,
  placeService,
  checkinService,
  photoService,
  mapService,
  historyService,
  timelineService,
  trashService,
  statsService,
});
const cleanupService = new CleanupService(new PostgresCleanupRepository(pool), photoStorage, {
  retryBaseSeconds: config.CLEANUP_RETRY_BASE_SECONDS,
  retryMaxSeconds: config.CLEANUP_RETRY_MAX_SECONDS,
  logger: app.log,
});

let isClosing = false;
let cleanupTimer: NodeJS.Timeout | undefined;
let cleanupInFlight: Promise<void> = Promise.resolve();

function runScheduledCleanup(): void {
  cleanupInFlight = cleanupService
    .run({
      trigger: 'scheduled',
      batchSize: config.CLEANUP_BATCH_SIZE,
      maxBatches: config.CLEANUP_MAX_BATCHES_PER_RUN,
    })
    .then(() => undefined)
    .catch(() => {
      app.log.error({ task: 'expired-content-cleanup' }, '到期清理任务未能完成');
    });
}

async function shutdown(signal: string): Promise<void> {
  if (isClosing) {
    return;
  }

  isClosing = true;
  app.log.info({ signal }, '正在关闭 ToTravel 后端服务');
  await app.close();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

app.addHook('onClose', async () => {
  if (cleanupTimer) clearInterval(cleanupTimer);
  await cleanupInFlight;
  photoStorage.destroy();
  await pool.end();
});

try {
  await pool.query('SELECT 1');
  app.log.info('PostgreSQL 连接验证通过');
  await app.listen({ host: config.HOST, port: config.PORT });
  if (config.CLEANUP_ENABLED) {
    runScheduledCleanup();
    cleanupTimer = setInterval(runScheduledCleanup, config.CLEANUP_INTERVAL_MS);
    cleanupTimer.unref();
  }
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exit(1);
}
