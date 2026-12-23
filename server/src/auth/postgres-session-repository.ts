import type { Pool, PoolClient } from 'pg';

import { AuthError } from './errors.js';
import type { UserStatus } from './types.js';
import type {
  AuthContext,
  RotateSessionResult,
  SessionRepository,
  SessionTokenMaterial,
} from './types.js';

interface SessionUserRow {
  id: string;
  family_id: string;
  user_id: string;
  expires_at: Date | string;
  revoked_at: Date | string | null;
  access_expires_at: Date | string | null;
  nickname: string;
  avatar_url: string | null;
  status: UserStatus;
  created_at: Date | string;
  updated_at: Date | string;
}

function date(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function toContext(row: SessionUserRow): AuthContext {
  return {
    sessionId: row.id,
    familyId: row.family_id,
    user: {
      id: row.user_id,
      nickname: row.nickname,
      avatarUrl: row.avatar_url,
      status: row.status,
      createdAt: date(row.created_at).toISOString(),
      updatedAt: date(row.updated_at).toISOString(),
    },
  };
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

export class PostgresSessionRepository implements SessionRepository {
  constructor(private readonly pool: Pool) {}

  async createSession(userId: string, material: SessionTokenMaterial) {
    return inTransaction(this.pool, async (client) => {
      const user = await client.query<{ status: UserStatus }>(
        'SELECT status FROM users WHERE id = $1 FOR UPDATE',
        [userId],
      );
      if (!user.rows[0]) throw new AuthError('UNAUTHORIZED', '用户不存在或登录已失效', 401);
      if (user.rows[0].status !== 'active') {
        throw new AuthError('ACCOUNT_CANCELLED', '账号已注销，不能继续登录', 403);
      }
      const result = await client.query<{ id: string; family_id: string }>(
        `INSERT INTO sessions (
           user_id, refresh_token_hash, expires_at, access_token_hash, access_expires_at
         ) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, family_id`,
        [
          userId,
          material.refreshTokenHash,
          material.refreshExpiresAt,
          material.accessTokenHash,
          material.accessExpiresAt,
        ],
      );
      return { id: result.rows[0].id, familyId: result.rows[0].family_id };
    });
  }

  async rotateSession(
    refreshTokenHash: string,
    material: SessionTokenMaterial,
  ): Promise<RotateSessionResult> {
    return inTransaction(this.pool, async (client) => {
      const current = await client.query<SessionUserRow>(
        `SELECT s.id, s.family_id, s.user_id, s.expires_at, s.revoked_at,
                s.access_expires_at, u.nickname, u.avatar_url, u.status,
                u.created_at, u.updated_at
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.refresh_token_hash = $1
         FOR UPDATE OF s`,
        [refreshTokenHash],
      );
      const session = current.rows[0];
      if (!session) {
        return { status: 'unauthorized' };
      }
      if (session.revoked_at) {
        await client.query(
          `UPDATE sessions SET revoked_at = COALESCE(revoked_at, now())
           WHERE family_id = $1`,
          [session.family_id],
        );
        return { status: 'reused' };
      }
      if (date(session.expires_at).getTime() <= Date.now()) {
        return { status: 'expired' };
      }
      if (session.status !== 'active') {
        return { status: 'unauthorized' };
      }

      await client.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [session.id]);
      const rotated = await client.query<{ id: string }>(
        `INSERT INTO sessions (
           user_id, family_id, refresh_token_hash, expires_at,
           access_token_hash, access_expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [
          session.user_id,
          session.family_id,
          material.refreshTokenHash,
          material.refreshExpiresAt,
          material.accessTokenHash,
          material.accessExpiresAt,
        ],
      );
      await client.query('UPDATE sessions SET replaced_by_session_id = $2 WHERE id = $1', [
        session.id,
        rotated.rows[0].id,
      ]);
      return { status: 'rotated' };
    });
  }

  async findByAccessToken(accessTokenHash: string): Promise<AuthContext | null> {
    const result = await this.pool.query<SessionUserRow>(
      `SELECT s.id, s.family_id, s.user_id, s.expires_at, s.revoked_at,
              s.access_expires_at, u.nickname, u.avatar_url, u.status,
              u.created_at, u.updated_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.access_token_hash = $1`,
      [accessTokenHash],
    );
    const session = result.rows[0];
    if (!session) {
      return null;
    }
    if (session.status !== 'active') {
      throw new AuthError('ACCOUNT_CANCELLED', '账号已注销，不能继续访问', 403);
    }
    if (
      session.revoked_at ||
      !session.access_expires_at ||
      date(session.access_expires_at).getTime() <= Date.now()
    ) {
      throw new AuthError('SESSION_EXPIRED', '登录状态已过期，请重新登录', 401);
    }
    return toContext(session);
  }

  async revokeFamily(familyId: string): Promise<void> {
    await this.pool.query(
      'UPDATE sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE family_id = $1',
      [familyId],
    );
  }
}
