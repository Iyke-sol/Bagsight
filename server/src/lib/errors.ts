/**
 * Typed application errors. `publicMessage` is the only text ever sent to the browser.
 */
export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_CONFIGURED'
  | 'UPSTREAM_UNAUTHORIZED'
  | 'UPSTREAM_FORBIDDEN_PLAN'
  | 'UPSTREAM_NOT_FOUND'
  | 'UPSTREAM_RATE_LIMITED'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_ERROR'
  | 'UPSTREAM_INVALID_RESPONSE'
  | 'INSUFFICIENT_DATA'
  | 'RATE_LIMITED'
  | 'NOT_FOUND'
  | 'DATABASE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly publicMessage: string,
    public readonly status: number = 500,
    public readonly details?: Record<string, unknown>,
  ) {
    super(publicMessage);
    this.name = 'AppError';
  }
}

export const notConfigured = (what: string, envVars: string[]) =>
  new AppError('NOT_CONFIGURED', `${what} is not configured on the server.`, 503, { requiredEnv: envVars });

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}
