import { Router } from 'express';
import { z } from 'zod';
import { pingDb } from '../../core/db';
import { asyncHandler, getRequestId, registry, sendSuccess } from '../../core/http';
import { getRateLimitStore } from '../../core/redis';

const healthDataSchema = z.object({
  status: z.literal('ok'),
  uptimeSeconds: z.number(),
});

const readyDataSchema = z.object({
  db: z.enum(['up', 'down']),
  redis: z.enum(['up', 'fallback']),
});

let healthOpenApiRegistered = false;

export function registerHealthOpenApi(): void {
  if (healthOpenApiRegistered) {
    return;
  }
  healthOpenApiRegistered = true;

  registry.registerPath({
    method: 'get',
    path: '/health',
    tags: ['Health'],
    summary: 'Liveness probe',
    responses: {
      200: {
        description: 'Service is alive',
        content: {
          'application/json': {
            schema: z.object({
              success: z.literal(true),
              data: healthDataSchema,
              requestId: z.string(),
            }),
          },
        },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/ready',
    tags: ['Health'],
    summary: 'Readiness probe (MongoDB + Redis)',
    responses: {
      200: {
        description: 'Service dependencies are ready',
        content: {
          'application/json': {
            schema: z.object({
              success: z.literal(true),
              data: readyDataSchema,
              requestId: z.string(),
            }),
          },
        },
      },
      503: {
        description: 'MongoDB is unavailable',
      },
    },
  });
}

export function createHealthRouter(): Router {
  registerHealthOpenApi();

  const router = Router();

  router.get('/health', (_req, res) => {
    sendSuccess(res, {
      status: 'ok' as const,
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  router.get(
    '/ready',
    asyncHandler(async (req, res) => {
      const [dbUp, redisStatus] = await Promise.all([
        pingDb().catch(() => false),
        getRateLimitStore()
          .ping()
          .catch(() => 'fallback' as const),
      ]);

      if (!dbUp) {
        const requestId = getRequestId(req, res);
        res.status(503).json({
          success: false,
          data: {
            db: 'down',
            redis: redisStatus,
          },
          error: {
            code: 'SERVICE_UNAVAILABLE',
            message: 'Database readiness check failed',
            retryable: true,
          },
          requestId,
        });
        return;
      }

      sendSuccess(res, {
        db: 'up' as const,
        redis: redisStatus,
      });
    }),
  );

  return router;
}

export const healthRouter = createHealthRouter();
