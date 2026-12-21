import { z } from 'zod';

export interface WechatCodeSession {
  openid: string;
  sessionKey: string;
  unionId?: string;
}

export interface WechatAuthProvider {
  exchangeCode(code: string): Promise<WechatCodeSession>;
}

export interface WechatAuthConfig {
  WECHAT_APP_ID?: string;
  WECHAT_APP_SECRET?: string;
  WECHAT_API_BASE_URL: string;
  WECHAT_TIMEOUT_MS: number;
}

export type WechatAuthErrorCode =
  | 'WECHAT_NOT_CONFIGURED'
  | 'INVALID_WECHAT_CODE'
  | 'WECHAT_LOGIN_REJECTED'
  | 'WECHAT_RATE_LIMITED'
  | 'WECHAT_UNAVAILABLE';

export class WechatAuthError extends Error {
  constructor(
    public readonly code: WechatAuthErrorCode,
    message: string,
    public readonly statusCode: number,
    public readonly retryable: boolean,
    public readonly providerCode?: number,
  ) {
    super(message);
    this.name = 'WechatAuthError';
  }
}

interface WechatAuthDependencies {
  fetchImpl?: typeof fetch;
}

const wechatResponseSchema = z.object({
  openid: z.string().min(1).optional(),
  session_key: z.string().min(1).optional(),
  unionid: z.string().min(1).optional(),
  errcode: z.number().int().optional(),
  errmsg: z.string().optional(),
});

function mapProviderError(errcode: number): WechatAuthError {
  switch (errcode) {
    case 40029:
      return new WechatAuthError(
        'INVALID_WECHAT_CODE',
        '微信登录凭证无效或已过期',
        401,
        false,
        errcode,
      );
    case 40226:
      return new WechatAuthError(
        'WECHAT_LOGIN_REJECTED',
        '微信已拦截本次登录',
        403,
        false,
        errcode,
      );
    case 45011:
      return new WechatAuthError(
        'WECHAT_RATE_LIMITED',
        '微信登录调用过于频繁，请稍后重试',
        429,
        true,
        errcode,
      );
    default:
      return new WechatAuthError(
        'WECHAT_UNAVAILABLE',
        '微信登录服务暂时不可用',
        503,
        errcode === -1,
        errcode,
      );
  }
}

export function createWechatAuthProvider(
  config: WechatAuthConfig,
  dependencies: WechatAuthDependencies = {},
): WechatAuthProvider {
  const fetchImpl = dependencies.fetchImpl ?? fetch;

  return {
    async exchangeCode(code: string): Promise<WechatCodeSession> {
      if (!config.WECHAT_APP_ID || !config.WECHAT_APP_SECRET) {
        throw new WechatAuthError(
          'WECHAT_NOT_CONFIGURED',
          '微信登录尚未配置 AppID 或 AppSecret',
          503,
          false,
        );
      }
      if (!code.trim()) {
        throw new WechatAuthError('INVALID_WECHAT_CODE', '微信登录凭证不能为空', 400, false);
      }

      const url = new URL(`${config.WECHAT_API_BASE_URL.replace(/\/$/, '')}/sns/jscode2session`);
      url.searchParams.set('appid', config.WECHAT_APP_ID);
      url.searchParams.set('secret', config.WECHAT_APP_SECRET);
      url.searchParams.set('js_code', code);
      url.searchParams.set('grant_type', 'authorization_code');

      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'GET',
          signal: AbortSignal.timeout(config.WECHAT_TIMEOUT_MS),
          headers: { accept: 'application/json' },
        });
      } catch {
        throw new WechatAuthError('WECHAT_UNAVAILABLE', '无法连接微信登录服务', 503, true);
      }

      if (response.status === 429) {
        throw new WechatAuthError(
          'WECHAT_RATE_LIMITED',
          '微信登录调用过于频繁，请稍后重试',
          429,
          true,
        );
      }
      if (!response.ok) {
        throw new WechatAuthError(
          'WECHAT_UNAVAILABLE',
          '微信登录服务返回异常',
          503,
          response.status >= 500,
        );
      }

      let payload: z.infer<typeof wechatResponseSchema>;
      try {
        payload = wechatResponseSchema.parse(await response.json());
      } catch {
        throw new WechatAuthError(
          'WECHAT_UNAVAILABLE',
          '微信登录服务返回了无法识别的数据',
          503,
          true,
        );
      }

      if (payload.errcode !== undefined && payload.errcode !== 0) {
        throw mapProviderError(payload.errcode);
      }
      if (!payload.openid || !payload.session_key) {
        throw new WechatAuthError(
          'WECHAT_UNAVAILABLE',
          '微信登录服务缺少必要的身份字段',
          503,
          true,
        );
      }

      return {
        openid: payload.openid,
        sessionKey: payload.session_key,
        ...(payload.unionid ? { unionId: payload.unionid } : {}),
      };
    },
  };
}
