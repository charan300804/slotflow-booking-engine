import { type ClientSession, Types } from 'mongoose';
import { isDuplicateKeyError, trusted } from '../../core/db';
import { env } from '../../core/env';
import { ValidationError } from '../../core/errors';
import { logger } from '../../core/logger';
import { postCommitBus } from '../../core/post-commit-bus';
import {
  type EmailOutboxDocument,
  EmailOutboxModel,
  type EmailTemplateKey,
} from './email-outbox.model';
import {
  EmailPermanentError,
  EmailQuotaError,
  type EmailSender,
  createEmailSender,
} from './email.adapters';
import { type EmailTemplatePayloadMap, renderEmailTemplate } from './email.templates';

export interface EnqueueEmailInput<K extends EmailTemplateKey = EmailTemplateKey> {
  tenantId?: Types.ObjectId | string | null;
  bookingId?: Types.ObjectId | string | null;
  userId?: Types.ObjectId | string | null;
  idempotencyKey: string;
  toEmail: string;
  templateKey: K;
  subject?: string;
  templatePayload: EmailTemplatePayloadMap[K];
  nextAttemptAt?: Date;
  maxAttempts?: number;
}

export interface EnqueueEmailResult {
  outbox: EmailOutboxDocument;
  created: boolean;
}

function toOptionalObjectId(value?: Types.ObjectId | string | null): Types.ObjectId | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Types.ObjectId) return value;
  if (!Types.ObjectId.isValid(value)) {
    throw new ValidationError(`Invalid ObjectId in email outbox input: ${value}`);
  }
  return new Types.ObjectId(value);
}

export async function enqueueEmail<K extends EmailTemplateKey>(
  input: EnqueueEmailInput<K>,
  session?: ClientSession,
): Promise<EnqueueEmailResult> {
  const idempotencyKey = input.idempotencyKey.trim();
  const toEmail = input.toEmail.trim().toLowerCase();

  // Check inside transaction first so duplicate idempotencyKey never aborts the outer MongoDB transaction
  if (session) {
    const existing = await EmailOutboxModel.findOne({ idempotencyKey }).session(session);
    if (existing) {
      return { outbox: existing, created: false };
    }
  }

  const rendered = renderEmailTemplate(
    input.templateKey,
    input.templatePayload as unknown as Record<string, unknown>,
    input.subject,
  );

  const doc = {
    tenantId: toOptionalObjectId(input.tenantId),
    bookingId: toOptionalObjectId(input.bookingId),
    userId: toOptionalObjectId(input.userId),
    idempotencyKey,
    toEmail,
    templateKey: input.templateKey,
    subject: rendered.subject,
    templatePayload: input.templatePayload as unknown as Record<string, unknown>,
    status: 'PENDING' as const,
    attempts: 0,
    maxAttempts: input.maxAttempts ?? 5,
    nextAttemptAt: input.nextAttemptAt ?? new Date(),
    lockedUntil: null,
    lockOwner: null,
  };

  try {
    const createdDocs = await EmailOutboxModel.create([doc], session ? { session } : undefined);
    const created = createdDocs[0]!;
    if (!session) {
      postCommitBus.publish('email:wakeup', {
        outboxId: created._id.toString(),
        reason: input.templateKey,
      });
    }
    return { outbox: created, created: true };
  } catch (err) {
    if (isDuplicateKeyError(err) && !session) {
      const existing = await EmailOutboxModel.findOne({ idempotencyKey });
      if (existing) {
        return { outbox: existing, created: false };
      }
    }
    throw err;
  }
}

function nextUtcMidnightPlusJitter(now: Date): Date {
  const nextMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0,
    0,
  );
  const jitterMs = Math.floor(Math.random() * 60_000);
  return new Date(nextMidnight + jitterMs);
}

function computeExponentialBackoffDate(attempts: number, now: Date): Date {
  const delaySeconds = Math.min(3600, 30 * 2 ** Math.max(0, attempts));
  const jitterMs = Math.floor(Math.random() * 5000);
  return new Date(now.getTime() + delaySeconds * 1000 + jitterMs);
}

export interface ProcessOutboxBatchOptions {
  batchSize?: number;
  sender?: EmailSender;
  instanceId?: string;
  now?: Date;
  signal?: AbortSignal;
  lockLeaseMs?: number;
}

export interface ProcessOutboxBatchResult {
  claimed: number;
  sent: number;
  retried: number;
  deadLettered: number;
}

export async function processDueEmailsBatch(
  options: ProcessOutboxBatchOptions = {},
): Promise<ProcessOutboxBatchResult> {
  const batchSize = Math.max(1, Math.min(50, options.batchSize ?? 10));
  const sender = options.sender ?? createEmailSender();
  const instanceId = options.instanceId ?? env.APP_INSTANCE_ID;
  const lockLeaseMs = options.lockLeaseMs ?? 60_000;

  let claimed = 0;
  let sent = 0;
  let retried = 0;
  let deadLettered = 0;

  for (let i = 0; i < batchSize; i += 1) {
    if (options.signal?.aborted) {
      break;
    }

    const now = options.now ?? new Date();
    const lockedUntil = new Date(now.getTime() + lockLeaseMs);

    const job = await EmailOutboxModel.findOneAndUpdate(
      {
        status: 'PENDING',
        nextAttemptAt: trusted({ $lte: now }),
      },
      {
        $set: {
          status: 'PROCESSING',
          lockOwner: instanceId,
          lockedUntil,
        },
      },
      {
        sort: { nextAttemptAt: 1, _id: 1 },
        new: true,
      },
    );

    if (!job) {
      break;
    }

    claimed += 1;

    try {
      const rendered = renderEmailTemplate(job.templateKey, job.templatePayload, job.subject);

      const result = await sender.send({
        to: job.toEmail,
        from: env.EMAIL_FROM,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        idempotencyKey: job.idempotencyKey,
      });

      await EmailOutboxModel.updateOne(
        { _id: job._id, status: 'PROCESSING', lockOwner: instanceId },
        {
          $set: {
            status: 'SENT',
            sentAt: new Date(),
            provider: result.provider,
            providerMessageId: result.messageId,
            lockedUntil: null,
            lockOwner: null,
            lastError: null,
          },
        },
      );
      sent += 1;
    } catch (err) {
      const nextAttempts = Math.min(10, job.attempts + 1);
      const failureTime = options.now ?? new Date();
      const errorMsg = (err instanceof Error ? err.message : String(err)).slice(0, 500);

      if (err instanceof EmailQuotaError) {
        const quotaMaxAttempts = 10;
        const exhausted = nextAttempts >= quotaMaxAttempts;
        const nextAttemptAt =
          err.retryAfterSeconds !== undefined
            ? new Date(failureTime.getTime() + err.retryAfterSeconds * 1000)
            : nextUtcMidnightPlusJitter(failureTime);

        await EmailOutboxModel.updateOne(
          { _id: job._id, status: 'PROCESSING', lockOwner: instanceId },
          {
            $set: {
              status: exhausted ? 'FAILED_DEAD_LETTER' : 'PENDING',
              attempts: nextAttempts,
              nextAttemptAt,
              lockedUntil: null,
              lockOwner: null,
              lastError: errorMsg,
            },
          },
        );
        if (exhausted) {
          deadLettered += 1;
        } else {
          retried += 1;
        }
        logger.warn(
          { outboxId: job._id.toString(), nextAttemptAt, attempts: nextAttempts },
          'Email provider quota reached (429); rescheduled outbox item',
        );
      } else {
        const isPermanent = err instanceof EmailPermanentError;
        const exhausted = isPermanent || nextAttempts >= job.maxAttempts;
        const nextAttemptAt = computeExponentialBackoffDate(nextAttempts, failureTime);

        await EmailOutboxModel.updateOne(
          { _id: job._id, status: 'PROCESSING', lockOwner: instanceId },
          {
            $set: {
              status: exhausted ? 'FAILED_DEAD_LETTER' : 'PENDING',
              attempts: nextAttempts,
              nextAttemptAt,
              lockedUntil: null,
              lockOwner: null,
              lastError: errorMsg,
            },
          },
        );
        if (exhausted) {
          deadLettered += 1;
          logger.error(
            { outboxId: job._id.toString(), templateKey: job.templateKey, errorMsg },
            'Email outbox item moved to FAILED_DEAD_LETTER',
          );
        } else {
          retried += 1;
          logger.warn(
            { outboxId: job._id.toString(), attempts: nextAttempts, nextAttemptAt },
            'Email delivery failed transiently; scheduled retry',
          );
        }
      }
    }
  }

  return { claimed, sent, retried, deadLettered };
}

export async function recoverStaleEmailLocks(
  now: Date = new Date(),
): Promise<{ recoveredCount: number }> {
  const result = await EmailOutboxModel.updateMany(
    {
      status: 'PROCESSING',
      lockedUntil: trusted({ $lte: now }),
    },
    {
      $set: {
        status: 'PENDING',
        lockedUntil: null,
        lockOwner: null,
      },
    },
  );

  const recoveredCount = result.modifiedCount ?? 0;
  if (recoveredCount > 0) {
    logger.warn({ recoveredCount }, 'Recovered stale EmailOutbox PROCESSING locks');
  }
  return { recoveredCount };
}
