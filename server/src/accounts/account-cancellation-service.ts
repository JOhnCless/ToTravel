import type { AccountCancellationRepository, CancellationPreflight } from './types.js';

export class AccountCancellationService {
  constructor(private readonly accounts: AccountCancellationRepository) {}

  getCancellationPreflight(userId: string): Promise<CancellationPreflight> {
    return this.accounts.getCancellationPreflight(userId);
  }

  cancelAccount(userId: string, requestId: string): Promise<void> {
    return this.accounts.cancelAccount(userId, requestId);
  }
}
