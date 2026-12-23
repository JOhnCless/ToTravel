export type CancellationRequiredAction = 'transfer' | 'delete';

export interface CancellationOwnedTrip {
  tripId: string;
  name: string;
  activeMemberCount: number;
  requiredAction: CancellationRequiredAction;
}

export interface CancellationPreflight {
  canCancel: boolean;
  ownedTrips: CancellationOwnedTrip[];
}

export interface AccountCancellationRepository {
  getCancellationPreflight(userId: string): Promise<CancellationPreflight>;
  cancelAccount(userId: string, requestId: string): Promise<void>;
}
