import { createHash, randomBytes } from 'node:crypto';

import { AuthError } from './errors.js';
import type {
  AuthContext,
  AuthUser,
  ProfileInput,
  SessionRepository,
  SessionTokenMaterial,
  UserRepository,
} from './types.js';
import type { WechatAuthProvider } from './wechat.js';

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface LoginResult extends SessionTokens {
  user: AuthUser;
}

export interface AuthServiceOptions {
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  now?: () => Date;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class AuthService {
  private readonly now: () => Date;

  constructor(
    private readonly users: UserRepository,
    private readonly sessions: SessionRepository,
    private readonly wechat: WechatAuthProvider,
    private readonly options: AuthServiceOptions,
  ) {
    this.now = options.now ?? (() => new Date());
  }

  private issueMaterial(): SessionTokenMaterial & SessionTokens {
    const accessToken = randomBytes(32).toString('base64url');
    const refreshToken = randomBytes(48).toString('base64url');
    const issuedAt = this.now().getTime();
    return {
      accessToken,
      refreshToken,
      expiresIn: this.options.accessTokenTtlSeconds,
      accessTokenHash: hashToken(accessToken),
      refreshTokenHash: hashToken(refreshToken),
      accessExpiresAt: new Date(issuedAt + this.options.accessTokenTtlSeconds * 1000),
      refreshExpiresAt: new Date(issuedAt + this.options.refreshTokenTtlSeconds * 1000),
    };
  }

  async login(code: string, profile: ProfileInput): Promise<LoginResult> {
    const identity = await this.wechat.exchangeCode(code);
    const user = await this.users.findOrCreateWechatUser({
      openid: identity.openid,
      ...profile,
    });
    const issued = this.issueMaterial();
    await this.sessions.createSession(user.id, issued);
    return {
      user,
      accessToken: issued.accessToken,
      refreshToken: issued.refreshToken,
      expiresIn: issued.expiresIn,
    };
  }

  async refresh(refreshToken: string): Promise<SessionTokens> {
    if (!refreshToken.trim()) {
      throw new AuthError('INVALID_REQUEST', 'refreshToken 不能为空', 400);
    }
    const issued = this.issueMaterial();
    const result = await this.sessions.rotateSession(hashToken(refreshToken), issued);
    switch (result.status) {
      case 'rotated':
        return {
          accessToken: issued.accessToken,
          refreshToken: issued.refreshToken,
          expiresIn: issued.expiresIn,
        };
      case 'expired':
        throw new AuthError('SESSION_EXPIRED', '登录状态已过期，请重新登录', 401);
      case 'reused':
        throw new AuthError('UNAUTHORIZED', '检测到登录凭据重用，已撤销相关会话', 401);
      default:
        throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
    }
  }

  async authenticate(accessToken: string): Promise<AuthContext> {
    const context = await this.sessions.findByAccessToken(hashToken(accessToken));
    if (!context) {
      throw new AuthError('UNAUTHORIZED', '登录凭据无效', 401);
    }
    return context;
  }

  async logout(context: AuthContext): Promise<void> {
    await this.sessions.revokeFamily(context.familyId);
  }

  async getProfile(context: AuthContext): Promise<AuthUser> {
    return this.users.findActiveUserById(context.user.id);
  }

  async updateProfile(context: AuthContext, input: ProfileInput): Promise<AuthUser> {
    return this.users.updateProfile(context.user.id, input);
  }
}
