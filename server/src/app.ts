import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';

import { registerAccountRoutes, type AccountRoutesService } from './accounts/account-routes.js';
import { AuthError } from './auth/errors.js';
import {
  registerAuthRoutes,
  type Authenticator,
  type AuthRoutesService,
} from './auth/auth-routes.js';
import { WechatAuthError } from './auth/wechat.js';
import { registerCheckinRoutes, type CheckinRoutesService } from './checkins/checkin-routes.js';
import { registerPhotoRoutes, type PhotoRoutesService } from './checkins/photo-routes.js';
import {
  registerActivityRoutes,
  type ActivityRoutesService,
} from './activities/activity-routes.js';
import { registerMapRoutes } from './maps/map-routes.js';
import type { MapService } from './maps/map-service.js';
import type { AppConfig } from './config.js';
import { DomainError } from './errors.js';
import { registerHistoryRoutes, type HistoryRoutesService } from './history/history-routes.js';
import { registerMemberRoutes, type MemberRoutesService } from './members/member-routes.js';
import { registerPlaceRoutes, type PlaceRoutesService } from './places/place-routes.js';
import { TripValidationError } from './trips/domain.js';
import { registerTripRoutes, type TripRoutesService } from './trips/trip-routes.js';
import { TripError } from './trips/types.js';
import { registerTimelineRoutes, type TimelineRoutesService } from './timeline/timeline-routes.js';
import { registerTrashRoutes, type TrashRoutesService } from './trash/trash-routes.js';
import { registerStatsRoutes, type StatsRoutesService } from './stats/stats-routes.js';

export interface AppDependencies {
  authService?: AuthRoutesService;
  accountService?: AccountRoutesService;
  authenticator?: Authenticator;
  tripService?: TripRoutesService;
  memberService?: MemberRoutesService;
  activityService?: ActivityRoutesService;
  placeService?: PlaceRoutesService;
  checkinService?: CheckinRoutesService;
  photoService?: PhotoRoutesService;
  mapService?: Pick<MapService, 'getTripMap'>;
  historyService?: HistoryRoutesService;
  timelineService?: TimelineRoutesService;
  trashService?: TrashRoutesService;
  statsService?: StatsRoutesService;
}

function errorBody(
  code: string,
  message: string,
  requestId: unknown,
  details: Record<string, unknown> = {},
) {
  return {
    error: {
      code,
      message,
      requestId,
      ...details,
    },
  };
}

export async function buildApp(
  config: AppConfig,
  dependencies: AppDependencies = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.NODE_ENV === 'test' ? 'silent' : 'info',
    },
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send(errorBody('NOT_FOUND', '接口不存在', request.id));
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof AuthError) {
      if (error.statusCode >= 500) {
        request.log.error(error);
      }
      return reply.code(error.statusCode).send(errorBody(error.code, error.message, request.id));
    }

    if (error instanceof DomainError) {
      if (error.statusCode >= 500) {
        request.log.error(error);
      }
      return reply
        .code(error.statusCode)
        .send(
          errorBody(
            error.code,
            error.message,
            request.id,
            error.current ? { current: error.current } : {},
          ),
        );
    }

    if (error instanceof TripError) {
      return reply
        .code(error.statusCode)
        .send(
          errorBody(
            error.code,
            error.message,
            request.id,
            error.current ? { current: error.current } : {},
          ),
        );
    }

    if (error instanceof TripValidationError) {
      return reply.code(400).send(errorBody('INVALID_REQUEST', error.message, request.id));
    }

    if (error instanceof WechatAuthError) {
      if (error.statusCode >= 500) {
        request.log.error(error);
      }
      const code =
        error.code === 'WECHAT_RATE_LIMITED'
          ? 'RATE_LIMITED'
          : error.code === 'WECHAT_LOGIN_REJECTED'
            ? 'FORBIDDEN'
            : error.code === 'INVALID_WECHAT_CODE'
              ? 'UNAUTHORIZED'
              : 'DEPENDENCY_UNAVAILABLE';
      return reply.code(error.statusCode).send(errorBody(code, error.message, request.id));
    }

    const statusCode = error.statusCode ?? 500;

    if (statusCode >= 500) {
      request.log.error(error);
    }

    if (statusCode === 400) {
      return reply.code(400).send(errorBody('INVALID_REQUEST', error.message, request.id));
    }

    return reply
      .code(statusCode)
      .send(
        errorBody(
          statusCode >= 500
            ? 'INTERNAL_ERROR'
            : statusCode === 404
              ? 'NOT_FOUND'
              : 'REQUEST_FAILED',
          statusCode >= 500 ? '服务器内部错误' : error.message,
          request.id,
        ),
      );
  });

  app.get('/health', async () => {
    return {
      status: 'ok',
      service: 'totravel-server',
      time: new Date().toISOString(),
    };
  });

  if (dependencies.authService) {
    registerAuthRoutes(app, dependencies.authService);
  }
  if (dependencies.accountService) {
    const authenticator = dependencies.authenticator ?? dependencies.authService;
    if (!authenticator) throw new Error('账号注销接口必须配置鉴权服务');
    registerAccountRoutes(app, authenticator, dependencies.accountService);
  }
  if (dependencies.tripService) {
    const authenticator = dependencies.authenticator ?? dependencies.authService;
    if (!authenticator) {
      throw new Error('旅行接口必须配置鉴权服务');
    }
    registerTripRoutes(app, authenticator, dependencies.tripService);
  }
  if (dependencies.memberService) {
    const authenticator = dependencies.authenticator ?? dependencies.authService;
    if (!authenticator) {
      throw new Error('成员接口必须配置鉴权服务');
    }
    registerMemberRoutes(app, authenticator, dependencies.memberService);
  }
  if (dependencies.activityService) {
    const authenticator = dependencies.authenticator ?? dependencies.authService;
    if (!authenticator) {
      throw new Error('活动接口必须配置鉴权服务');
    }
    registerActivityRoutes(app, authenticator, dependencies.activityService);
  }
  if (dependencies.placeService) {
    const authenticator = dependencies.authenticator ?? dependencies.authService;
    if (!authenticator) {
      throw new Error('地点接口必须配置鉴权服务');
    }
    registerPlaceRoutes(app, authenticator, dependencies.placeService);
  }
  if (dependencies.checkinService) {
    const authenticator = dependencies.authenticator ?? dependencies.authService;
    if (!authenticator) {
      throw new Error('打卡接口必须配置鉴权服务');
    }
    registerCheckinRoutes(app, authenticator, dependencies.checkinService);
  }
  if (dependencies.mapService) {
    const authenticator = dependencies.authenticator ?? dependencies.authService;
    if (!authenticator) throw new Error('地图接口必须配置鉴权服务');
    registerMapRoutes(app, authenticator, dependencies.mapService);
  }
  if (dependencies.photoService) {
    const authenticator = dependencies.authenticator ?? dependencies.authService;
    if (!authenticator) {
      throw new Error('照片接口必须配置鉴权服务');
    }
    registerPhotoRoutes(app, authenticator, dependencies.photoService);
  }
  if (dependencies.historyService) {
    const authenticator = dependencies.authenticator ?? dependencies.authService;
    if (!authenticator) {
      throw new Error('历史接口必须配置鉴权服务');
    }
    registerHistoryRoutes(app, authenticator, dependencies.historyService);
  }
  if (dependencies.timelineService) {
    const authenticator = dependencies.authenticator ?? dependencies.authService;
    if (!authenticator) {
      throw new Error('时间线接口必须配置鉴权服务');
    }
    registerTimelineRoutes(app, authenticator, dependencies.timelineService);
  }
  if (dependencies.trashService) {
    const authenticator = dependencies.authenticator ?? dependencies.authService;
    if (!authenticator) {
      throw new Error('回收站接口必须配置鉴权服务');
    }
    registerTrashRoutes(app, authenticator, dependencies.trashService);
  }
  if (dependencies.statsService) {
    const authenticator = dependencies.authenticator ?? dependencies.authService;
    if (!authenticator) {
      throw new Error('统计接口必须配置鉴权服务');
    }
    registerStatsRoutes(app, authenticator, dependencies.statsService);
  }

  return app;
}
