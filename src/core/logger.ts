import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import pino, { type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import pinoHttp from 'pino-http';
import { env } from './env';

export const LOG_REDACT_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'req.headers["stripe-signature"]',
  'req.headers["x-razorpay-signature"]',
  'headers.authorization',
  'headers.cookie',
  'headers["x-csrf-token"]',
  'headers["stripe-signature"]',
  'headers["x-razorpay-signature"]',
  'authorization',
  'cookie',
  'x-csrf-token',
  'stripe-signature',
  'x-razorpay-signature',
  '*.authorization',
  '*.cookie',
  '*.x-csrf-token',
  '*.stripe-signature',
  '*.x-razorpay-signature',
  'password',
  'passwordHash',
  'token',
  'refreshToken',
  'tokenHash',
  'secret',
  'clientSecret',
  'apiKey',
  'card',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.refreshToken',
  '*.tokenHash',
  '*.secret',
  '*.clientSecret',
  '*.apiKey',
  '*.card',
  '*.*.password',
  '*.*.passwordHash',
  '*.*.token',
  '*.*.refreshToken',
  '*.*.tokenHash',
  '*.*.secret',
  '*.*.clientSecret',
  '*.*.apiKey',
  '*.*.card',
];

export interface CreateLoggerOptions {
  level?: string;
  destination?: DestinationStream;
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const pinoOptions: LoggerOptions = {
    level: options.level ?? env.LOG_LEVEL,
    base: {
      service: 'saas-booking-engine',
      instanceId: env.APP_INSTANCE_ID,
      env: env.NODE_ENV,
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level(label) {
        return { level: label };
      },
    },
    redact: {
      paths: [...LOG_REDACT_PATHS],
      censor: '[REDACTED]',
    },
  };

  return options.destination
    ? pino(pinoOptions, options.destination)
    : pino(pinoOptions, pino.destination(1));
}

export const logger: Logger = createLogger();

interface RequestWithContext extends IncomingMessage {
  requestId?: string;
  tenant?: { _id?: { toString(): string } };
  auth?: { userId?: string };
}

export function createHttpLogger(customLogger: Logger = logger) {
  return pinoHttp({
    logger: customLogger,
    genReqId(req: IncomingMessage, res: ServerResponse) {
      const typedReq = req as RequestWithContext;
      if (typedReq.requestId) {
        return typedReq.requestId;
      }
      const headerId = req.headers['x-request-id'];
      if (typeof headerId === 'string' && headerId.trim().length > 0 && headerId.length <= 128) {
        return headerId.trim();
      }
      const generated = `req_${crypto.randomUUID()}`;
      res.setHeader('X-Request-Id', generated);
      return generated;
    },
    customProps(req: IncomingMessage) {
      const typedReq = req as RequestWithContext;
      return {
        requestId: typedReq.requestId,
        tenantId: typedReq.tenant?._id?.toString(),
        userId: typedReq.auth?.userId,
      };
    },
    autoLogging: {
      ignore: (req: IncomingMessage) => req.url === '/api/v1/health',
    },
  });
}
