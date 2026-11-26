import http from 'node:http';
import { createApp } from './app';
import { connectDb, disconnectDb } from './core/db';
import { env } from './core/env';
import { logger } from './core/logger';
import { closeRateLimitStore, getRateLimitStore } from './core/redis';
import { attachRealtimeServer, type RealtimeServerHandle } from './modules/realtime/socket.server';
import { startWorker, type RunningWorker } from './worker';

const SHUTDOWN_DRAIN_TIMEOUT_MS = 22_000;

export interface RunningServer {
  httpServer: http.Server;
  realtime: RealtimeServerHandle;
  shutdownController: AbortController;
  shutdown: (signal?: string) => Promise<void>;
}

export async function startServer(): Promise<RunningServer> {
  await connectDb();
  getRateLimitStore();

  const app = createApp();
  const httpServer = http.createServer(app);
  const realtime = attachRealtimeServer(httpServer);
  const shutdownController = new AbortController();

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(env.PORT, () => {
      httpServer.off('error', reject);
      resolve();
    });
  });

  const embeddedWorker: RunningWorker | null =
    env.RUN_EMBEDDED_WORKER && env.NODE_ENV !== 'test'
      ? startWorker(shutdownController.signal)
      : null;

  logger.info(
    {
      port: env.PORT,
      instanceId: env.APP_INSTANCE_ID,
      runEmbeddedWorker: env.RUN_EMBEDDED_WORKER,
    },
    'HTTP server listening',
  );

  let shutdownPromise: Promise<void> | null = null;

  const shutdown = (signal = 'SIGTERM'): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      logger.info({ signal }, 'Graceful shutdown initiated');
      shutdownController.abort();

      const closeHttpPromise = new Promise<void>((resolve) => {
        httpServer.close((err) => {
          if (err) {
            logger.warn({ err }, 'HTTP server close reported an error');
          }
          resolve();
        });
        httpServer.closeIdleConnections?.();
      });

      const drainTimeout = new Promise<void>((_resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Graceful shutdown timed out after ${SHUTDOWN_DRAIN_TIMEOUT_MS}ms`));
        }, SHUTDOWN_DRAIN_TIMEOUT_MS);
        timer.unref?.();
      });

      await Promise.race([
        (async () => {
          await Promise.allSettled([
            closeHttpPromise,
            realtime.close(),
            embeddedWorker ? embeddedWorker.stop() : Promise.resolve(),
          ]);
          await Promise.allSettled([disconnectDb(), closeRateLimitStore()]);
        })(),
        drainTimeout,
      ]);

      logger.info({ signal }, 'Graceful shutdown complete');
    })();

    return shutdownPromise;
  };

  return { httpServer, realtime, shutdownController, shutdown };
}

if (require.main === module) {
  let running: RunningServer | null = null;

  const handleSignal = (signal: string): void => {
    if (!running) {
      process.exit(0);
      return;
    }
    running
      .shutdown(signal)
      .then(() => {
        process.exit(0);
      })
      .catch((err: unknown) => {
        logger.error({ err, signal }, 'Forced shutdown after drain error');
        process.exit(1);
      });
  };

  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('SIGINT', () => handleSignal('SIGINT'));

  startServer()
    .then((server) => {
      running = server;
    })
    .catch((err: unknown) => {
      logger.fatal({ err }, 'Failed to start HTTP server');
      process.exit(1);
    });
}
