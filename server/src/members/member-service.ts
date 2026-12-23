import { DomainError } from '../errors.js';
import { generateInvitationToken, hashInvitationToken, INVITATION_TTL_MS } from './token.js';
import type {
  InvitationApplication,
  InvitationCreation,
  MemberRepository,
  PendingInvitation,
  TripMember,
} from './types.js';

function isoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export class MemberService {
  constructor(
    private readonly members: MemberRepository,
    private readonly now: () => Date = () => new Date(),
    private readonly randomToken: () => string = () => generateInvitationToken(),
  ) {}

  async createInvitation(ownerId: string, tripId: string): Promise<InvitationCreation> {
    const token = this.randomToken();
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new Error('邀请 token 生成器返回了无效凭据');
    }
    const expiresAt = new Date(this.now().getTime() + INVITATION_TTL_MS);
    const invitation = await this.members.createInvitation(
      ownerId,
      tripId,
      hashInvitationToken(token),
      expiresAt,
    );
    return {
      id: invitation.id,
      token,
      status: 'pending',
      expiresAt: isoString(invitation.expiresAt),
    };
  }

  async apply(userId: string, token: string): Promise<InvitationApplication> {
    const normalized = token.trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(normalized)) {
      throw new DomainError('INVALID_REQUEST', '邀请凭据格式不正确', 400);
    }
    const result = await this.members.applyForInvitation(userId, hashInvitationToken(normalized));
    return {
      id: result.id,
      status: 'pending',
      expiresAt: isoString(result.expiresAt),
    };
  }

  listPending(ownerId: string, tripId: string): Promise<PendingInvitation[]> {
    return this.members.listPendingInvitations(ownerId, tripId);
  }

  respond(
    ownerId: string,
    invitationId: string,
    decision: 'approved' | 'rejected',
    requestId: string,
  ): Promise<{ id: string; status: 'approved' | 'rejected' }> {
    return this.members.respondToInvitation(ownerId, invitationId, decision, requestId);
  }

  revoke(
    ownerId: string,
    invitationId: string,
    requestId: string,
  ): Promise<{ id: string; status: 'revoked' }> {
    return this.members.revokeInvitation(ownerId, invitationId, requestId);
  }

  listMembers(userId: string, tripId: string): Promise<TripMember[]> {
    return this.members.listMembers(userId, tripId);
  }

  leaveTrip(userId: string, tripId: string, requestId: string): Promise<void> {
    return this.members.leaveTrip(userId, tripId, requestId);
  }

  transferOwnership(
    ownerId: string,
    tripId: string,
    membershipId: string,
    requestId: string,
  ): Promise<void> {
    return this.members.transferOwnership(ownerId, tripId, membershipId, requestId);
  }

  removeMember(
    ownerId: string,
    tripId: string,
    membershipId: string,
    requestId: string,
  ): Promise<void> {
    return this.members.removeMember(ownerId, tripId, membershipId, requestId);
  }
}
