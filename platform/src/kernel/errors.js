/** Structured application error. `code` is stable and machine readable; `status` maps to HTTP. */
export class AppError extends Error {
  /**
   * @param {string} code
   * @param {number} status
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, status, message, details = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }

  toJSON() {
    return { error: { code: this.code, message: this.message, details: this.details } };
  }
}

export const validation = (message, details) => new AppError('validation_failed', 400, message, details);
export const unauthorized = (message = 'Authentication required', details) =>
  new AppError('unauthorized', 401, message, details);
export const forbidden = (message = 'Not permitted', details) => new AppError('forbidden', 403, message, details);
export const notFound = (what = 'Resource') => new AppError('not_found', 404, `${what} not found`);
export const conflict = (message, details) => new AppError('conflict', 409, message, details);
export const unprocessable = (message, details) => new AppError('unprocessable', 422, message, details);
export const rateLimited = (retryAfterSec) => new AppError('rate_limited', 429, 'Too many requests', { retryAfterSec });

/** Assert an invariant; throws a validation error otherwise. */
export function check(cond, message, details) {
  if (!cond) throw validation(message, details);
}

/** Convert anything thrown into a safe AppError (never leaks internals). */
export function toAppError(e) {
  if (e instanceof AppError) return e;
  return new AppError('internal_error', 500, 'Internal error');
}
