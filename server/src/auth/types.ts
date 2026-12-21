export type UserStatus = 'active' | 'cancelled';

export interface AuthUser {
  id: string;
  nickname: string;
  avatarUrl: string | null;
  status: UserStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ProfileInput {
  nickname?: string;
  avatarUrl?: string;
}

export interface WechatIdentityInput extends ProfileInput {
  openid: string;
}

export interface UserRepository {
  findOrCreateWechatUser(input: WechatIdentityInput): Promise<AuthUser>;
  findActiveUserById(userId: string): Promise<AuthUser>;
  updateProfile(userId: string, input: ProfileInput): Promise<AuthUser>;
}

export interface SessionTokenMaterial {
  accessTokenHash: string;
  refreshTokenHash: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
}

export interface SessionReference {
  id: string;
  familyId: string;
}

export interface AuthContext {
  sessionId: string;
  familyId: string;
  user: AuthUser;
}

export type RotateSessionResult =
  { status: 'rotated' } | { status: 'unauthorized' | 'expired' | 'reused' };

export interface SessionRepository {
  createSession(userId: string, material: SessionTokenMaterial): Promise<SessionReference>;
  rotateSession(
    refreshTokenHash: string,
    material: SessionTokenMaterial,
  ): Promise<RotateSessionResult>;
  findByAccessToken(accessTokenHash: string): Promise<AuthContext | null>;
  revokeFamily(familyId: string): Promise<void>;
}
