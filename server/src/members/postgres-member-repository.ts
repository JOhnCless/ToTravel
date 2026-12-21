import type { Pool, PoolClient } from 'pg';

import { DomainError } from '../errors.js';
import type { InvitationRecord, MemberRepository, PendingInvitation, TripMember } from './types.js';

interface InvitationRow {
  id: string;
  trip_id: string;
  applicant_user_id: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'revoked' | 'expired';
  expires_at: Date | string;
  role?: 'owner' | 'member';
}

interface PendingRow {
  id: string;
  applicant_id: string;
  nickname: string;
  avatar_url: string | null;
  created_at: Date | string;
  expires_at: Date | string;
}

interface MemberRow {
  id: string;
  user_id: string;
  role: 'owner' | 'member';
  nickname: string;
  avatar_url: string | null;
  joined_at: Date | string;
  active: boolean;
}

function isoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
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

async function lockOwnedTrip(client: PoolClient, ownerId: string, tripId: string): Promise<void> {
  const result = await client.query<{ role: 'owner' | 'member' }>(
    `SELECT m.role
     FROM trips t
     JOIN memberships m ON m.trip_id = t.id AND m.active
     WHERE t.id = $1 AND t.deleted_at IS NULL AND m.user_id = $2
     FOR UPDATE OF t`,
    [tripId, ownerId],
  );
  const membership = result.rows[0];
  if (!membership) {
    throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);
  }
  if (membership.role !== 'owner') {
    throw new DomainError('FORBIDDEN', '只有旅行所有者可以管理成员与邀请', 403);
  }
}

async function assertMemberCapacity(client: PoolClient, tripId: string): Promise<void> {
  const count = await client.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM memberships WHERE trip_id = $1 AND active`,
    [tripId],
  );
  if (count.rows[0].count >= 6) {
    throw new DomainError('TRIP_MEMBER_LIMIT', '旅行成员已达到 6 人上限', 409);
  }
}

async function audit(
  client: PoolClient,
  input: {
    tripId: string;
    actorId: string;
    action: string;
    objectType: 'invitation' | 'membership';
    objectId: string;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    requestId: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events (
       trip_id, actor_user_id, actor_display, action, object_type, object_id,
       before, after, request_id
     )
     SELECT $1, $2,
            jsonb_build_object('nickname', u.nickname, 'avatarUrl', u.avatar_url),
            $3, $4, $5, $6::jsonb, $7::jsonb, $8
     FROM users u WHERE u.id = $2`,
    [
      input.tripId,
      input.actorId,
      input.action,
      input.objectType,
      input.objectId,
      input.before ? JSON.stringify(input.before) : null,
      input.after ? JSON.stringify(input.after) : null,
      input.requestId,
    ],
  );
}

export class PostgresMemberRepository implements MemberRepository {
  constructor(private readonly pool: Pool) {}

  async createInvitation(
    ownerId: string,
    tripId: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<InvitationRecord> {
    return inTransaction(this.pool, async (client) => {
      await lockOwnedTrip(client, ownerId, tripId);
      await assertMemberCapacity(client, tripId);
      const result = await client.query<InvitationRecord>(
        `INSERT INTO invitations (trip_id, token_hash, inviter_user_id, expires_at)
         VALUES ($1, $2, $3, $4)
         RETURNING id, expires_at AS "expiresAt"`,
        [tripId, tokenHash, ownerId, expiresAt],
      );
      return result.rows[0];
    });
  }

  async applyForInvitation(
    userId: string,
    tokenHash: string,
  ): Promise<InvitationRecord & { reused: boolean }> {
    return inTransaction(this.pool, async (client) => {
      const result = await client.query<InvitationRow>(
        `SELECT id, trip_id, applicant_user_id, status::text AS status, expires_at
         FROM invitations WHERE token_hash = $1 FOR UPDATE`,
        [tokenHash],
      );
      const invitation = result.rows[0];
      if (!invitation) {
        throw new DomainError('NOT_FOUND', '邀请不存在', 404);
      }
      if (
        invitation.status === 'expired' ||
        new Date(invitation.expires_at).getTime() <= Date.now()
      ) {
        throw new DomainError('INVITATION_EXPIRED', '邀请已过期', 409);
      }
      if (invitation.status !== 'pending') {
        throw new DomainError('INVITATION_USED', '邀请已使用或不可用', 409);
      }
      if (invitation.applicant_user_id && invitation.applicant_user_id !== userId) {
        throw new DomainError('INVITATION_USED', '邀请已被其他申请者使用', 409);
      }
      const existingMember = await client.query(
        `SELECT 1 FROM memberships WHERE trip_id = $1 AND user_id = $2 AND active`,
        [invitation.trip_id, userId],
      );
      if (existingMember.rowCount) {
        throw new DomainError('ALREADY_MEMBER', '你已经是该旅行成员', 409);
      }
      if (invitation.applicant_user_id === userId) {
        return {
          id: invitation.id,
          expiresAt: invitation.expires_at,
          reused: true,
        };
      }
      const applied = await client.query<InvitationRecord>(
        `UPDATE invitations SET applicant_user_id = $2
         WHERE id = $1 AND status = 'pending' AND applicant_user_id IS NULL
         RETURNING id, expires_at AS "expiresAt"`,
        [invitation.id, userId],
      );
      if (!applied.rows[0]) {
        throw new DomainError('INVITATION_USED', '邀请已被使用', 409);
      }
      return { ...applied.rows[0], reused: false };
    });
  }

  async listPendingInvitations(ownerId: string, tripId: string): Promise<PendingInvitation[]> {
    const access = await this.pool.query<{ role: 'owner' | 'member' }>(
      `SELECT m.role FROM trips t
       JOIN memberships m ON m.trip_id = t.id AND m.active
       WHERE t.id = $1 AND t.deleted_at IS NULL AND m.user_id = $2`,
      [tripId, ownerId],
    );
    if (!access.rows[0]) {
      throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);
    }
    if (access.rows[0].role !== 'owner') {
      throw new DomainError('FORBIDDEN', '只有旅行所有者可以查看申请', 403);
    }
    const result = await this.pool.query<PendingRow>(
      `SELECT i.id, u.id AS applicant_id, u.nickname, u.avatar_url,
              i.created_at, i.expires_at
       FROM invitations i
       JOIN users u ON u.id = i.applicant_user_id AND u.status = 'active'
       WHERE i.trip_id = $1 AND i.status = 'pending'
         AND i.applicant_user_id IS NOT NULL AND i.expires_at > now()
       ORDER BY i.created_at ASC, i.id ASC`,
      [tripId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      status: 'pending',
      applicant: { id: row.applicant_id, nickname: row.nickname, avatarUrl: row.avatar_url },
      createdAt: isoString(row.created_at),
      expiresAt: isoString(row.expires_at),
    }));
  }

  async respondToInvitation(
    ownerId: string,
    invitationId: string,
    decision: 'approved' | 'rejected',
    requestId: string,
  ): Promise<{ id: string; status: 'approved' | 'rejected' }> {
    return inTransaction(this.pool, async (client) => {
      const result = await client.query<InvitationRow & { role: 'owner' | 'member' }>(
        `SELECT i.id, i.trip_id, i.applicant_user_id, i.status::text AS status,
                i.expires_at, m.role
         FROM invitations i
         JOIN trips t ON t.id = i.trip_id AND t.deleted_at IS NULL
         JOIN memberships m ON m.trip_id = t.id AND m.user_id = $2 AND m.active
         WHERE i.id = $1
         FOR UPDATE OF i, t`,
        [invitationId, ownerId],
      );
      const invitation = result.rows[0];
      if (!invitation) {
        throw new DomainError('NOT_FOUND', '申请不存在或不可见', 404);
      }
      if (invitation.role !== 'owner') {
        throw new DomainError('FORBIDDEN', '只有旅行所有者可以审批申请', 403);
      }
      if (invitation.status !== 'pending' || !invitation.applicant_user_id) {
        throw new DomainError('INVITATION_USED', '申请已处理或邀请尚未被申请', 409);
      }
      if (new Date(invitation.expires_at).getTime() <= Date.now()) {
        throw new DomainError('INVITATION_EXPIRED', '邀请已过期', 409);
      }
      if (decision === 'approved') {
        await assertMemberCapacity(client, invitation.trip_id);
        const existing = await client.query(
          `SELECT 1 FROM memberships WHERE trip_id = $1 AND user_id = $2 AND active`,
          [invitation.trip_id, invitation.applicant_user_id],
        );
        if (existing.rowCount) {
          throw new DomainError('ALREADY_MEMBER', '申请者已经是旅行成员', 409);
        }
        const membership = await client.query<{ id: string }>(
          `INSERT INTO memberships (trip_id, user_id, role)
           VALUES ($1, $2, 'member') RETURNING id`,
          [invitation.trip_id, invitation.applicant_user_id],
        );
        await audit(client, {
          tripId: invitation.trip_id,
          actorId: ownerId,
          action: 'add_member',
          objectType: 'membership',
          objectId: membership.rows[0].id,
          after: { role: 'member', active: true, invitationId },
          requestId,
        });
      }
      await client.query(
        `UPDATE invitations
         SET status = $2::invitation_status, responded_by = $3, responded_at = now()
         WHERE id = $1`,
        [invitationId, decision, ownerId],
      );
      await audit(client, {
        tripId: invitation.trip_id,
        actorId: ownerId,
        action: decision === 'approved' ? 'approve' : 'reject',
        objectType: 'invitation',
        objectId: invitationId,
        before: { status: 'pending' },
        after: { status: decision },
        requestId,
      });
      return { id: invitationId, status: decision };
    });
  }

  async revokeInvitation(
    ownerId: string,
    invitationId: string,
    requestId: string,
  ): Promise<{ id: string; status: 'revoked' }> {
    return inTransaction(this.pool, async (client) => {
      const result = await client.query<InvitationRow & { role: 'owner' | 'member' }>(
        `SELECT i.id, i.trip_id, i.applicant_user_id, i.status::text AS status,
                i.expires_at, m.role
         FROM invitations i
         JOIN trips t ON t.id = i.trip_id AND t.deleted_at IS NULL
         JOIN memberships m ON m.trip_id = t.id AND m.user_id = $2 AND m.active
         WHERE i.id = $1
         FOR UPDATE OF i, t`,
        [invitationId, ownerId],
      );
      const invitation = result.rows[0];
      if (!invitation) {
        throw new DomainError('NOT_FOUND', '邀请不存在或不可见', 404);
      }
      if (invitation.role !== 'owner') {
        throw new DomainError('FORBIDDEN', '只有旅行所有者可以撤销邀请', 403);
      }
      if (invitation.status !== 'pending') {
        throw new DomainError('INVITATION_USED', '邀请已处理，无法撤销', 409);
      }
      await client.query(
        `UPDATE invitations
         SET status = 'revoked', responded_by = $2, responded_at = now()
         WHERE id = $1`,
        [invitationId, ownerId],
      );
      await audit(client, {
        tripId: invitation.trip_id,
        actorId: ownerId,
        action: 'revoke',
        objectType: 'invitation',
        objectId: invitationId,
        before: { status: 'pending' },
        after: { status: 'revoked' },
        requestId,
      });
      return { id: invitationId, status: 'revoked' };
    });
  }

  async listMembers(userId: string, tripId: string): Promise<TripMember[]> {
    const access = await this.pool.query(
      `SELECT 1 FROM trips t
       JOIN memberships m ON m.trip_id = t.id AND m.active
       WHERE t.id = $1 AND t.deleted_at IS NULL AND m.user_id = $2`,
      [tripId, userId],
    );
    if (!access.rowCount) {
      throw new DomainError('NOT_FOUND', '旅行不存在或不可见', 404);
    }
    const result = await this.pool.query<MemberRow>(
      `SELECT m.id, m.user_id, m.role::text AS role, u.nickname, u.avatar_url, m.joined_at
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.trip_id = $1 AND m.active
       ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, m.joined_at, m.id`,
      [tripId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      role: row.role,
      nickname: row.nickname,
      avatarUrl: row.avatar_url,
      joinedAt: isoString(row.joined_at),
    }));
  }

  async removeMember(
    ownerId: string,
    tripId: string,
    membershipId: string,
    requestId: string,
  ): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      await lockOwnedTrip(client, ownerId, tripId);
      const result = await client.query<MemberRow>(
        `SELECT id, user_id, role::text AS role, '' AS nickname, NULL AS avatar_url,
                joined_at, active
         FROM memberships WHERE id = $1 AND trip_id = $2 FOR UPDATE`,
        [membershipId, tripId],
      );
      const membership = result.rows[0];
      if (!membership || !membership.active) {
        throw new DomainError('NOT_FOUND', '成员不存在或已移除', 404);
      }
      if (membership.role === 'owner') {
        throw new DomainError('FORBIDDEN', '不能移除旅行唯一所有者', 403);
      }
      await client.query(
        `UPDATE memberships SET active = false, left_at = now(), left_by = $2 WHERE id = $1`,
        [membershipId, ownerId],
      );
      await audit(client, {
        tripId,
        actorId: ownerId,
        action: 'remove_member',
        objectType: 'membership',
        objectId: membershipId,
        before: { role: membership.role, active: true },
        after: { role: membership.role, active: false },
        requestId,
      });
    });
  }
}
