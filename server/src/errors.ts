export class DomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number,
    public readonly current?: unknown,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
