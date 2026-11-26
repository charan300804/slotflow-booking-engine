export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'WEBHOOK_INVALID_SIGNATURE'
  | 'AUTH_INVALID_CREDENTIALS'
  | 'AUTH_TOKEN_EXPIRED'
  | 'AUTH_REFRESH_INVALID'
  | 'AUTH_REFRESH_EXPIRED'
  | 'AUTH_TOKEN_REUSE_DETECTED'
  | 'CSRF_ORIGIN_MISMATCH'
  | 'CSRF_TOKEN_INVALID'
  | 'FORBIDDEN'
  | 'TENANT_ACCESS_DENIED'
  | 'TENANT_SUSPENDED'
  | 'TENANT_NOT_FOUND'
  | 'RESOURCE_NOT_FOUND'
  | 'SLOT_ALREADY_CLAIMED'
  | 'SLOT_NOT_AVAILABLE'
  | 'HOLD_EXPIRED'
  | 'CANCELLATION_WINDOW_CLOSED'
  | 'INVALID_STATE_TRANSITION'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'DUPLICATE_RESOURCE'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR'
  | 'PAYMENT_GATEWAY_UNAVAILABLE'
  | 'WEBHOOK_IN_FLIGHT'
  | 'DATABASE_CONCURRENCY_EXHAUSTED'
  | 'SERVICE_UNAVAILABLE';

export interface ErrorDetail {
  field?: string;
  issue: string;
}

export interface AppErrorOptions {
  code: ErrorCode;
  statusCode: number;
  message: string;
  retryable?: boolean;
  details?: ErrorDetail[];
  meta?: Record<string, unknown>;
  cause?: unknown;
}

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly retryable: boolean;
  public readonly details?: ErrorDetail[];
  public readonly meta?: Record<string, unknown>;

  constructor(options: AppErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.retryable = options.retryable ?? false;
    this.details = options.details;
    this.meta = options.meta;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Validation failed', details?: ErrorDetail[], cause?: unknown) {
    super({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message,
      retryable: false,
      details,
      cause,
    });
  }
}

export class WebhookSignatureError extends AppError {
  constructor(message = 'Invalid webhook signature', cause?: unknown) {
    super({
      code: 'WEBHOOK_INVALID_SIGNATURE',
      statusCode: 400,
      message,
      retryable: false,
      cause,
    });
  }
}

export class UnauthorizedError extends AppError {
  constructor(
    code:
      | 'AUTH_INVALID_CREDENTIALS'
      | 'AUTH_TOKEN_EXPIRED'
      | 'AUTH_REFRESH_INVALID'
      | 'AUTH_REFRESH_EXPIRED'
      | 'AUTH_TOKEN_REUSE_DETECTED' = 'AUTH_TOKEN_EXPIRED',
    message = 'Authentication failed',
    cause?: unknown,
  ) {
    super({
      code,
      statusCode: 401,
      message,
      retryable: false,
      cause,
    });
  }
}

export class ForbiddenError extends AppError {
  constructor(
    code:
      | 'FORBIDDEN'
      | 'TENANT_ACCESS_DENIED'
      | 'TENANT_SUSPENDED'
      | 'CSRF_ORIGIN_MISMATCH'
      | 'CSRF_TOKEN_INVALID' = 'FORBIDDEN',
    message = 'Access denied',
    cause?: unknown,
  ) {
    super({
      code,
      statusCode: 403,
      message,
      retryable: false,
      cause,
    });
  }
}

export class NotFoundError extends AppError {
  constructor(
    code: 'TENANT_NOT_FOUND' | 'RESOURCE_NOT_FOUND' = 'RESOURCE_NOT_FOUND',
    message = 'Resource not found',
    cause?: unknown,
  ) {
    super({
      code,
      statusCode: 404,
      message,
      retryable: false,
      cause,
    });
  }
}

export class ConflictError extends AppError {
  constructor(
    code:
      | 'SLOT_ALREADY_CLAIMED'
      | 'SLOT_NOT_AVAILABLE'
      | 'HOLD_EXPIRED'
      | 'CANCELLATION_WINDOW_CLOSED'
      | 'INVALID_STATE_TRANSITION'
      | 'IDEMPOTENCY_KEY_CONFLICT'
      | 'DUPLICATE_RESOURCE' = 'INVALID_STATE_TRANSITION',
    message = 'Request conflicts with current resource state',
    details?: ErrorDetail[],
    meta?: Record<string, unknown>,
    cause?: unknown,
  ) {
    super({
      code,
      statusCode: 409,
      message,
      retryable: false,
      details,
      meta,
      cause,
    });
  }
}

export class RateLimitError extends AppError {
  public readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number, message = 'Too many requests, please try again later') {
    super({
      code: 'RATE_LIMITED',
      statusCode: 429,
      message,
      retryable: true,
      meta: { retryAfterSeconds },
    });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class PaymentGatewayUnavailableError extends AppError {
  constructor(
    message = 'Payment gateway temporarily unavailable',
    meta?: Record<string, unknown>,
    cause?: unknown,
  ) {
    super({
      code: 'PAYMENT_GATEWAY_UNAVAILABLE',
      statusCode: 502,
      message,
      retryable: true,
      meta,
      cause,
    });
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(
    code:
      | 'WEBHOOK_IN_FLIGHT'
      | 'DATABASE_CONCURRENCY_EXHAUSTED'
      | 'SERVICE_UNAVAILABLE' = 'SERVICE_UNAVAILABLE',
    message = 'Service temporarily unavailable',
    cause?: unknown,
  ) {
    super({
      code,
      statusCode: 503,
      message,
      retryable: true,
      cause,
    });
  }
}
