export interface InvitationCreation {
  id: string;
  token: string;
  status: 'pending';
  expiresAt: string;
}

export interface InvitationApplication {
  id: string;
  status: 'pending';
  expiresAt: string;
}

export interface PendingInvitation {
  id: string;
  status: 'pending';
  applicant: {
    id: string;
    nickname: string;
    avatarUrl: string | null;
  };
  createdAt: string;
  expiresAt: string;
}

export interface TripMember {
  id: string;
  userId: string;
  role: 'owner' | 'member';
  nickname: string;
  avatarUrl: string | null;
  joinedAt: string;
}

export interface InvitationRecord {
  id: string;
  expiresAt: Date | string;
}

export interface MemberRepository {
  createInvitation(
    ownerId: string,
    tripId: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<InvitationRecord>;
  applyForInvitation(
    userId: string,
    tokenHash: string,
  ): Promise<InvitationRecord & { reused: boolean }>;
  listPendingInvitations(ownerId: string, tripId: string): Promise<PendingInvitation[]>;
  respondToInvitation(
    ownerId: string,
    invitationId: string,
    decision: 'approved' | 'rejected',
    requestId: string,
  ): Promise<{ id: string; status: 'approved' | 'rejected' }>;
  revokeInvitation(
    ownerId: string,
    invitationId: string,
    requestId: string,
  ): Promise<{ id: string; status: 'revoked' }>;
  listMembers(userId: string, tripId: string): Promise<TripMember[]>;
  leaveTrip(userId: string, tripId: string, requestId: string): Promise<void>;
  transferOwnership(
    ownerId: string,
    tripId: string,
    membershipId: string,
    requestId: string,
  ): Promise<void>;
  removeMember(
    ownerId: string,
    tripId: string,
    membershipId: string,
    requestId: string,
  ): Promise<void>;
}
