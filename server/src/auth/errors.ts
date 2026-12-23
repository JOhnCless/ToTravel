export type AuthErrorCode =
  | 'INVALID_REQUEST'
  | 'UNAUTHORIZED'
  | 'SESSION_EXPIRED'
  | 'FORBIDDEN'
  | 'ACCOUNT_CANCELLED'
  | 'RATE_LIMITED'
  | 'DEPENDENCY_UNAVAILABLE';

export class AuthError extends Error {
  constructor(
    public readonly code: AuthErrorCode,
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}
