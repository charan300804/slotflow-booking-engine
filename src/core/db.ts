import mongoose, { type ClientSession, trusted } from 'mongoose';

export { trusted };
import { env } from './env';
import { AppError, ServiceUnavailableError } from './errors';
import { logger } from './logger';

mongoose.set('sanitizeFilter', true);
mongoose.set('strictQuery', true);

export async function connectDb(uri: string = env.MONGODB_URI): Promise<mongoose.Connection> {
  if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
    return mongoose.connection;
  }

  await mongoose.connect(uri, {
    maxPoolSize: env.MONGODB_MAX_POOL_SIZE,
    minPoolSize: 1,
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 45000,
  });

  logger.info(
    {
      readyState: mongoose.connection.readyState,
      maxPoolSize: env.MONGODB_MAX_POOL_SIZE,
    },
    'MongoDB connected',
  );

  return mongoose.connection;
}

export async function disconnectDb(): Promise<void> {
  if (mongoose.connection.readyState === mongoose.ConnectionStates.disconnected) {
    return;
  }
  await mongoose.disconnect();
  logger.info('MongoDB disconnected');
}

export async function pingDb(): Promise<boolean> {
  if (
    mongoose.connection.readyState !== mongoose.ConnectionStates.connected ||
    !mongoose.connection.db
  ) {
    return false;
  }
  const result = await mongoose.connection.db.admin().ping();
  return result?.ok === 1;
}

interface MongoLikeError {
  code?: unknown;
  cause?: unknown;
  errorResponse?: { code?: unknown };
  hasErrorLabel?: (label: string) => boolean;
  errorLabels?: unknown;
}

function getErrorCode(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const typed = err as MongoLikeError;
  if (typeof typed.code === 'number') return typed.code;
  if (typeof typed.errorResponse?.code === 'number') return typed.errorResponse.code;
  if (typed.cause !== undefined) return getErrorCode(typed.cause);
  return undefined;
}

function hasMongoLabel(err: unknown, label: string): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const typed = err as MongoLikeError;
  if (typeof typed.hasErrorLabel === 'function' && typed.hasErrorLabel(label)) {
    return true;
  }
  if (Array.isArray(typed.errorLabels) && typed.errorLabels.includes(label)) {
    return true;
  }
  if (typed.cause !== undefined) {
    return hasMongoLabel(typed.cause, label);
  }
  return false;
}

export function isDuplicateKeyError(err: unknown): boolean {
  return getErrorCode(err) === 11000;
}

export function isTransientTransactionError(err: unknown): boolean {
  if (err instanceof AppError || isDuplicateKeyError(err)) {
    return false;
  }
  return hasMongoLabel(err, 'TransientTransactionError') || getErrorCode(err) === 112;
}

type TransactionOptionsArg = NonNullable<Parameters<ClientSession['startTransaction']>[0]>;

export interface RunInTransactionOptions {
  maxAttempts?: number;
  baseDelaysMs?: readonly number[];
  maxJitterMs?: number;
  readConcern?: TransactionOptionsArg['readConcern'];
  writeConcern?: TransactionOptionsArg['writeConcern'];
}

const DEFAULT_RETRY_DELAYS_MS = [25, 75, 150] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function runInTransaction<T>(
  fn: (session: ClientSession) => Promise<T>,
  opts: RunInTransactionOptions = {},
): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const baseDelaysMs = opts.baseDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const maxJitterMs = opts.maxJitterMs ?? 25;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const session = await mongoose.startSession();
    try {
      session.startTransaction({
        readConcern: opts.readConcern ?? { level: 'snapshot' },
        writeConcern: opts.writeConcern ?? { w: 'majority' },
        readPreference: 'primary',
      });

      const result = await fn(session);
      await session.commitTransaction();
      return result;
    } catch (err) {
      if (session.inTransaction()) {
        try {
          await session.abortTransaction();
        } catch (abortErr) {
          logger.warn({ err: abortErr }, 'Failed to abort MongoDB transaction cleanly');
        }
      }

      const retryable = isTransientTransactionError(err);
      if (!retryable) {
        throw err;
      }

      if (attempt >= maxAttempts) {
        throw new ServiceUnavailableError(
          'DATABASE_CONCURRENCY_EXHAUSTED',
          'Database transaction contention exceeded maximum retry attempts',
          err,
        );
      }

      const baseDelay = baseDelaysMs[attempt - 1] ?? baseDelaysMs[baseDelaysMs.length - 1] ?? 50;
      const jitter = maxJitterMs > 0 ? Math.floor(Math.random() * (maxJitterMs + 1)) : 0;
      logger.warn(
        { attempt, maxAttempts, delayMs: baseDelay + jitter },
        'Retrying MongoDB transaction after transient conflict',
      );
      await sleep(baseDelay + jitter);
    } finally {
      await session.endSession();
    }
  }

  throw new ServiceUnavailableError(
    'DATABASE_CONCURRENCY_EXHAUSTED',
    'Database transaction contention exceeded maximum retry attempts',
  );
}
