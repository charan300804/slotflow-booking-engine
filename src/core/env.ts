import dotenv from 'dotenv';
import { z } from 'zod';

if (process.env.NODE_ENV !== 'test') {
  dotenv.config({ override: false });
}

const emptyToUndefined = (val: unknown): unknown => {
  if (typeof val === 'string' && val.trim() === '') {
    return undefined;
  }
  return val;
};

const booleanFromString = (defaultVal: boolean) =>
  z.preprocess((val) => {
    if (val === undefined || val === null || val === '') {
      return defaultVal;
    }
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1') return true;
      if (normalized === 'false' || normalized === '0') return false;
    }
    return val;
  }, z.boolean());

const TEST_DEFAULTS: Record<string, string> = {
  APP_INSTANCE_ID: 'test-instance-1',
  RUN_EMBEDDED_WORKER: 'false',
  CORS_ORIGINS: 'http://localhost:5173',
  TRUST_PROXY: '1',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/saas_booking_test?replicaSet=rs0',
  MONGODB_MAX_POOL_SIZE: '10',
  JWT_ACCESS_SECRET: 'test_access_secret_0123456789abcdef0123456789abcdef0123456789abcdef',
  JWT_ACCESS_EXPIRES_IN: '15m',
  JWT_ACTION_SECRET: 'test_action_secret_fedcba9876543210fedcba9876543210fedcba9876543210',
  REFRESH_TOKEN_TTL_DAYS: '7',
  REFRESH_FAMILY_MAX_DAYS: '30',
  COOKIE_SECURE: 'false',
  COOKIE_SAME_SITE: 'lax',
  RATE_LIMIT_STORE: 'memory',
  STRIPE_SECRET_KEY: 'sk_test_mock_key_for_tests',
  STRIPE_WEBHOOK_SECRET: 'whsec_test_mock_secret_for_tests',
  RAZORPAY_KEY_ID: 'rzp_test_mock_id',
  RAZORPAY_KEY_SECRET: 'rzp_test_mock_secret',
  RAZORPAY_WEBHOOK_SECRET: 'rzp_test_mock_webhook_secret',
  EMAIL_PROVIDER: 'mock',
  EMAIL_FROM: 'Bookings <no-reply@example.com>',
};

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
    APP_INSTANCE_ID: z.string().trim().min(1).default('local-dev-1'),
    RUN_EMBEDDED_WORKER: booleanFromString(true),
    CORS_ORIGINS: z
      .string()
      .trim()
      .min(1)
      .transform((raw) =>
        raw
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item.length > 0),
      ),
    TRUST_PROXY: z.union([z.coerce.number().int().min(0), z.boolean()]).default(1),
    MONGODB_URI: z
      .string()
      .trim()
      .refine(
        (uri) => uri.startsWith('mongodb://') || uri.startsWith('mongodb+srv://'),
        'MONGODB_URI must start with mongodb:// or mongodb+srv://',
      ),
    MONGODB_MAX_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
    JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    JWT_ACCESS_EXPIRES_IN: z.string().trim().min(2).default('15m'),
    JWT_ACTION_SECRET: z.string().min(32, 'JWT_ACTION_SECRET must be at least 32 characters'),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    REFRESH_FAMILY_MAX_DAYS: z.coerce.number().int().min(1).max(180).default(30),
    COOKIE_SECURE: z.preprocess(emptyToUndefined, booleanFromString(false).optional()),
    COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
    COOKIE_DOMAIN: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    RATE_LIMIT_STORE: z.enum(['redis', 'memory']).default('redis'),
    UPSTASH_REDIS_REST_URL: z.preprocess(
      emptyToUndefined,
      z.string().url('UPSTASH_REDIS_REST_URL must be a valid URL').optional(),
    ),
    UPSTASH_REDIS_REST_TOKEN: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    REDIS_URL: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    STRIPE_SECRET_KEY: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    STRIPE_WEBHOOK_SECRET: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    RAZORPAY_KEY_ID: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    RAZORPAY_KEY_SECRET: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    RAZORPAY_WEBHOOK_SECRET: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    EMAIL_PROVIDER: z.enum(['mock', 'resend', 'brevo']).default('mock'),
    EMAIL_FROM: z.string().trim().min(3).default('Bookings <no-reply@example.com>'),
    RESEND_API_KEY: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    BREVO_API_KEY: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
  })
  .superRefine((data, ctx) => {
    if (data.JWT_ACCESS_SECRET === data.JWT_ACTION_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_ACTION_SECRET'],
        message: 'JWT_ACTION_SECRET must be distinct from JWT_ACCESS_SECRET',
      });
    }

    if (data.CORS_ORIGINS.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CORS_ORIGINS'],
        message: 'CORS_ORIGINS must include at least one explicit origin',
      });
    }

    for (const origin of data.CORS_ORIGINS) {
      if (origin === '*') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CORS_ORIGINS'],
          message: 'Wildcard "*" is forbidden in CORS_ORIGINS when credentials are enabled',
        });
      } else {
        try {
          const parsed = new URL(origin);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['CORS_ORIGINS'],
              message: `Origin ${origin} must use http: or https:`,
            });
          }
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['CORS_ORIGINS'],
            message: `Invalid CORS origin URL: ${origin}`,
          });
        }
      }
    }

    if (Boolean(data.UPSTASH_REDIS_REST_URL) !== Boolean(data.UPSTASH_REDIS_REST_TOKEN)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['UPSTASH_REDIS_REST_TOKEN'],
        message:
          'UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must either both be set or both omitted',
      });
    }

    if (data.NODE_ENV === 'production') {
      if (data.JWT_ACCESS_SECRET.startsWith('replace_with_')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_ACCESS_SECRET'],
          message: 'Placeholder JWT_ACCESS_SECRET is forbidden in production',
        });
      }
      if (data.JWT_ACTION_SECRET.startsWith('replace_with_')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_ACTION_SECRET'],
          message: 'Placeholder JWT_ACTION_SECRET is forbidden in production',
        });
      }
      if (data.COOKIE_SAME_SITE === 'none' && data.COOKIE_SECURE === false) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['COOKIE_SECURE'],
          message: 'COOKIE_SECURE must be true when COOKIE_SAME_SITE is none in production',
        });
      }
      if (data.EMAIL_PROVIDER === 'resend' && !data.RESEND_API_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['RESEND_API_KEY'],
          message: 'RESEND_API_KEY is required when EMAIL_PROVIDER=resend in production',
        });
      }
      if (data.EMAIL_PROVIDER === 'brevo' && !data.BREVO_API_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['BREVO_API_KEY'],
          message: 'BREVO_API_KEY is required when EMAIL_PROVIDER=brevo in production',
        });
      }
    }
  });

export type AppEnv = Readonly<
  Omit<z.infer<typeof envSchema>, 'COOKIE_SECURE' | 'LOG_LEVEL'> & {
    COOKIE_SECURE: boolean;
    LOG_LEVEL: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  }
>;

export function loadEnv(sourceEnv: NodeJS.ProcessEnv = process.env): AppEnv {
  const nodeEnv = sourceEnv.NODE_ENV ?? 'development';
  const mergedInput: Record<string, unknown> =
    nodeEnv === 'test'
      ? {
          ...TEST_DEFAULTS,
          ...Object.fromEntries(
            Object.entries(sourceEnv).filter(([, v]) => v !== undefined && v !== ''),
          ),
          NODE_ENV: 'test',
        }
      : { ...sourceEnv };

  const parsed = envSchema.safeParse(mergedInput);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }

  const data = parsed.data;
  const cookieSecure = data.COOKIE_SECURE ?? data.NODE_ENV === 'production';
  const logLevel = data.LOG_LEVEL ?? (data.NODE_ENV === 'test' ? 'silent' : 'info');

  return Object.freeze({
    ...data,
    CORS_ORIGINS: Object.freeze([...data.CORS_ORIGINS]) as unknown as string[],
    COOKIE_SECURE: cookieSecure,
    LOG_LEVEL: logLevel,
  });
}

function maskConnectionUri(uri: string | undefined): string | undefined {
  if (!uri) return undefined;
  return uri.replace(/:\/\/([^:@/]+):([^@/]+)@/, '://$1:[REDACTED]@');
}

export interface RedactedEnvSummary {
  NODE_ENV: string;
  PORT: number;
  LOG_LEVEL: string;
  APP_INSTANCE_ID: string;
  RUN_EMBEDDED_WORKER: boolean;
  CORS_ORIGINS: readonly string[];
  TRUST_PROXY: number | boolean;
  MONGODB_URI: string | undefined;
  MONGODB_MAX_POOL_SIZE: number;
  JWT_ACCESS_EXPIRES_IN: string;
  REFRESH_TOKEN_TTL_DAYS: number;
  REFRESH_FAMILY_MAX_DAYS: number;
  COOKIE_SECURE: boolean;
  COOKIE_SAME_SITE: string;
  COOKIE_DOMAIN: string | undefined;
  RATE_LIMIT_STORE: string;
  UPSTASH_REDIS_CONFIGURED: boolean;
  REDIS_URL: string | undefined;
  STRIPE_CONFIGURED: boolean;
  RAZORPAY_CONFIGURED: boolean;
  EMAIL_PROVIDER: string;
  EMAIL_FROM: string;
  RESEND_CONFIGURED: boolean;
  BREVO_CONFIGURED: boolean;
}

export function getRedactedEnvSummary(config: AppEnv = env): RedactedEnvSummary {
  return {
    NODE_ENV: config.NODE_ENV,
    PORT: config.PORT,
    LOG_LEVEL: config.LOG_LEVEL,
    APP_INSTANCE_ID: config.APP_INSTANCE_ID,
    RUN_EMBEDDED_WORKER: config.RUN_EMBEDDED_WORKER,
    CORS_ORIGINS: config.CORS_ORIGINS,
    TRUST_PROXY: config.TRUST_PROXY,
    MONGODB_URI: maskConnectionUri(config.MONGODB_URI),
    MONGODB_MAX_POOL_SIZE: config.MONGODB_MAX_POOL_SIZE,
    JWT_ACCESS_EXPIRES_IN: config.JWT_ACCESS_EXPIRES_IN,
    REFRESH_TOKEN_TTL_DAYS: config.REFRESH_TOKEN_TTL_DAYS,
    REFRESH_FAMILY_MAX_DAYS: config.REFRESH_FAMILY_MAX_DAYS,
    COOKIE_SECURE: config.COOKIE_SECURE,
    COOKIE_SAME_SITE: config.COOKIE_SAME_SITE,
    COOKIE_DOMAIN: config.COOKIE_DOMAIN,
    RATE_LIMIT_STORE: config.RATE_LIMIT_STORE,
    UPSTASH_REDIS_CONFIGURED: Boolean(
      config.UPSTASH_REDIS_REST_URL && config.UPSTASH_REDIS_REST_TOKEN,
    ),
    REDIS_URL: maskConnectionUri(config.REDIS_URL),
    STRIPE_CONFIGURED: Boolean(config.STRIPE_SECRET_KEY && config.STRIPE_WEBHOOK_SECRET),
    RAZORPAY_CONFIGURED: Boolean(
      config.RAZORPAY_KEY_ID && config.RAZORPAY_KEY_SECRET && config.RAZORPAY_WEBHOOK_SECRET,
    ),
    EMAIL_PROVIDER: config.EMAIL_PROVIDER,
    EMAIL_FROM: config.EMAIL_FROM,
    RESEND_CONFIGURED: Boolean(config.RESEND_API_KEY),
    BREVO_CONFIGURED: Boolean(config.BREVO_API_KEY),
  };
}

export const env: AppEnv = loadEnv();
