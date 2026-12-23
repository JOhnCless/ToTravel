import type { Pool, PoolClient } from 'pg';

import { AuthError } from '../auth/errors.js';
import { DomainError } from '../errors.js';
import type {
  AccountCancellationRepository,
  CancellationOwnedTrip,
  CancellationPreflight,
} from './types.js';

interface OwnedTripRow {
  trip_id: string;
  name: string;
  active_member_count: number;
}

interface CheckinRow {
  id: string;
  trip_id: string;
  status: 'draft' | 'published';
  version: number;
}

interface MembershipRow {
  id: string;
  trip_id: string;
  role: 'owner' | 'member';
}

interface InvitationRow {
  id: string;
  trip_id: string;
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

async function lockActiveUser(client: PoolClient, userId: string): Promise<void> {
  const result = await client.query<{ status: 'active' | 'cancelled' }>(
    'SELECT status FROM users WHERE id = $1 FOR UPDATE',
    [userId],
  );
  if (!result.rows[0]) throw new AuthError('UNAUTHORIZED', '用户不存在或登录已失效', 401);
  if (result.rows[0].status !== 'active') {
    throw new AuthError('ACCOUNT_CANCELLED', '账号已注销，不能继续访问', 403);
  }
}

async function audit(
  client: PoolClient,
  input: {
    tripId: string | null;
    actorId: string;
    action: string;
    objectType: 'account' | 'membership' | 'invitation' | 'checkin';
    objectId: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown>;
    requestId: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events (
       trip_id, actor_user_id, actor_display, action, object_type, object_id,
       before, after, request_id
     )
     SELECT $1, $2, jsonb_build_object('nickname', u.nickname, 'avatarUrl', u.avatar_url),
            $3, $4, $5, $6::jsonb, $7::jsonb, $8
     FROM users u WHERE u.id = $2`,
    [
      input.tripId,
      input.actorId,
      input.action,
      input.objectType,
      input.objectId,
      input.before ? JSON.stringify(input.before) : null,
      JSON.stringify(input.after),
      input.requestId,
    ],
  );
}

export class PostgresAccountCancellationRepository implements AccountCancellationRepository {
  constructor(private readonly pool: Pool) {}

  async getCancellationPreflight(userId: string): Promise<CancellationPreflight> {
    const user = await this.pool.query<{ status: 'active' | 'cancelled' }>(
      'SELECT status FROM users WHERE id = $1',
      [userId],
    );
    if (!user.rows[0]) throw new AuthError('UNAUTHORIZED', '用户不存在或登录已失效', 401);
    if (user.rows[0].status !== 'active') {
      throw new AuthError('ACCOUNT_CANCELLED', '账号已注销，不能继续访问', 403);
    }
    const result = await this.pool.query<OwnedTripRow>(
      `SELECT t.id AS trip_id, t.name, count(active_members.id)::int AS active_member_count
       FROM trips t
       JOIN memberships owner ON owner.trip_id = t.id
         AND owner.user_id = $1 AND owner.active AND owner.role = 'owner'
       LEFT JOIN memberships active_members ON active_members.trip_id = t.id
         AND active_members.active
       WHERE t.deleted_at IS NULL
       GROUP BY t.id, t.name
       ORDER BY t.id`,
      [userId],
    );
    const ownedTrips: CancellationOwnedTrip[] = result.rows.map((row) => ({
      tripId: row.trip_id,
      name: row.name,
      activeMemberCount: row.active_member_count,
      requiredAction: row.active_member_count > 1 ? 'transfer' : 'delete',
    }));
    return { canCancel: ownedTrips.length === 0, ownedTrips };
  }

  async cancelAccount(userId: string, requestId: string): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      await lockActiveUser(client, userId);

      const owned = await client.query<{ id: string }>(
        `SELECT t.id
         FROM trips t
         JOIN memberships m ON m.trip_id = t.id
         WHERE m.user_id = $1 AND m.active AND m.role = 'owner' AND t.deleted_at IS NULL
         ORDER BY t.id
         FOR UPDATE OF t`,
        [userId],
      );
      if (owned.rows.length > 0) {
        throw new DomainError('OWNER_TRANSFER_REQUIRED', '请先转让或删除全部自有旅行', 409);
      }

      await client.query(
        `SELECT t.id
         FROM trips t
         WHERE t.deleted_at IS NULL AND (
           EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = $1 AND m.active)
           OR EXISTS (
             SELECT 1 FROM checkins c
             WHERE c.trip_id = t.id AND c.created_by = $1 AND c.deleted_at IS NULL
           )
         )
         ORDER BY t.id
         FOR UPDATE OF t`,
        [userId],
      );

      const ownershipRecheck = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count
         FROM trips t
         JOIN memberships m ON m.trip_id = t.id
         WHERE m.user_id = $1 AND m.active AND m.role = 'owner' AND t.deleted_at IS NULL`,
        [userId],
      );
      if (ownershipRecheck.rows[0].count > 0) {
        throw new DomainError('OWNER_TRANSFER_REQUIRED', '旅行所有权已变化，请重新预检', 409);
      }

      const checkins = await client.query<CheckinRow>(
        `SELECT id, trip_id, status::text AS status, version
         FROM checkins
         WHERE created_by = $1 AND deleted_at IS NULL
         ORDER BY id
         FOR UPDATE`,
        [userId],
      );
      const checkinIds = checkins.rows.map((row) => row.id);
      await client.query(
        `UPDATE checkins
         SET deleted_at = now(), deleted_by = $1, purge_after = now() + interval '30 days',
             deleted_with_trip_at = NULL, version = version + 1,
             updated_at = now(), updated_by = $1
         WHERE created_by = $1 AND deleted_at IS NULL`,
        [userId],
      );
      await client.query(
        `UPDATE checkin_photos p
         SET deleted_at = c.deleted_at, deleted_by = $1, purge_after = c.purge_after,
             deleted_with_checkin_at = c.deleted_at, updated_at = now()
         FROM checkins c
         WHERE c.id = p.checkin_id AND c.id = ANY($2::uuid[]) AND p.deleted_at IS NULL`,
        [userId, checkinIds],
      );
      for (const checkin of checkins.rows) {
        await audit(client, {
          tripId: checkin.trip_id,
          actorId: userId,
          action: 'delete',
          objectType: 'checkin',
          objectId: checkin.id,
          before: { status: checkin.status, version: checkin.version },
          after: { status: checkin.status, deleted: true, version: checkin.version + 1 },
          requestId,
        });
      }

      const memberships = await client.query<MembershipRow>(
        `SELECT id, trip_id, role::text AS role
         FROM memberships WHERE user_id = $1 AND active
         ORDER BY trip_id, id
         FOR UPDATE`,
        [userId],
      );
      await client.query(
        `UPDATE memberships
         SET active = false, left_at = now(), left_by = $1
         WHERE user_id = $1 AND active`,
        [userId],
      );
      for (const membership of memberships.rows) {
        await audit(client, {
          tripId: membership.trip_id,
          actorId: userId,
          action: 'account_cancel',
          objectType: 'membership',
          objectId: membership.id,
          before: { role: membership.role, active: true },
          after: { role: membership.role, active: false },
          requestId,
        });
      }

      const invitations = await client.query<InvitationRow>(
        `SELECT id, trip_id FROM invitations
         WHERE applicant_user_id = $1 AND status = 'pending'
         ORDER BY id FOR UPDATE`,
        [userId],
      );
      await client.query(
        `UPDATE invitations
         SET status = 'revoked', responded_by = $1, responded_at = now()
         WHERE applicant_user_id = $1 AND status = 'pending'`,
        [userId],
      );
      for (const invitation of invitations.rows) {
        await audit(client, {
          tripId: invitation.trip_id,
          actorId: userId,
          action: 'account_cancel',
          objectType: 'invitation',
          objectId: invitation.id,
          before: { status: 'pending' },
          after: { status: 'revoked' },
          requestId,
        });
      }

      const cancelled = await client.query(
        `UPDATE users
         SET status = 'cancelled', cancelled_at = now(), nickname = '已注销用户',
             avatar_url = NULL, updated_at = now()
         WHERE id = $1 AND status = 'active'
         RETURNING id`,
        [userId],
      );
      if (cancelled.rowCount !== 1) {
        throw new AuthError('ACCOUNT_CANCELLED', '账号已注销，不能继续访问', 403);
      }
      await client.query(
        'UPDATE sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE user_id = $1',
        [userId],
      );
      await client.query(
        `UPDATE audit_events
         SET actor_display = jsonb_build_object('nickname', '已注销用户', 'avatarUrl', NULL)
         WHERE actor_user_id = $1`,
        [userId],
      );
      await audit(client, {
        tripId: null,
        actorId: userId,
        action: 'cancel',
        objectType: 'account',
        objectId: userId,
        before: { status: 'active' },
        after: { status: 'cancelled' },
        requestId,
      });
    });
  }
}
