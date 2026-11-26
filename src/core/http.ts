import crypto from 'node:crypto';
import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  extendZodWithOpenApi,
} from '@asteasolutions/zod-to-openapi';
import cors from 'cors';
import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import helmet from 'helmet';
import { ZodError, z } from 'zod';
import { env } from './env';
import { AppError, ForbiddenError, ValidationError, type ErrorDetail } from './errors';
import { logger } from './logger';

extendZodWithOpenApi(z);

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

export const registry = new OpenAPIRegistry();

registry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  bearerFormat: 'JWT',
});

export function generateOpenApiDocument() {
  const generator = new OpenApiGeneratorV31(registry.definitions);
  return generator.generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'Multi-Tenant SaaS Booking & Payment Engine API',
      version: '1.0.0',
      description:
        'Concurrency-safe multi-tenant appointment booking, availability, and payment engine.',
    },
    servers: [{ url: '/api/v1' }],
  });
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const objectIdStringSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F]{24}$/, 'Must be a valid 24-character hex ObjectId');

export function getRequestId(req: Request, res: Response): string {
  if (typeof res.locals.requestId === 'string' && res.locals.requestId.length > 0) {
    return res.locals.requestId;
  }
  if (typeof req.requestId === 'string' && req.requestId.length > 0) {
    return req.requestId;
  }
  return `req_${crypto.randomUUID()}`;
}

export function sendSuccess<T>(
  res: Response,
  data: T,
  statusCode = 200,
  meta?: Record<string, unknown>,
): Response {
  const requestId =
    typeof res.locals.requestId === 'string' ? res.locals.requestId : `req_${crypto.randomUUID()}`;
  return res.status(statusCode).json({
    success: true,
    data,
    ...(meta ? { meta } : {}),
    requestId,
  });
}

export function sendPaginated<T>(
  res: Response,
  data: T[],
  pagination: { page: number; limit: number; total: number },
  statusCode = 200,
): Response {
  const totalPages = Math.ceil(pagination.total / pagination.limit);
  const meta: PaginationMeta = {
    page: pagination.page,
    limit: pagination.limit,
    total: pagination.total,
    totalPages,
  };
  return sendSuccess(res, data, statusCode, meta as unknown as Record<string, unknown>);
}

const REQUEST_ID_HEADER_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

export const requestIdMiddleware: RequestHandler = (req, res, next) => {
  const incoming = req.header('x-request-id')?.trim();
  const requestId =
    incoming && REQUEST_ID_HEADER_PATTERN.test(incoming) ? incoming : `req_${crypto.randomUUID()}`;
  req.requestId = requestId;
  res.locals.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
};

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function findDangerousKey(value: unknown, path = ''): string | null {
  if (value === null || value === undefined || typeof value !== 'object') {
    return null;
  }
  if (Buffer.isBuffer(value) || value instanceof Date) {
    return null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const found = findDangerousKey(value[i], `${path}[${i}]`);
      if (found) return found;
    }
    return null;
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    if (key.startsWith('$') || key.includes('.') || FORBIDDEN_OBJECT_KEYS.has(key)) {
      return path ? `${path}.${key}` : key;
    }
    const nested = (value as Record<string, unknown>)[key];
    const found = findDangerousKey(nested, path ? `${path}.${key}` : key);
    if (found) return found;
  }
  return null;
}

export const nosqlSanitizeMiddleware: RequestHandler = (req, _res, next) => {
  const targets: Array<{ location: string; data: unknown }> = [
    { location: 'body', data: req.body },
    { location: 'query', data: req.query },
    { location: 'params', data: req.params },
  ];

  for (const target of targets) {
    const badKey = findDangerousKey(target.data);
    if (badKey) {
      next(
        new ValidationError('Request contains forbidden operator or prototype keys', [
          { field: `${target.location}.${badKey}`, issue: 'Forbidden key' },
        ]),
      );
      return;
    }
  }
  next();
};

export interface ValidationSchemas {
  params?: z.ZodType<unknown>;
  query?: z.ZodType<unknown>;
  body?: z.ZodType<unknown>;
}

function formatZodIssues(error: ZodError, prefix: string): ErrorDetail[] {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? `${prefix}.${issue.path.join('.')}` : prefix,
    issue: issue.message,
  }));
}

export function validateRequest(schemas: ValidationSchemas): RequestHandler {
  return (req, _res, next) => {
    try {
      if (schemas.params) {
        const parsed = schemas.params.safeParse(req.params);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid path parameters',
            formatZodIssues(parsed.error, 'params'),
          );
        }
        req.params = parsed.data as Request['params'];
      }
      if (schemas.query) {
        const parsed = schemas.query.safeParse(req.query);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid query parameters',
            formatZodIssues(parsed.error, 'query'),
          );
        }
        req.query = parsed.data as Request['query'];
      }
      if (schemas.body) {
        const parsed = schemas.body.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid request body', formatZodIssues(parsed.error, 'body'));
        }
        req.body = parsed.data;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const corsMiddleware: RequestHandler = cors({
  origin(origin, callback) {
    if (!origin) {
      callback(null, true);
      return;
    }
    if (env.CORS_ORIGINS.includes(origin)) {
      callback(null, true);
      return;
    }
    callback(new ForbiddenError('FORBIDDEN', `Origin ${origin} is not allowed by CORS policy`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Tenant-Id',
    'X-Tenant-Slug',
    'X-CSRF-Token',
    'Idempotency-Key',
    'X-Request-Id',
  ],
  exposedHeaders: ['X-Request-Id', 'Retry-After', 'X-RateLimit-Remaining'],
});

export const helmetMiddleware: RequestHandler = helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
  hsts: {
    maxAge: 31_536_000,
    includeSubDomains: true,
  },
  frameguard: { action: 'deny' },
  noSniff: true,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
});

function extractOriginFromHeader(req: Request): string | null {
  const origin = req.header('origin');
  if (origin) {
    return origin.trim();
  }
  const referer = req.header('referer');
  if (referer) {
    try {
      return new URL(referer).origin;
    } catch {
      return null;
    }
  }
  return null;
}

function timingSafeEqualsUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface CsrfMiddlewareOptions {
  requireToken?: boolean;
}

export function csrfOriginAndTokenMiddleware(options: CsrfMiddlewareOptions = {}): RequestHandler {
  const requireToken = options.requireToken ?? true;

  return (req, _res, next) => {
    const requestOrigin = extractOriginFromHeader(req);
    if (!requestOrigin || !env.CORS_ORIGINS.includes(requestOrigin)) {
      next(
        new ForbiddenError(
          'CSRF_ORIGIN_MISMATCH',
          'Request Origin or Referer is missing or not in the allowed origins list',
        ),
      );
      return;
    }

    if (requireToken) {
      const cookies = req.cookies as Record<string, unknown> | undefined;
      const cookieToken = typeof cookies?.csrf_token === 'string' ? cookies.csrf_token : '';
      const headerToken = req.header('x-csrf-token') ?? '';

      if (!timingSafeEqualsUtf8(cookieToken, headerToken)) {
        next(new ForbiddenError('CSRF_TOKEN_INVALID', 'Missing or invalid X-CSRF-Token header'));
        return;
      }
    }

    next();
  };
}

export const errorHandlerMiddleware: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  const requestId = getRequestId(req, res);

  if (err instanceof AppError) {
    const level = err.statusCode >= 500 ? 'error' : 'warn';
    logger[level](
      {
        requestId,
        code: err.code,
        statusCode: err.statusCode,
        path: req.originalUrl,
        method: req.method,
      },
      err.message,
    );

    res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
        retryable: err.retryable,
        ...(err.meta ? err.meta : {}),
      },
      requestId,
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Validation failed',
        details: formatZodIssues(err, 'input'),
        retryable: false,
      },
      requestId,
    });
    return;
  }

  if (
    err instanceof SyntaxError &&
    'status' in err &&
    (err as { status?: number }).status === 400
  ) {
    res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Malformed JSON request body',
        retryable: false,
      },
      requestId,
    });
    return;
  }

  if (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    (err as { type?: string }).type === 'entity.too.large'
  ) {
    res.status(413).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request payload exceeds size limit',
        retryable: false,
      },
      requestId,
    });
    return;
  }

  logger.error(
    {
      requestId,
      err,
      path: req.originalUrl,
      method: req.method,
    },
    'Unhandled internal error',
  );

  const message =
    env.NODE_ENV === 'production'
      ? 'An unexpected internal error occurred'
      : err instanceof Error
        ? err.message
        : 'An unexpected internal error occurred';

  res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_ERROR',
      message,
      retryable: false,
    },
    requestId,
  });
};
