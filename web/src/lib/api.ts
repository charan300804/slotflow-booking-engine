export interface ApiErrorDetail {
  field: string;
  issue: string;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: ApiErrorDetail[];
  public readonly retryable: boolean;
  public readonly requestId?: string;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    details?: ApiErrorDetail[];
    retryable?: boolean;
    requestId?: string;
  }) {
    super(params.message);
    this.name = 'ApiError';
    this.status = params.status;
    this.code = params.code;
    this.details = params.details;
    this.retryable = params.retryable ?? false;
    this.requestId = params.requestId;
  }
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

interface SuccessEnvelope<T> {
  success: true;
  data: T;
  meta?: PaginationMeta;
  requestId?: string;
}

interface ErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    details?: ApiErrorDetail[];
    retryable?: boolean;
  };
  requestId?: string;
}

export interface ApiFetchOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  skipAuth?: boolean;
  skipRefreshRetry?: boolean;
  tenantId?: string;
  tenantSlug?: string;
  idempotencyKey?: string;
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? '';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// In-memory access token ONLY — never persisted in localStorage or sessionStorage.
let accessToken: string | null = null;
let refreshPromise: Promise<string | null> | null = null;
let csrfBootstrapPromise: Promise<string | null> | null = null;

export function getAccessToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function getCsrfTokenFromCookie(): string | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const match = document.cookie
    .split('; ')
    .find((entry) => entry.startsWith('csrf_token='));
  if (!match) {
    return null;
  }
  const value = match.slice('csrf_token='.length);
  return value ? decodeURIComponent(value) : null;
}

function buildUrl(path: string): string {
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (API_BASE_URL.endsWith('/api/v1') && normalized.startsWith('/api/v1')) {
    return `${API_BASE_URL}${normalized.slice('/api/v1'.length)}`;
  }
  return `${API_BASE_URL}${normalized}`;
}

export async function ensureCsrfToken(): Promise<string | null> {
  const existing = getCsrfTokenFromCookie();
  if (existing) {
    return existing;
  }

  if (csrfBootstrapPromise) {
    return csrfBootstrapPromise;
  }

  csrfBootstrapPromise = (async () => {
    try {
      const response = await fetch(buildUrl('/api/v1/auth/csrf'), {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) {
        return getCsrfTokenFromCookie();
      }
      const payload = (await response.json().catch(() => null)) as
        | SuccessEnvelope<{ csrfToken?: string }>
        | null;
      return getCsrfTokenFromCookie() ?? payload?.data?.csrfToken ?? null;
    } catch {
      return getCsrfTokenFromCookie();
    } finally {
      csrfBootstrapPromise = null;
    }
  })();

  return csrfBootstrapPromise;
}

export async function refreshAccessToken(): Promise<string | null> {
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = (async () => {
    const csrfToken = (await ensureCsrfToken()) ?? getCsrfTokenFromCookie();
    if (!csrfToken) {
      setAccessToken(null);
      return null;
    }

    try {
      const response = await fetch(buildUrl('/api/v1/auth/refresh'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-CSRF-Token': csrfToken,
        },
      });

      if (!response.ok) {
        setAccessToken(null);
        return null;
      }

      const payload = (await response.json()) as SuccessEnvelope<{ accessToken: string }>;
      const nextToken = payload?.data?.accessToken ?? null;
      setAccessToken(nextToken);
      return nextToken;
    } catch {
      setAccessToken(null);
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

async function executeRequest<T>(
  path: string,
  options: ApiFetchOptions,
  isRetry: boolean,
): Promise<{ data: T; meta?: PaginationMeta }> {
  const method = (options.method ?? 'GET').toUpperCase();
  const headers = new Headers(options.headers);

  if (!options.skipAuth && accessToken) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }

  if (MUTATING_METHODS.has(method) && !headers.has('X-CSRF-Token')) {
    const csrfToken = getCsrfTokenFromCookie() ?? (await ensureCsrfToken());
    if (csrfToken) {
      headers.set('X-CSRF-Token', csrfToken);
    }
  }

  if (options.tenantId && !headers.has('X-Tenant-Id')) {
    headers.set('X-Tenant-Id', options.tenantId);
  }
  if (options.tenantSlug && !headers.has('X-Tenant-Slug')) {
    headers.set('X-Tenant-Slug', options.tenantSlug);
  }
  if (options.idempotencyKey && !headers.has('Idempotency-Key')) {
    headers.set('Idempotency-Key', options.idempotencyKey);
  }

  let bodyInit: BodyInit | undefined;
  if (options.body !== undefined) {
    if (
      typeof options.body === 'string' ||
      options.body instanceof FormData ||
      options.body instanceof Blob ||
      options.body instanceof URLSearchParams
    ) {
      bodyInit = options.body;
    } else {
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      bodyInit = JSON.stringify(options.body);
    }
  }

  const response = await fetch(buildUrl(path), {
    ...options,
    method,
    headers,
    body: bodyInit,
    credentials: 'include',
  });

  if (
    response.status === 401 &&
    !isRetry &&
    !options.skipAuth &&
    !options.skipRefreshRetry
  ) {
    const nextToken = await refreshAccessToken();
    if (nextToken) {
      return executeRequest<T>(path, options, true);
    }
  }

  if (response.status === 204) {
    return { data: undefined as T };
  }

  const contentType = response.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json');
  const rawPayload = isJson ? ((await response.json()) as SuccessEnvelope<T> | ErrorEnvelope) : null;

  if (!response.ok || (rawPayload && rawPayload.success === false)) {
    const errBody = rawPayload && rawPayload.success === false ? rawPayload.error : undefined;
    throw new ApiError({
      status: response.status,
      code: errBody?.code ?? `HTTP_${response.status}`,
      message: errBody?.message ?? (response.statusText || 'Request failed'),
      details: errBody?.details,
      retryable: errBody?.retryable ?? response.status >= 500,
      requestId: rawPayload?.requestId,
    });
  }

  if (!rawPayload || rawPayload.success !== true) {
    throw new ApiError({
      status: response.status,
      code: 'INVALID_RESPONSE',
      message: 'Unexpected response format from server',
    });
  }

  return { data: rawPayload.data, meta: rawPayload.meta };
}

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const result = await executeRequest<T>(path, options, false);
  return result.data;
}

export async function apiFetchPaginated<T>(
  path: string,
  options: ApiFetchOptions = {},
): Promise<{ data: T[]; meta: PaginationMeta }> {
  const result = await executeRequest<T[]>(path, options, false);
  return {
    data: result.data,
    meta: result.meta ?? {
      page: 1,
      limit: result.data.length || 20,
      total: result.data.length,
      totalPages: 1,
    },
  };
}
