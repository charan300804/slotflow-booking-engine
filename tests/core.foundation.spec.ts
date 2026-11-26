import { Writable } from 'node:stream';
import express, { Router } from 'express';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app';
import { isDuplicateKeyError, isTransientTransactionError, runInTransaction } from '../src/core/db';
import { getRedactedEnvSummary, loadEnv } from '../src/core/env';
import { ConflictError, ValidationError } from '../src/core/errors';
import {
  asyncHandler,
  corsMiddleware,
  csrfOriginAndTokenMiddleware,
  errorHandlerMiddleware,
  nosqlSanitizeMiddleware,
  requestIdMiddleware,
  sendPaginated,
  sendSuccess,
  validateRequest,
} from '../src/core/http';
import { createLogger } from '../src/core/logger';
import { postCommitBus } from '../src/core/post-commit-bus';
import {
  InMemorySlidingWindowStore,
  IoRedisRateLimitStore,
  createRateLimitMiddleware,
  setRateLimitStore,
} from '../src/core/redis';
import {
  discretizeOccupiedSlots,
  formatLocalDisplay,
  isAlignedTo15MinUtc,
  isValidIanaZone,
  resolveLocalWindowToUtc,
} from '../src/core/time';
import { AuditLogModel } from '../src/modules/audit/audit-log.model';
import { listTenantAuditLogs, recordAudit } from '../src/modules/audit/audit.service';
import { EmailOutboxModel } from '../src/modules/notifications/email-outbox.model';
import {
  EmailPermanentError,
  EmailQuotaError,
  EmailTransientError,
  MockEmailSender,
} from '../src/modules/notifications/email.adapters';
import { renderEmailTemplate } from '../src/modules/notifications/email.templates';
import {
  enqueueEmail,
  processDueEmailsBatch,
  recoverStaleEmailLocks,
} from '../src/modules/notifications/notifications.service';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.helper';
import cookieParser from 'cookie-parser';
import { z } from 'zod';

describe('Phase 2 Core Foundation, Audit & Notifications', () => {
  beforeAll(async () => {
    await startTestDb();
  });

  afterEach(async () => {
    await clearTestDb();
    postCommitBus.removeAllListeners();
  });

  afterAll(async () => {
    await stopTestDb();
  });

  describe('env & logger redaction', () => {
    it('loads deterministic defaults in test and enforces strict rules in production', () => {
      const testEnv = loadEnv({ NODE_ENV: 'test' });
      expect(testEnv.NODE_ENV).toBe('test');
      expect(testEnv.COOKIE_SECURE).toBe(false);

      const summary = getRedactedEnvSummary({
        ...testEnv,
        MONGODB_URI: 'mongodb://appuser:supersecretpass@localhost:27017/db?replicaSet=rs0',
      });
      expect(summary.MONGODB_URI).toBe(
        'mongodb://appuser:[REDACTED]@localhost:27017/db?replicaSet=rs0',
      );
      expect(JSON.stringify(summary)).not.toContain('supersecretpass');
      expect(JSON.stringify(summary)).not.toContain(testEnv.JWT_ACCESS_SECRET);

      expect(() =>
        loadEnv({
          NODE_ENV: 'production',
          CORS_ORIGINS: '*',
          MONGODB_URI: 'mongodb://localhost:27017/app',
          JWT_ACCESS_SECRET: 'a'.repeat(32),
          JWT_ACTION_SECRET: 'b'.repeat(32),
        }),
      ).toThrow(/Wildcard "\*"/);

      expect(() =>
        loadEnv({
          NODE_ENV: 'production',
          CORS_ORIGINS: 'https://app.example.com',
          MONGODB_URI: 'mongodb://localhost:27017/app',
          JWT_ACCESS_SECRET: 'replace_with_64_hex_char_secret_123456',
          JWT_ACTION_SECRET: 'distinct_strong_secret_0123456789abcdef',
        }),
      ).toThrow(/Placeholder JWT_ACCESS_SECRET/);
    });

    it('redacts sensitive fields and headers in Pino JSON stdout logs', () => {
      const lines: string[] = [];
      const stream = new Writable({
        write(chunk: Buffer | string, _enc, cb) {
          lines.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
          cb();
        },
      });
      const testLogger = createLogger({ level: 'info', destination: stream });
      testLogger.info(
        {
          req: {
            headers: {
              authorization: 'Bearer secret.jwt.token',
              cookie: 'rt=abc; csrf_token=xyz',
              'x-csrf-token': 'xyz',
              'stripe-signature': 't=1,v1=sig',
              'x-razorpay-signature': 'rzpsig',
            },
          },
          user: {
            password: 'Password123!',
            passwordHash: '$argon2id$hash',
            refreshToken: 'opaque-rt',
            tokenHash: 'sha256hash',
            clientSecret: 'pi_secret',
            apiKey: 're_live_123',
            card: '4242',
          },
        },
        'Audit log spy test',
      );

      const raw = lines.join('');
      expect(raw).not.toContain('Bearer secret.jwt.token');
      expect(raw).not.toContain('opaque-rt');
      expect(raw).not.toContain('Password123!');
      expect(raw).not.toContain('$argon2id$hash');
      expect(raw).not.toContain('pi_secret');
      expect(raw).not.toContain('re_live_123');
      expect(raw).toContain('[REDACTED]');
    });
  });

  describe('time, slot grid discretization & Luxon DST handling', () => {
    it('discretizes beforeBuffer + duration + afterBuffer onto 15-min UTC grid', () => {
      const start = new Date('2026-06-10T10:00:00.000Z');
      expect(isAlignedTo15MinUtc(start)).toBe(true);
      expect(isAlignedTo15MinUtc(new Date('2026-06-10T10:05:00.000Z'))).toBe(false);

      const res = discretizeOccupiedSlots({
        serviceStartUtc: start,
        durationMinutes: 30,
        beforeBufferMinutes: 15,
        afterBufferMinutes: 15,
      });

      expect(res.effectiveStartUtc.toISOString()).toBe('2026-06-10T09:45:00.000Z');
      expect(res.serviceEndUtc.toISOString()).toBe('2026-06-10T10:30:00.000Z');
      expect(res.effectiveEndUtc.toISOString()).toBe('2026-06-10T10:45:00.000Z');
      expect(res.segments.map((s) => [s.slotStartUtc.toISOString(), s.segmentType])).toEqual([
        ['2026-06-10T09:45:00.000Z', 'BEFORE_BUFFER'],
        ['2026-06-10T10:00:00.000Z', 'SERVICE'],
        ['2026-06-10T10:15:00.000Z', 'SERVICE'],
        ['2026-06-10T10:30:00.000Z', 'AFTER_BUFFER'],
      ]);
    });

    it('validates IANA zones and handles 24:00 + Spring-Forward + Fall-Back DST deterministically', () => {
      expect(isValidIanaZone('UTC')).toBe(true);
      expect(isValidIanaZone('Asia/Kolkata')).toBe(true);
      expect(isValidIanaZone('America/New_York')).toBe(true);
      expect(isValidIanaZone('-05:00')).toBe(false);
      expect(isValidIanaZone('UTC+05:30')).toBe(false);
      expect(isValidIanaZone('Invalid/Zone')).toBe(false);

      // 24:00 late-night shift
      const lateNight = resolveLocalWindowToUtc('2026-06-10', '18:00', '24:00', 'UTC', 'working');
      expect(lateNight?.startUtc.toISOString()).toBe('2026-06-10T18:00:00.000Z');
      expect(lateNight?.endUtc.toISOString()).toBe('2026-06-11T00:00:00.000Z');

      // Spring-Forward 2026-03-08 America/New_York (02:00 EST -> 03:00 EDT = 07:00Z)
      expect(
        resolveLocalWindowToUtc('2026-03-08', '02:00', '02:45', 'America/New_York', 'working'),
      ).toBeNull();

      const clampedSpring = resolveLocalWindowToUtc(
        '2026-03-08',
        '02:30',
        '06:00',
        'America/New_York',
        'working',
      );
      expect(clampedSpring?.startUtc.toISOString()).toBe('2026-03-08T07:00:00.000Z');
      expect(clampedSpring?.endUtc.toISOString()).toBe('2026-03-08T10:00:00.000Z');

      const spanSpring = resolveLocalWindowToUtc(
        '2026-03-08',
        '01:00',
        '05:00',
        'America/New_York',
        'working',
      );
      expect(spanSpring?.startUtc.toISOString()).toBe('2026-03-08T06:00:00.000Z');
      expect(spanSpring?.endUtc.toISOString()).toBe('2026-03-08T09:00:00.000Z');

      // Fall-Back 2026-11-01 America/New_York (01:00..01:59 occurs at 05:00Z EDT and 06:00Z EST)
      const fallWorking = resolveLocalWindowToUtc(
        '2026-11-01',
        '00:00',
        '04:00',
        'America/New_York',
        'working',
      );
      expect(fallWorking?.startUtc.toISOString()).toBe('2026-11-01T04:00:00.000Z');
      expect(fallWorking?.endUtc.toISOString()).toBe('2026-11-01T09:00:00.000Z');

      const fallBlock = resolveLocalWindowToUtc(
        '2026-11-01',
        '01:00',
        '02:00',
        'America/New_York',
        'block',
      );
      expect(fallBlock?.startUtc.toISOString()).toBe('2026-11-01T05:00:00.000Z');
      expect(fallBlock?.endUtc.toISOString()).toBe('2026-11-01T06:00:00.000Z');

      const firstDisp = formatLocalDisplay(
        new Date('2026-11-01T05:30:00.000Z'),
        'America/New_York',
      );
      const secondDisp = formatLocalDisplay(
        new Date('2026-11-01T06:30:00.000Z'),
        'America/New_York',
      );
      expect(firstDisp.localOffset).toBe('-04:00');
      expect(secondDisp.localOffset).toBe('-05:00');
    });
  });

  describe('Redis rate limiter & bounded in-memory fallback', () => {
    it('enforces bounded key eviction and sliding window limits in memory', async () => {
      const store = new InMemorySlidingWindowStore(3);
      await store.consume('bookingWrite', 'k1');
      await store.consume('bookingWrite', 'k2');
      await store.consume('bookingWrite', 'k3');
      await store.consume('bookingWrite', 'k4');
      expect(store.size).toBe(3);

      for (let i = 0; i < 10; i += 1) {
        const ok = await store.consume('authStrict', 'user-1');
        expect(ok.allowed).toBe(true);
      }
      const blocked = await store.consume('authStrict', 'user-1');
      expect(blocked.allowed).toBe(false);
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    });

    it('falls back cleanly to in-memory when Redis is unreachable (circuit breaker)', async () => {
      const deadStore = new IoRedisRateLimitStore({
        redisUrl: 'redis://127.0.0.1:6399',
        timeoutMs: 150,
        circuitOpenDurationMs: 5000,
      });
      const res = await deadStore.consume('bookingWrite', 'fallback-key');
      expect(res.allowed).toBe(true);
      expect(res.backend).toBe('memory');
      expect(await deadStore.ping()).toBe('fallback');
      await deadStore.close();
    });

    it('supports local Redis sliding-window rate limiting and short-TTL cache when available', async () => {
      const prefix = `test:core:${Date.now()}:`;
      const store = new IoRedisRateLimitStore({
        redisUrl: 'redis://127.0.0.1:6379',
        keyPrefix: prefix,
        timeoutMs: 500,
      });
      const status = await store.ping();
      if (status === 'up') {
        const res = await store.consume('bookingWrite', 'user-redis-1');
        expect(res.allowed).toBe(true);
        expect(res.backend).toBe('ioredis');
        await store.setCachedJson('slug:acme', { id: 't1' }, 10);
        expect(await store.getCachedJson<{ id: string }>('slug:acme')).toEqual({ id: 't1' });
        await store.deleteCacheKey('slug:acme');
        expect(await store.getCachedJson('slug:acme')).toBeNull();
      }
      await store.close();
    });

    it('isolates subscriber errors on postCommitBus', () => {
      const received: string[] = [];
      const errors: unknown[] = [];
      postCommitBus.setErrorHandler((_evt, err) => {
        errors.push(err);
      });
      postCommitBus.subscribe('slot:unavailable', () => {
        throw new Error('listener boom');
      });
      postCommitBus.subscribe('slot:unavailable', (payload) => {
        received.push(payload.providerId);
      });

      postCommitBus.publish('slot:unavailable', {
        tenantId: 't1',
        providerId: 'p1',
        slotStartUtc: ['2026-06-10T10:00:00.000Z'],
      });

      expect(errors).toHaveLength(1);
      expect(received).toEqual(['p1']);
      postCommitBus.setErrorHandler(null);
    });
  });

  describe('HTTP security middlewares & standardized envelopes', () => {
    it('rejects NoSQLi keys, validates Zod schemas, enforces CSRF, and formats responses', async () => {
      const app = express();
      app.use(requestIdMiddleware);
      app.use(corsMiddleware);
      app.use(cookieParser());
      app.use(express.json());
      app.use(nosqlSanitizeMiddleware);

      setRateLimitStore(new InMemorySlidingWindowStore());
      app.post(
        '/test-validate',
        createRateLimitMiddleware('bookingWrite'),
        validateRequest({
          body: z.object({ name: z.string().min(2) }).strict(),
        }),
        asyncHandler((req, res) => {
          sendSuccess(res, { echoed: (req.body as { name: string }).name }, 201);
          return Promise.resolve();
        }),
      );

      app.get('/test-page', (_req, res) => {
        sendPaginated(res, [{ id: 1 }], { page: 1, limit: 20, total: 42 });
      });

      app.post('/test-csrf', csrfOriginAndTokenMiddleware(), (_req, res) => {
        sendSuccess(res, { ok: true });
      });

      app.use(errorHandlerMiddleware);

      const nosqlRes = await request(app)
        .post('/test-validate')
        .send({ name: { $ne: null } });
      expect(nosqlRes.status).toBe(400);
      expect(nosqlRes.body.error.code).toBe('VALIDATION_ERROR');

      const protoRes = await request(app)
        .post('/test-validate')
        .set('Content-Type', 'application/json')
        .send('{"__proto__":{"admin":true},"name":"ok"}');
      expect(protoRes.status).toBe(400);
      expect(protoRes.body.error.code).toBe('VALIDATION_ERROR');

      const validRes = await request(app).post('/test-validate').send({ name: 'Booking' });
      expect(validRes.status).toBe(201);
      expect(validRes.body.success).toBe(true);
      expect(validRes.body.requestId).toBeDefined();

      const pageRes = await request(app).get('/test-page');
      expect(pageRes.status).toBe(200);
      expect(pageRes.body.meta).toEqual({ page: 1, limit: 20, total: 42, totalPages: 3 });

      const csrfMissingOrigin = await request(app).post('/test-csrf').send({});
      expect(csrfMissingOrigin.status).toBe(403);
      expect(csrfMissingOrigin.body.error.code).toBe('CSRF_ORIGIN_MISMATCH');

      const csrfBadToken = await request(app)
        .post('/test-csrf')
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', ['csrf_token=abc'])
        .set('X-CSRF-Token', 'def')
        .send({});
      expect(csrfBadToken.status).toBe(403);
      expect(csrfBadToken.body.error.code).toBe('CSRF_TOKEN_INVALID');

      const csrfOk = await request(app)
        .post('/test-csrf')
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', ['csrf_token=match-token'])
        .set('X-CSRF-Token', 'match-token')
        .send({});
      expect(csrfOk.status).toBe(200);
    });

    it('mounts health, ready, openapi.json, raw-body webhooks, and 404 in createApp()', async () => {
      const webhooksRouter = Router();
      webhooksRouter.post('/stripe-test', (req, res) => {
        res.status(200).json({
          isBuffer: Buffer.isBuffer(req.body),
          rawLength: Buffer.isBuffer(req.body) ? req.body.length : 0,
        });
      });

      const app = createApp({ webhooksRouter });

      const healthRes = await request(app).get('/api/v1/health');
      expect(healthRes.status).toBe(200);
      expect(healthRes.body.data.status).toBe('ok');

      const readyRes = await request(app).get('/api/v1/ready');
      expect(readyRes.status).toBe(200);
      expect(readyRes.body.data.db).toBe('up');

      const openApiRes = await request(app).get('/api/v1/openapi.json');
      expect(openApiRes.status).toBe(200);
      expect(openApiRes.body.openapi).toBe('3.1.0');
      expect(openApiRes.body.paths['/health']).toBeDefined();

      const webhookRes = await request(app)
        .post('/api/v1/webhooks/stripe-test')
        .set('Content-Type', 'application/json')
        .send('{"id":"evt_test"}');
      expect(webhookRes.status).toBe(200);
      expect(webhookRes.body).toEqual({ isBuffer: true, rawLength: 17 });

      const notFoundRes = await request(app).get('/api/v1/does-not-exist');
      expect(notFoundRes.status).toBe(404);
      expect(notFoundRes.body.error.code).toBe('RESOURCE_NOT_FOUND');
    });
  });

  describe('MongoDB replica-set transactions, AuditLog & EmailOutbox', () => {
    it('commits and rolls back runInTransaction atomically and bounds transient retries', async () => {
      const tenantId = new Types.ObjectId();
      const actorId = new Types.ObjectId();

      // Atomic commit of AuditLog + EmailOutbox
      await runInTransaction(async (session) => {
        await recordAudit(
          {
            tenantId,
            actorUserId: actorId,
            actorRole: 'TENANT_ADMIN',
            action: 'BOOKING_HOLD_CREATED',
            resourceType: 'Booking',
            resourceId: 'booking-1',
            metadata: { passwordHash: 'must-redact', note: 'safe' },
          },
          session,
        );
        await enqueueEmail(
          {
            tenantId,
            userId: actorId,
            idempotencyKey: 'booking:1:hold_created',
            toEmail: 'Customer@Example.com',
            templateKey: 'BOOKING_HOLD_CREATED',
            templatePayload: {
              customerName: 'Alice <script>alert(1)</script>',
              tenantName: 'Glow Spa',
              bookingCode: 'BK-20260610-AABBCC',
              serviceName: 'Facial',
              providerName: 'Dr. Bob',
              appointmentLocal: '2026-06-10 10:00',
              holdExpiresLocal: '2026-06-10 10:10',
              amountFormatted: '$50.00',
            },
          },
          session,
        );
      });

      const logs = await listTenantAuditLogs(tenantId, {
        fromUtc: new Date(Date.now() - 60_000),
        toUtc: new Date(Date.now() + 60_000),
      });
      expect(logs.total).toBe(1);
      expect(logs.items[0]?.metadata).toEqual({ passwordHash: '[REDACTED]', note: 'safe' });

      const emptyOtherTenant = await listTenantAuditLogs(new Types.ObjectId());
      expect(emptyOtherTenant.total).toBe(0);

      // Aborted transaction writes nothing
      await expect(
        runInTransaction(async (session) => {
          await recordAudit(
            {
              tenantId,
              actorUserId: actorId,
              actorRole: 'CUSTOMER',
              action: 'SHOULD_ROLLBACK',
              resourceType: 'Booking',
              resourceId: 'booking-2',
            },
            session,
          );
          throw new ConflictError('SLOT_ALREADY_CLAIMED', 'Conflict');
        }),
      ).rejects.toThrow('Conflict');

      expect(await AuditLogModel.countDocuments({ action: 'SHOULD_ROLLBACK' })).toBe(0);

      // Transient error retries up to 3 attempts
      let attempts = 0;
      const err112 = Object.assign(new Error('WriteConflict'), { code: 112 });
      expect(isTransientTransactionError(err112)).toBe(true);
      expect(isTransientTransactionError(new ValidationError('no retry'))).toBe(false);
      expect(isDuplicateKeyError({ code: 11000 })).toBe(true);

      const retried = await runInTransaction(
        () => {
          attempts += 1;
          if (attempts < 3) {
            return Promise.reject(err112);
          }
          return Promise.resolve('ok');
        },
        { maxAttempts: 3, baseDelaysMs: [1, 1], maxJitterMs: 0 },
      );
      expect(retried).toBe('ok');
      expect(attempts).toBe(3);

      // Exhausted transient retries throw 503 DATABASE_CONCURRENCY_EXHAUSTED
      await expect(
        runInTransaction(() => Promise.reject(err112), {
          maxAttempts: 3,
          baseDelaysMs: [1, 1],
          maxJitterMs: 0,
        }),
      ).rejects.toMatchObject({
        code: 'DATABASE_CONCURRENCY_EXHAUSTED',
        statusCode: 503,
      });
    });

    it('escapes HTML in email templates, deduplicates enqueueEmail, handles 429/transient/stale locks', async () => {
      const rendered = renderEmailTemplate('BOOKING_CONFIRMED', {
        customerName: '<b>Eve</b>',
        tenantName: 'Spa & Wellness',
        bookingCode: 'BK-1',
        serviceName: 'Massage',
        providerName: 'Sam',
        appointmentLocal: '10:00',
        amountFormatted: '$50.00',
        notes: '<script>xss()</script>',
      });
      expect(rendered.html).toContain('&lt;b&gt;Eve&lt;/b&gt;');
      expect(rendered.html).toContain('&lt;script&gt;xss()&lt;/script&gt;');
      expect(rendered.html).not.toContain('<script>');

      const sender = new MockEmailSender();
      const first = await enqueueEmail({
        idempotencyKey: 'dedup:key:1',
        toEmail: 'user@example.com',
        templateKey: 'REGISTRATION_CONFIRMATION',
        templatePayload: { fullName: 'Jane Doe', tenantName: 'Acme' },
      });
      const second = await enqueueEmail({
        idempotencyKey: 'dedup:key:1',
        toEmail: 'user@example.com',
        templateKey: 'REGISTRATION_CONFIRMATION',
        templatePayload: { fullName: 'Jane Doe', tenantName: 'Acme' },
      });
      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
      expect(await EmailOutboxModel.countDocuments({ idempotencyKey: 'dedup:key:1' })).toBe(1);

      const batch1 = await processDueEmailsBatch({ sender });
      expect(batch1).toEqual({ claimed: 1, sent: 1, retried: 0, deadLettered: 0 });
      expect(sender.sentMessages).toHaveLength(1);

      // 429 quota error reschedules without dead-lettering
      sender.setInterceptor(() => {
        throw new EmailQuotaError('Daily cap hit', 120);
      });
      await enqueueEmail({
        idempotencyKey: 'quota:key:1',
        toEmail: 'user2@example.com',
        templateKey: 'REGISTRATION_CONFIRMATION',
        templatePayload: { fullName: 'Bob' },
      });
      const quotaBatch = await processDueEmailsBatch({ sender });
      expect(quotaBatch.retried).toBe(1);
      const quotaDoc = await EmailOutboxModel.findOne({ idempotencyKey: 'quota:key:1' });
      expect(quotaDoc?.status).toBe('PENDING');
      expect(quotaDoc?.attempts).toBe(1);

      // Permanent error moves to FAILED_DEAD_LETTER immediately
      sender.setInterceptor(() => {
        throw new EmailPermanentError('Invalid recipient', 400);
      });
      await enqueueEmail({
        idempotencyKey: 'perm:key:1',
        toEmail: 'bad@example.com',
        templateKey: 'REGISTRATION_CONFIRMATION',
        templatePayload: { fullName: 'Bad' },
      });
      const permBatch = await processDueEmailsBatch({ sender });
      expect(permBatch.deadLettered).toBe(1);
      const permDoc = await EmailOutboxModel.findOne({ idempotencyKey: 'perm:key:1' });
      expect(permDoc?.status).toBe('FAILED_DEAD_LETTER');

      // Transient error exponential backoff + stale lock recovery
      sender.setInterceptor(() => {
        throw new EmailTransientError('Upstream 502', 502);
      });
      const stale = await enqueueEmail({
        idempotencyKey: 'stale:key:1',
        toEmail: 'stale@example.com',
        templateKey: 'REGISTRATION_CONFIRMATION',
        templatePayload: { fullName: 'Stale' },
      });
      await EmailOutboxModel.updateOne(
        { _id: stale.outbox._id },
        {
          $set: {
            status: 'PROCESSING',
            lockOwner: 'crashed-pod',
            lockedUntil: new Date(Date.now() - 10_000),
          },
        },
      );
      const recovered = await recoverStaleEmailLocks();
      expect(recovered.recoveredCount).toBe(1);
      const recoveredDoc = await EmailOutboxModel.findById(stale.outbox._id);
      expect(recoveredDoc?.status).toBe('PENDING');
      expect(mongoose.connection.readyState).toBe(1);
    });
  });
});
