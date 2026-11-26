import { Ratelimit } from '@upstash/ratelimit';
import { Redis as UpstashRedis } from '@upstash/redis';
import type { Request, RequestHandler } from 'express';
import Redis from 'ioredis';
import { env } from './env';
import { RateLimitError } from './errors';
import { logger } from './logger';

export type RateLimitTier =
  'authStrict' | 'authSession' | 'bookingWrite' | 'publicRead' | 'webhookBurst' | 'adminAnalytics';

export interface TierConfig {
  limit: number;
  windowMs: number;
}

export const RATE_LIMIT_TIERS: Readonly<Record<RateLimitTier, TierConfig>> = {
  authStrict: { limit: 10, windowMs: 15 * 60 * 1000 },
  authSession: { limit: 30, windowMs: 15 * 60 * 1000 },
  bookingWrite: { limit: 15, windowMs: 60 * 1000 },
  publicRead: { limit: 90, windowMs: 60 * 1000 },
  webhookBurst: { limit: 300, windowMs: 60 * 1000 },
  adminAnalytics: { limit: 30, windowMs: 60 * 1000 },
};

export type RateLimitBackend = 'upstash' | 'ioredis' | 'memory';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
  backend: RateLimitBackend;
}

export interface RateLimitStore {
  consume(tier: RateLimitTier, key: string): Promise<RateLimitResult>;
  ping(): Promise<'up' | 'fallback'>;
  close(): Promise<void>;
  getCachedJson<T>(key: string): Promise<T | null>;
  setCachedJson(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  deleteCacheKey(key: string): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 800;
const DEFAULT_CIRCUIT_OPEN_MS = 30_000;
const MAX_IN_MEMORY_KEYS = 10_000;

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export class InMemorySlidingWindowStore implements RateLimitStore {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxKeys: number;

  constructor(maxKeys: number = MAX_IN_MEMORY_KEYS) {
    this.maxKeys = maxKeys;
  }

  public get size(): number {
    return this.buckets.size;
  }

  public consume(tier: RateLimitTier, key: string): Promise<RateLimitResult> {
    const config = RATE_LIMIT_TIERS[tier];
    const now = Date.now();
    const windowStart = now - config.windowMs;
    const compositeKey = `${tier}:${key}`;

    const existing = this.buckets.get(compositeKey) ?? [];
    const active = existing.filter((ts) => ts > windowStart);

    if (active.length === 0) {
      this.buckets.delete(compositeKey);
    }

    if (active.length >= config.limit) {
      this.buckets.set(compositeKey, active);
      const oldest = active[0] ?? now;
      const resetAtMs = oldest + config.windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - now) / 1000));
      return Promise.resolve({
        allowed: false,
        limit: config.limit,
        remaining: 0,
        resetAtMs,
        retryAfterSeconds,
        backend: 'memory',
      });
    }

    if (!this.buckets.has(compositeKey) && this.buckets.size >= this.maxKeys) {
      this.evictOldest(now);
    }

    active.push(now);
    // Re-insert so Map iteration order tracks most-recently-updated entries
    this.buckets.delete(compositeKey);
    this.buckets.set(compositeKey, active);

    const oldest = active[0] ?? now;
    const resetAtMs = oldest + config.windowMs;

    return Promise.resolve({
      allowed: true,
      limit: config.limit,
      remaining: Math.max(0, config.limit - active.length),
      resetAtMs,
      retryAfterSeconds: 0,
      backend: 'memory',
    });
  }

  public ping(): Promise<'up' | 'fallback'> {
    return Promise.resolve('fallback');
  }

  public close(): Promise<void> {
    this.buckets.clear();
    return Promise.resolve();
  }

  public getCachedJson<T>(_key: string): Promise<T | null> {
    return Promise.resolve(null);
  }

  public setCachedJson(_key: string, _value: unknown, _ttlSeconds: number): Promise<void> {
    return Promise.resolve();
  }

  public deleteCacheKey(_key: string): Promise<void> {
    return Promise.resolve();
  }

  private evictOldest(now: number): void {
    // First pass: remove keys whose entries are completely expired
    for (const [k, timestamps] of this.buckets) {
      const tierName = k.split(':', 1)[0] as RateLimitTier;
      const cfg = RATE_LIMIT_TIERS[tierName];
      const windowMs = cfg ? cfg.windowMs : 15 * 60 * 1000;
      const latest = timestamps[timestamps.length - 1] ?? 0;
      if (latest <= now - windowMs) {
        this.buckets.delete(k);
        if (this.buckets.size < this.maxKeys) {
          return;
        }
      }
    }

    // Second pass: drop oldest keys if still at capacity
    while (this.buckets.size >= this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }
}

export class UpstashRateLimitStore implements RateLimitStore {
  private readonly redis: UpstashRedis;
  private readonly limiters: Record<RateLimitTier, Ratelimit>;
  private readonly fallback = new InMemorySlidingWindowStore();
  private readonly timeoutMs: number;
  private readonly circuitOpenDurationMs: number;
  private circuitOpenUntil = 0;

  constructor(options: {
    url: string;
    token: string;
    timeoutMs?: number;
    circuitOpenDurationMs?: number;
  }) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.circuitOpenDurationMs = options.circuitOpenDurationMs ?? DEFAULT_CIRCUIT_OPEN_MS;
    this.redis = new UpstashRedis({ url: options.url, token: options.token });

    const createLimiter = (tier: RateLimitTier): Ratelimit => {
      const cfg = RATE_LIMIT_TIERS[tier];
      const windowSeconds = Math.ceil(cfg.windowMs / 1000);
      return new Ratelimit({
        redis: this.redis,
        limiter: Ratelimit.slidingWindow(cfg.limit, `${windowSeconds} s`),
        ephemeralCache: new Map<string, number>(),
        prefix: `rl:${tier}`,
      });
    };

    this.limiters = {
      authStrict: createLimiter('authStrict'),
      authSession: createLimiter('authSession'),
      bookingWrite: createLimiter('bookingWrite'),
      publicRead: createLimiter('publicRead'),
      webhookBurst: createLimiter('webhookBurst'),
      adminAnalytics: createLimiter('adminAnalytics'),
    };
  }

  public async consume(tier: RateLimitTier, key: string): Promise<RateLimitResult> {
    const now = Date.now();
    if (now < this.circuitOpenUntil) {
      return this.fallback.consume(tier, key);
    }

    try {
      const response = await withTimeout(
        this.limiters[tier].limit(key),
        this.timeoutMs,
        'Upstash ratelimit',
      );

      const resetAtMs = response.reset;
      const retryAfterSeconds = response.success
        ? 0
        : Math.max(1, Math.ceil((resetAtMs - now) / 1000));

      return {
        allowed: response.success,
        limit: response.limit,
        remaining: Math.max(0, response.remaining),
        resetAtMs,
        retryAfterSeconds,
        backend: 'upstash',
      };
    } catch (err) {
      this.openCircuit(err, 'Upstash rate limiter failed; switching to in-memory fallback');
      return this.fallback.consume(tier, key);
    }
  }

  public async ping(): Promise<'up' | 'fallback'> {
    if (Date.now() < this.circuitOpenUntil) {
      return 'fallback';
    }
    try {
      await withTimeout(this.redis.ping(), this.timeoutMs, 'Upstash ping');
      return 'up';
    } catch (err) {
      this.openCircuit(err, 'Upstash ping failed');
      return 'fallback';
    }
  }

  public async close(): Promise<void> {
    await this.fallback.close();
  }

  public async getCachedJson<T>(key: string): Promise<T | null> {
    if (Date.now() < this.circuitOpenUntil) return null;
    try {
      const value = await withTimeout(this.redis.get<T>(key), this.timeoutMs, 'Upstash get');
      return value ?? null;
    } catch (err) {
      this.openCircuit(err, 'Upstash cache get failed');
      return null;
    }
  }

  public async setCachedJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    if (Date.now() < this.circuitOpenUntil) return;
    try {
      await withTimeout(
        this.redis.set(key, value, { ex: ttlSeconds }),
        this.timeoutMs,
        'Upstash set',
      );
    } catch (err) {
      this.openCircuit(err, 'Upstash cache set failed');
    }
  }

  public async deleteCacheKey(key: string): Promise<void> {
    if (Date.now() < this.circuitOpenUntil) return;
    try {
      await withTimeout(this.redis.del(key), this.timeoutMs, 'Upstash del');
    } catch (err) {
      this.openCircuit(err, 'Upstash cache del failed');
    }
  }

  private openCircuit(err: unknown, message: string): void {
    this.circuitOpenUntil = Date.now() + this.circuitOpenDurationMs;
    logger.warn({ err, circuitOpenMs: this.circuitOpenDurationMs }, message);
  }
}

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local current = redis.call('ZCARD', key)

if current >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local resetAt = now + window
  if oldest[2] ~= nil then
    resetAt = tonumber(oldest[2]) + window
  end
  return {0, 0, resetAt}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local resetAt = now + window
if oldest[2] ~= nil then
  resetAt = tonumber(oldest[2]) + window
end
return {1, limit - (current + 1), resetAt}
`;

export class IoRedisRateLimitStore implements RateLimitStore {
  private readonly client: Redis;
  private readonly fallback = new InMemorySlidingWindowStore();
  private readonly keyPrefix: string;
  private readonly timeoutMs: number;
  private readonly circuitOpenDurationMs: number;
  private circuitOpenUntil = 0;
  private seq = 0;

  constructor(options: {
    redisUrl: string;
    keyPrefix?: string;
    timeoutMs?: number;
    circuitOpenDurationMs?: number;
  }) {
    this.keyPrefix = options.keyPrefix ?? 'rl:';
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.circuitOpenDurationMs = options.circuitOpenDurationMs ?? DEFAULT_CIRCUIT_OPEN_MS;

    this.client = new Redis(options.redisUrl, {
      connectTimeout: this.timeoutMs,
      commandTimeout: this.timeoutMs,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: true,
    });

    this.client.on('error', (err) => {
      if (Date.now() >= this.circuitOpenUntil) {
        this.openCircuit(err, 'ioredis connection error');
      }
    });
  }

  public async consume(tier: RateLimitTier, key: string): Promise<RateLimitResult> {
    const now = Date.now();
    if (now < this.circuitOpenUntil) {
      return this.fallback.consume(tier, key);
    }

    const cfg = RATE_LIMIT_TIERS[tier];
    const redisKey = `${this.keyPrefix}${tier}:${key}`;
    this.seq = (this.seq + 1) % 1_000_000;
    const member = `${now}:${this.seq}`;

    try {
      await this.ensureConnected();
      const raw = (await withTimeout(
        this.client.eval(SLIDING_WINDOW_LUA, 1, redisKey, now, cfg.windowMs, cfg.limit, member),
        this.timeoutMs,
        'ioredis ratelimit',
      )) as [number, number, number];

      const allowed = raw[0] === 1;
      const remaining = Math.max(0, Number(raw[1] ?? 0));
      const resetAtMs = Number(raw[2] ?? now + cfg.windowMs);
      const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil((resetAtMs - now) / 1000));

      return {
        allowed,
        limit: cfg.limit,
        remaining,
        resetAtMs,
        retryAfterSeconds,
        backend: 'ioredis',
      };
    } catch (err) {
      this.openCircuit(err, 'ioredis rate limiter failed; switching to in-memory fallback');
      return this.fallback.consume(tier, key);
    }
  }

  public async ping(): Promise<'up' | 'fallback'> {
    if (Date.now() < this.circuitOpenUntil) {
      return 'fallback';
    }
    try {
      await this.ensureConnected();
      const res = await withTimeout(this.client.ping(), this.timeoutMs, 'ioredis ping');
      return res === 'PONG' ? 'up' : 'fallback';
    } catch (err) {
      this.openCircuit(err, 'ioredis ping failed');
      return 'fallback';
    }
  }

  public async close(): Promise<void> {
    await this.fallback.close();
    try {
      if (this.client.status !== 'end') {
        await this.client.quit();
      }
    } catch {
      this.client.disconnect();
    }
  }

  public async getCachedJson<T>(key: string): Promise<T | null> {
    if (Date.now() < this.circuitOpenUntil) return null;
    try {
      await this.ensureConnected();
      const raw = await withTimeout(
        this.client.get(`${this.keyPrefix}cache:${key}`),
        this.timeoutMs,
        'ioredis get',
      );
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch (err) {
      this.openCircuit(err, 'ioredis cache get failed');
      return null;
    }
  }

  public async setCachedJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    if (Date.now() < this.circuitOpenUntil) return;
    try {
      await this.ensureConnected();
      await withTimeout(
        this.client.set(`${this.keyPrefix}cache:${key}`, JSON.stringify(value), 'EX', ttlSeconds),
        this.timeoutMs,
        'ioredis set',
      );
    } catch (err) {
      this.openCircuit(err, 'ioredis cache set failed');
    }
  }

  public async deleteCacheKey(key: string): Promise<void> {
    if (Date.now() < this.circuitOpenUntil) return;
    try {
      await this.ensureConnected();
      await withTimeout(
        this.client.del(`${this.keyPrefix}cache:${key}`),
        this.timeoutMs,
        'ioredis del',
      );
    } catch (err) {
      this.openCircuit(err, 'ioredis cache del failed');
    }
  }

  private async ensureConnected(): Promise<void> {
    if (this.client.status === 'ready') {
      return;
    }
    if (this.client.status === 'wait') {
      await withTimeout(this.client.connect(), this.timeoutMs, 'ioredis connect');
      return;
    }
    if (this.client.status === 'end' || this.client.status === 'close') {
      throw new Error(`ioredis client not available (status=${this.client.status})`);
    }
  }

  private openCircuit(err: unknown, message: string): void {
    this.circuitOpenUntil = Date.now() + this.circuitOpenDurationMs;
    logger.warn({ err, circuitOpenMs: this.circuitOpenDurationMs }, message);
  }
}

export function createRateLimitStore(): RateLimitStore {
  if (env.RATE_LIMIT_STORE === 'memory') {
    return new InMemorySlidingWindowStore();
  }

  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) {
    return new UpstashRateLimitStore({
      url: env.UPSTASH_REDIS_REST_URL,
      token: env.UPSTASH_REDIS_REST_TOKEN,
    });
  }

  if (env.REDIS_URL) {
    return new IoRedisRateLimitStore({
      redisUrl: env.REDIS_URL,
    });
  }

  logger.warn('RATE_LIMIT_STORE=redis configured without credentials; using in-memory store');
  return new InMemorySlidingWindowStore();
}

let activeStore: RateLimitStore | null = null;

export function getRateLimitStore(): RateLimitStore {
  if (!activeStore) {
    activeStore = createRateLimitStore();
  }
  return activeStore;
}

export function setRateLimitStore(store: RateLimitStore): void {
  activeStore = store;
}

export async function closeRateLimitStore(): Promise<void> {
  if (activeStore) {
    await activeStore.close();
    activeStore = null;
  }
}

export function createRateLimitMiddleware(
  tier: RateLimitTier,
  keyExtractor: (req: Request) => string = (req) => req.ip || 'unknown',
): RequestHandler {
  return (req, res, next) => {
    const store = getRateLimitStore();
    const key = keyExtractor(req);

    store
      .consume(tier, key)
      .then((result) => {
        res.setHeader('X-RateLimit-Limit', String(result.limit));
        res.setHeader('X-RateLimit-Remaining', String(result.remaining));
        res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAtMs / 1000)));

        if (!result.allowed) {
          res.setHeader('Retry-After', String(result.retryAfterSeconds));
          next(new RateLimitError(result.retryAfterSeconds));
          return;
        }
        next();
      })
      .catch(next);
  };
}
