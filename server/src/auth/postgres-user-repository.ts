import type { Pool, PoolClient } from 'pg';

import { AuthError } from './errors.js';
import type {
  AuthUser,
  ProfileInput,
  UserRepository,
  UserStatus,
  WechatIdentityInput,
} from './types.js';

interface UserRow {
  id: string;
  nickname: string;
  avatar_url: string | null;
  status: UserStatus;
  created_at: Date | string;
  updated_at: Date | string;
}

function isoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toAuthUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    nickname: row.nickname,
    avatarUrl: row.avatar_url,
    status: row.status,
    createdAt: isoString(row.created_at),
    updatedAt: isoString(row.updated_at),
  };
}

function assertActive(user: AuthUser): AuthUser {
  if (user.status !== 'active') {
    throw new AuthError('ACCOUNT_CANCELLED', '账号已注销，不能继续登录或访问', 403);
  }
  return user;
}

async function inTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export class PostgresUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {}

  async findOrCreateWechatUser(input: WechatIdentityInput): Promise<AuthUser> {
    if (!input.openid.trim()) {
      throw new AuthError('INVALID_REQUEST', '微信身份标识不能为空', 400);
    }

    return inTransaction(this.pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `wechat:${input.openid}`,
      ]);
      const existing = await client.query<UserRow>(
        `SELECT u.id, u.nickname, u.avatar_url, u.status, u.created_at, u.updated_at
         FROM auth_identities ai
         JOIN users u ON u.id = ai.user_id
         WHERE ai.provider = 'wechat' AND ai.provider_subject = $1`,
        [input.openid],
      );

      if (existing.rows[0]) {
        const user = assertActive(toAuthUser(existing.rows[0]));
        if (input.nickname !== undefined || input.avatarUrl !== undefined) {
          const updated = await client.query<UserRow>(
            `UPDATE users
             SET nickname = COALESCE($2, nickname),
                 avatar_url = COALESCE($3, avatar_url),
                 updated_at = now()
             WHERE id = $1 AND status = 'active'
             RETURNING id, nickname, avatar_url, status, created_at, updated_at`,
            [user.id, input.nickname ?? null, input.avatarUrl ?? null],
          );
          if (!updated.rows[0]) {
            throw new AuthError('ACCOUNT_CANCELLED', '账号已注销，不能继续登录', 403);
          }
          return toAuthUser(updated.rows[0]);
        }
        return user;
      }

      const created = await client.query<UserRow>(
        `INSERT INTO users (nickname, avatar_url)
         VALUES ($1, $2)
         RETURNING id, nickname, avatar_url, status, created_at, updated_at`,
        [input.nickname?.trim() || '旅行者', input.avatarUrl ?? null],
      );
      const user = created.rows[0];
      await client.query(
        `INSERT INTO auth_identities (user_id, provider, provider_subject)
         VALUES ($1, 'wechat', $2)`,
        [user.id, input.openid],
      );
      return toAuthUser(user);
    });
  }

  async findActiveUserById(userId: string): Promise<AuthUser> {
    const result = await this.pool.query<UserRow>(
      `SELECT id, nickname, avatar_url, status, created_at, updated_at
       FROM users WHERE id = $1`,
      [userId],
    );
    if (!result.rows[0]) {
      throw new AuthError('UNAUTHORIZED', '用户不存在或登录已失效', 401);
    }
    return assertActive(toAuthUser(result.rows[0]));
  }

  async updateProfile(userId: string, input: ProfileInput): Promise<AuthUser> {
    const result = await this.pool.query<UserRow>(
      `UPDATE users
       SET nickname = COALESCE($2, nickname),
           avatar_url = COALESCE($3, avatar_url),
           updated_at = now()
       WHERE id = $1 AND status = 'active'
       RETURNING id, nickname, avatar_url, status, created_at, updated_at`,
      [userId, input.nickname ?? null, input.avatarUrl ?? null],
    );
    if (!result.rows[0]) {
      return this.findActiveUserById(userId);
    }
    return toAuthUser(result.rows[0]);
  }
}
