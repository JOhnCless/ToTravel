import type { PoolClient } from 'pg';

import { AuthError } from './errors.js';
import type { UserStatus } from './types.js';

export async function lockActiveUser(client: PoolClient, userId: string): Promise<void> {
  const result = await client.query<{ status: UserStatus }>(
    'SELECT status FROM users WHERE id = $1 FOR UPDATE',
    [userId],
  );
  const user = result.rows[0];
  if (!user) throw new AuthError('UNAUTHORIZED', '用户不存在或登录已失效', 401);
  if (user.status !== 'active') {
    throw new AuthError('ACCOUNT_CANCELLED', '账号已注销，不能继续访问', 403);
  }
}
