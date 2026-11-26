# Security, Multi-Tenancy, Payments & Worker Design

> Aligned with [architecture.md](./architecture.md) and [database-design.md](./database-design.md). Covers multi-tenant isolation, RBAC, authentication/sessions, HTTP/CSRF/CORS security, Razorpay + Stripe test-mode payment state machines, raw-body webhooks, late-payment reconciliation, Socket.IO security, and `EmailOutbox` worker hardening.

---

## 1. Multi-Tenant Isolation & RBAC

### 1.1 Role Model (4 Server-Enforced Roles)

Access control operates across two layers—global platform identity (`User.platformRole`) and per-workspace membership (`TenantMembership.role`):

| Role | Scope | Source of Truth | Typical Actor |
| :--- | :--- | :--- | :--- |
| `PLATFORM_SUPER_ADMIN` | Global platform | `User.platformRole === 'PLATFORM_SUPER_ADMIN'` | SaaS operator provisioning/suspending tenants, inspecting platform health/metrics |
| `TENANT_ADMIN` | Single `Tenant` | `TenantMembership { tenantId, userId, role: 'TENANT_ADMIN', status: 'ACTIVE' }` | Business owner / operations manager |
| `PROVIDER` | Single `Tenant` + own `ProviderProfile` | `TenantMembership { tenantId, userId, role: 'PROVIDER', status: 'ACTIVE' }` + `ProviderProfile { tenantId, userId }` | Staff practitioner / consultant |
| `CUSTOMER` | Single `Tenant` + own bookings | `TenantMembership { tenantId, userId, role: 'CUSTOMER', status: 'ACTIVE' }` | End customer booking appointments |

**Solo-Practitioner Rule**: A `TENANT_ADMIN` who also delivers services holds a single `TenantMembership` (`role: 'TENANT_ADMIN'`) and an active `ProviderProfile` in that tenant. Privilege checks grant `TENANT_ADMIN` capabilities plus provider self-management when a `ProviderProfile` exists for `(tenantId, userId)`.

### 1.2 Tenant Resolution & Anti-Spoofing Rules

1. **Public Tenant Routes (`/api/v1/t/:tenantSlug/...`)**:
   - Normalize `tenantSlug` (`trim().toLowerCase()`), validate against `^[a-z0-9-]{3,50}$`, reject reserved slugs (`api`, `admin`, `auth`, `webhooks`, `health`, `ready`, `docs`, `platform`).
   - Look up `Tenant` by `{ slug }` (optionally cached in Upstash Redis for `60s` TTL for `ACTIVE` status/timezone/currency metadata).
   - Reject `404 TENANT_NOT_FOUND` if missing, or `403 TENANT_SUSPENDED` if `Tenant.status !== 'ACTIVE'`.
   - Attach immutable `req.tenant = { _id, slug, timezone, currency, bookingSettings, paymentConfig }` to the request context.

2. **Authenticated Tenant-Scoped Routes**:
   - **Path-scoped admin/staff routes** (`/api/v1/tenants/:tenantId/...`) resolve `tenantId` from the validated `:tenantId` `ObjectId` route param.
   - **Cross-cutting action routes** (`/api/v1/bookings`, `/api/v1/bookings/:bookingId`, `/api/v1/payments/:paymentId`) resolve the tenant from `X-Tenant-Id` (validated `ObjectId`) or `X-Tenant-Slug` header (and on single-resource routes `:bookingId` / `:paymentId`, cross-check the loaded document's `tenantId === req.tenant._id`).
   - **Strict Anti-Spoofing Invariant**:
     - The server **NEVER** trusts a client-supplied `tenantId`, `userId`, `customerId`, `providerId`, or `role` in JSON bodies, query strings, or headers without verifying an active `TenantMembership` for `(resolvedTenantId, req.auth.userId)` in MongoDB!
     - On `POST /bookings`, `customerId` is **forbidden** in request bodies from `CUSTOMER` callers and is derived strictly from `req.auth.userId`. Only `TENANT_ADMIN` callers may supply an optional `customerId` (validated against an `ACTIVE` `TenantMembership` in `req.tenant._id`); `Booking.createdByUserId` always records `req.auth.userId`.
     - A `PLATFORM_SUPER_ADMIN` accessing `/api/v1/platform/...` is explicitly isolated to platform-management routes and **cannot** invoke tenant booking/checkout endpoints unless holding an active `TenantMembership` in that tenant (every super-admin action emits an `AuditLog` with `actorRole: 'PLATFORM_SUPER_ADMIN'`).

3. **Mandatory Service-Layer Tenant Boundary**:
   - Every tenant-scoped service/query function outside `identity` and `/platform` MUST accept `tenantId: Types.ObjectId` as a required parameter.
   - Single-document lookups MUST always filter by `{ _id: resourceId, tenantId }` (never bare `Model.findById(resourceId)`).
   - Cross-tenant existence is never leaked: querying another tenant's `bookingId` or `serviceId` returns `404 RESOURCE_NOT_FOUND` (or `403 TENANT_ACCESS_DENIED` when lacking membership in the target tenant).

### 1.3 RBAC Permission Matrix

| Capability | `PLATFORM_SUPER_ADMIN` | `TENANT_ADMIN` | `PROVIDER` | `CUSTOMER` |
| :--- | :---: | :---: | :---: | :---: |
| List/suspend/activate any `Tenant` (`/platform/*`) | **Allow** | Deny | Deny | Deny |
| View platform-wide aggregate analytics (`/platform/analytics/*`) | **Allow** | Deny | Deny | Deny |
| Create a new `Tenant` (`POST /tenants`, becomes initial `TENANT_ADMIN`) | **Allow** | **Allow** (any authenticated user) | **Allow** (new tenant) | **Allow** (new tenant) |
| Read/update own `Tenant` settings & payment config | Deny (unless member) | **Allow** | Read-only public config | Read-only public config |
| Invite/manage `TenantMembership` & assign roles | Deny | **Allow** (within tenant) | Deny | Deny |
| CRUD `Service`s (`POST/PATCH/DELETE`) | Deny | **Allow** | Read-only | Read-only (active only) |
| Create/deactivate `ProviderProfile`s & assign `serviceIds` | Deny | **Allow** | Update own bio/tz only | Read-only (active only) |
| Manage `AvailabilityRule` & `AvailabilityException` | Deny | **Allow** (any provider in tenant) | **Allow (own `ProviderProfile` only)** | Deny |
| Query public available slots (`/t/:slug/availability`) | Public | Public | Public | Public |
| Create booking hold (`POST /bookings`) | Deny | **Allow** (own or walk-in customer in tenant) | Deny (unless acting as customer) | **Allow** (self) |
| View booking & payment details | Deny | **Allow** (tenant-wide) | **Allow (own `providerId` bookings only)** | **Allow (own `customerId` bookings only)** |
| Cancel booking (`POST /bookings/:id/cancel`) | Deny | **Allow** (tenant-wide, override window allowed) | Deny (or read-only) | **Allow (own booking within `cancellationWindowMinutes`)** |
| Trigger manual refund / resolve late-payment reconciliation | Deny | **Allow** (tenant-wide) | Deny | Deny |
| View tenant financial & conversion analytics | Deny | **Allow** (full tenant) | **Allow (scoped to own `providerId` only)** | Deny |
| View `AuditLog` (`GET /tenants/:tenantId/audit-logs`) | Global platform logs | **Allow** (tenant-wide) | Deny | Deny |

### 1.4 Object-Level Authorization (IDOR Prevention) Across Surfaces

- **REST Endpoints**:
  - `GET/POST /bookings/:bookingId/...`: Loads `{ _id: bookingId, tenantId: req.tenant._id }`. Then asserts:
    - `TENANT_ADMIN`: allowed.
    - `PROVIDER`: `booking.providerId.equals(actorProviderProfile._id)`.
    - `CUSTOMER`: `booking.customerId.equals(req.auth.userId)`.
    - Otherwise returns `403 FORBIDDEN`.
  - `GET /payments/:paymentId`: Loads `{ _id: paymentId, tenantId: req.tenant._id }`. Same owner check (`TENANT_ADMIN` or `payment.customerId.equals(req.auth.userId)`).
  - `PUT/POST/DELETE` on `AvailabilityRule` / `AvailabilityException` under `:providerId`: verifies `ProviderProfile { _id: providerId, tenantId }` exists and, for `PROVIDER` role, asserts `providerProfile.userId.equals(req.auth.userId)`.
- **Socket.IO Rooms**:
  - Server enforces room admission on join by validating JWT + `TenantMembership` + `ProviderProfile` / `customerId` match (see Section 5.1). Client cannot emit room-names to spy on other tenants, providers, or customers.
- **Analytics Pipelines**:
  - The controller injects `tenantId = req.tenant._id` (and `providerId = actorProviderProfile._id` when caller is `PROVIDER`) directly into the mandatory leading `$match` stage. Client query params can only filter `fromUtc`, `toUtc`, `providerId` (verified against `TENANT_ADMIN`), and `serviceId`.
- **Background Workers**:
  - Sweeps pull `tenantId`, `providerId`, and `customerId` strictly from DB documents (`Booking`, `Payment`, `EmailOutbox`) and include `tenantId` in every follow-up DB filter and Socket.IO broadcast.

---

## 2. Authentication, Sessions & HTTP Security

### 2.1 Password Hashing & Policy

- **Algorithm**: **Argon2id** (`argon2` npm package, `type: argon2.argon2id`).
  - **Parameters tuned for Render Free Web Service (512 MB RAM)**: `memoryCost: 19456` (19 MiB — OWASP minimum Argon2id threshold), `timeCost: 2`, `parallelism: 1`, `hashLength: 32`. Using 19 MiB instead of 64 MiB prevents Out-Of-Memory crashes if multiple concurrent logins arrive on a 512 MB Render container, while preserving full GPU/ASIC resistance.
  - Auth endpoints are additionally protected by strict per-IP/per-email rate limits (Section 2.5) to cap concurrent Argon2id evaluations.
- **Password Policy (Enforced via Zod on Register, Reset, Change)**:
  - Length: `12..128` characters (128-char upper bound prevents hashing CPU/memory DoS).
  - Complexity: At least 1 lowercase, 1 uppercase, 1 digit, and 1 special character; reject passwords matching email local-part or containing leading/trailing-only whitespace.
- **Credential Hygiene & Timing Safety**:
  - `User.passwordHash` has `select: false` in Mongoose and is stripped from all DTOs and logs.
  - On login with an unknown email, execute a dummy `argon2.verify(DUMMY_ARGON2_HASH, password)` before returning `401 AUTH_INVALID_CREDENTIALS` (`"Invalid email or password"`) to prevent email-enumeration timing side-channels.
  - Password change/reset updates `User.passwordChangedAt = now` and revokes **all** active `RefreshSession` rows for `userId` (`revokedReason: 'PASSWORD_CHANGED'`).
- **Single-Use Action Tokens (`PASSWORD_RESET` & `USER_INVITATION`)**:
  - Signed with dedicated `JWT_ACTION_SECRET` (separate from `JWT_ACCESS_SECRET`), short TTL (`15m` for password reset, `72h` for staff invitations).
  - **Replay Prevention without Extra Collections**:
    - `PASSWORD_RESET` token embeds `{ sub: userId, purpose: 'PASSWORD_RESET', pwdAt: user.passwordChangedAt?.getTime() ?? 0 }`. Verification rejects the token if `user.passwordChangedAt` has changed since issuance, making it strictly single-use.
    - `USER_INVITATION` token embeds `{ sub: userId, tenantId, membershipId, purpose: 'USER_INVITATION' }`. Verification succeeds only while `TenantMembership { _id: membershipId, status: 'INVITED' }` remains `'INVITED'`; accepting flips status to `'ACTIVE'`, immediately invalidating token replay. When inviting a brand-new email, `User` is provisioned with `status: 'PENDING_INVITE'` (no `passwordHash` yet; login/JWT auth blocked while `status !== 'ACTIVE'`), and `POST /auth/invitations/accept` sets `fullName` + `passwordHash` + `User.status = 'ACTIVE'` ONLY if `User.status === 'PENDING_INVITE'`—for an already-`ACTIVE` user invited to an additional tenant, `passwordHash` is **never** overwritten.

### 2.2 Short-Lived Access JWT & Refresh Token Rotation + Reuse Detection

- **Access JWT (`15m` TTL)**:
  - Signed with `HS256` using `JWT_ACCESS_SECRET` (>= 256-bit high-entropy secret).
  - Minimal claims: `{ sub: userId, pr: platformRole, jti: uuid, iat, exp }`.
  - **No stale tenant role claims**: `TenantMembership.role` is resolved dynamically from MongoDB per tenant-scoped request so role demotions or suspensions (`SUSPENDED`) take effect immediately without waiting 15 minutes.
  - Auth middleware rejects tokens where `User.status !== 'ACTIVE'` or `(user.passwordChangedAt && decoded.iat * 1000 < user.passwordChangedAt.getTime())`.
  - Stored **strictly in React in-memory state** on the SPA (never `localStorage` or `sessionStorage`, mitigating XSS token exfiltration).

- **Refresh Token (`RefreshSession` Collection)**:
  - Format: 256-bit CSPRNG opaque token (`crypto.randomBytes(32).toString('base64url')`).
  - Storage: Only `tokenHash = sha256(rawToken)` is stored in `RefreshSession` (`tokenHash` unique index).
  - Session metadata: `familyId` (UUIDv4 created at login), `parentSessionId`, `replacedBySessionId`, `activeTenantId`, `expiresAt` (`now + 7d`), `ttlCleanupAt` (`familyCreatedAt + 30d + 7d` — ensuring rotated historical tokens persist for the full 30-day max family lifetime so reuse attacks are always caught before Atlas M0 TTL cleanup!).

- **Atomic Rotation & Reuse Detection Flow (`POST /api/v1/auth/refresh`)**:
  1. Read raw token from `HttpOnly` refresh cookie, compute `tokenHash = sha256(rawToken)`.
  2. Look up `session = RefreshSession.findOne({ tokenHash })`.
  3. If `!session` -> clear cookie, return `401 AUTH_REFRESH_INVALID`.
  4. **Reuse Detection Check**: If `session.revokedAt !== null`:
     - Immediately execute `RefreshSession.updateMany({ familyId: session.familyId, revokedAt: null }, { $set: { revokedAt: now, revokedReason: 'REUSE_DETECTED' } })`.
     - Append `AuditLog { actorUserId: session.userId, actorRole: 'USER', action: 'REFRESH_TOKEN_REUSE_DETECTED', resourceType: 'RefreshSession', resourceId: session.familyId }`.
     - Clear cookie and return `401 AUTH_TOKEN_REUSE_DETECTED`.
  5. If `session.expiresAt <= now` -> mark revoked if needed, clear cookie, return `401 AUTH_REFRESH_EXPIRED`.
  6. **Atomic Single-Use Rotation**:
     - Run `const rotated = await RefreshSession.findOneAndUpdate({ _id: session._id, revokedAt: null, expiresAt: { $gt: now } }, { $set: { revokedAt: now, revokedReason: 'ROTATED', lastUsedAt: now } }, { new: true })`.
     - If `!rotated` (lost a sub-millisecond concurrent race), treat as token reuse (`REUSE_DETECTED`), revoke family, return `401`. *(Frontend SPA uses a single-flight in-memory refresh promise mutex so concurrent `401` responses from parallel API calls trigger exactly one `/auth/refresh` request).*
  7. Verify `User.status === 'ACTIVE'` and `now < session.ttlCleanupAt - 7d` (30-day absolute session family max lifetime).
  8. Generate new raw token `nextToken`, insert `nextSession` (`familyId: session.familyId`, `parentSessionId: session._id`, `expiresAt: now + 7d`, `ttlCleanupAt: session.ttlCleanupAt`), update `session.replacedBySessionId = nextSession._id`.
  9. Set new `HttpOnly` refresh cookie + issue new `15m` Access JWT.

- **Logout & Logout-All**:
  - `POST /api/v1/auth/logout`: Revokes the presented `RefreshSession` family (`revokedReason: 'LOGOUT'`) and clears the refresh cookie + CSRF cookie.
  - `POST /api/v1/auth/logout-all`: Authenticated endpoint; revokes all active `RefreshSession`s for `userId` (`revokedReason: 'LOGOUT_ALL'`), logs `AuditLog`, clears current cookies. (With optional Upstash Redis `user:revoked_before:{userId}` timestamp TTL 15m so even active 15m Access JWTs are immediately rejected across all devices when Redis is healthy).

### 2.3 Cookies, Cross-Origin Vercel + Render Behavior & CSRF

- **Cookie Configuration**:
  - Refresh cookie name: `rt`, scoped to `Path=/api/v1/auth`, `HttpOnly: true`, `Secure: true` in production, `SameSite: 'lax'` under same-site / rewrite deployment, **HostOnly** (`Domain` omitted so `rt` never leaks to frontend subdomains).
  - Non-HttpOnly CSRF token cookie: `csrf_token` (`SameSite: 'lax'`, `Secure: true` in prod, `Path: '/'`), readable by `document.cookie` and echoed in `X-CSRF-Token`:
    - In **Custom Parent Domain mode** (`app.domain.com` + `api.domain.com`): set `Domain=.<parentDomain>` (`COOKIE_DOMAIN=.domain.com`) **only** on `csrf_token` (keeping `rt` strictly HostOnly on `api.domain.com`) so JS on `app.domain.com` can read `csrf_token` across page reloads for silent `POST /auth/refresh`.
    - In **Vercel `/api/*` Rewrite mode** (`*.vercel.app`): leave `COOKIE_DOMAIN` unset (same-origin HostOnly).
  - Additionally expose an `Origin`-checked `GET /api/v1/auth/csrf` bootstrap endpoint that sets/returns `{ csrfToken }` if missing on initial SPA mount.

- **Vercel (`*.vercel.app`) vs Render (`*.onrender.com`) Cross-Origin Cookie Analysis**:
  - **Root Cause**: Both `vercel.app` and `onrender.com` are listed on Mozilla's **Public Suffix List (PSL)**. Consequently, `my-app.vercel.app` and `my-api.onrender.com` are **cross-site** (`eTLD+1` boundaries differ).
  - **Impact**:
    - `SameSite=Lax` cookies are **withheld** by browsers on cross-site `fetch()`/`XHR` `POST /api/v1/auth/refresh` calls.
    - `SameSite=None; Secure; HttpOnly` fails for a growing majority of users because **Safari ITP** and **Chrome Privacy Sandbox / third-party cookie restrictions** block or partition third-party cookies across cross-site origins.
  - **Deployment Solutions**:
    1. **Recommended Production Setup (Custom Parent Domain)**: Map `app.<domain>.com` -> Vercel and `api.<domain>.com` -> Render. Both share the same `eTLD+1` (`<domain>.com`), making requests **same-site** so `SameSite=Lax; Secure; HttpOnly` cookies work reliably across Chrome, Safari, and Firefox.
    2. **Free-Tier Fallback Without Custom Domain (Vercel Rewrites)**: Configure `vercel.json` to rewrite `/api/:path*` to `https://<service>.onrender.com/api/:path*`. Browser requests go to `https://<app>.vercel.app/api/v1/...` (**same-origin**!), eliminating CORS preflights and third-party cookie blocking for REST + refresh cookies.
    3. **Socket.IO Transport**: Because Vercel rewrites do **not** reliably proxy long-lived WebSocket upgrades to Render, the React SPA connects Socket.IO directly to `wss://<service>.onrender.com` (or `wss://api.<domain>.com`) and passes the in-memory Access JWT in `socket.handshake.auth.token` — completely independent of HTTP cookies!

- **CSRF Protection (Defense-in-Depth)**:
  - All authenticated REST mutations send `Authorization: Bearer <accessJwt>` from memory (never cookies), which browsers do not attach automatically to cross-site form/fetch requests.
  - All cookie-reliant auth endpoints (`POST /auth/refresh`, `POST /auth/logout`) enforce **three checks**:
    1. `SameSite=Lax` cookie policy.
    2. **Strict `Origin` / `Referer` validation**: Verify `req.headers.origin` (or fallback `Referer` origin) matches `CORS_ORIGINS` allowlist; reject `403 CSRF_ORIGIN_MISMATCH` otherwise.
    3. **Double-Submit Custom Header**: Require `X-CSRF-Token` header matching the `csrf_token` cookie (`crypto.timingSafeEqual`).

### 2.4 Strict CORS

- Explicit allowlist from env `CORS_ORIGINS` (comma-separated, parsed via Zod; **never** `*` when `credentials: true`).
- Options:
  - `origin`: exact callback checking `allowedOrigins.includes(origin)` (allowing non-browser server-to-server webhook/health requests with no `Origin` only on un-cookied routes; cookie routes enforce `Origin` per CSRF guard).
  - `credentials: true`
  - `methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']`
  - `allowedHeaders: ['Content-Type', 'Authorization', 'X-Tenant-Id', 'X-Tenant-Slug', 'X-CSRF-Token', 'Idempotency-Key', 'X-Request-Id']`
  - `exposedHeaders: ['X-Request-Id', 'Retry-After', 'X-RateLimit-Remaining']`

### 2.5 Middleware Hardening, Rate Limiting & Redaction

- **Helmet**: `helmet({ contentSecurityPolicy: ..., hsts: { maxAge: 31536000, includeSubDomains: true }, frameguard: { action: 'deny' }, noSniff: true, referrerPolicy: { policy: 'strict-origin-when-cross-origin' } })`.
- **Zod Validation**: Every route applies `validateRequest({ params?, query?, body? })` using strict Zod schemas (`.strict()` on bodies to reject mass-assignment keys, explicit Mongo `ObjectId` regex, `IANAZone.isValidZone`, 15-min UTC grid alignment, non-negative integer minor amounts).
- **NoSQL Injection Prevention**:
  - Enable `mongoose.set('sanitizeFilter', true)` globally.
  - Mount a custom recursive key sanitizer middleware before controllers that strips/rejects keys starting with `$`, containing `.`, or matching `__proto__` / `constructor` / `prototype` across `req.body`, `req.query`, and `req.params` (returns `400 VALIDATION_ERROR` on malicious operator keys rather than silently coercing `express-mongo-sanitize` behavior on Express 5 read-only getters).
  - Typed Zod validation guarantees scalar string/number types before any DB filter is built.
- **Upstash Redis Distributed Rate Limiting (500k Commands/Month Free-Tier Aware)**:
  - Uses `@upstash/redis` (HTTP REST — avoids Render idle TCP connection drops) + `@upstash/ratelimit` (`slidingWindow` / `fixedWindow`, costing **1 atomic Lua `EVALSHA` command per allowed check**) with `ephemeralCache: new Map()` so already-throttled callers are rejected in-memory at **0 Redis commands**.
  - Local dev/test uses `ioredis` against local `127.0.0.1:6379` behind the same `RateLimitStore` interface.
  - **Graceful In-Memory Fallback**: If Upstash times out (`>800ms`), returns `5xx`, or approaches the monthly quota (`429` / quota alert circuit-breaker), `RateLimitStore` logs a structured warning and falls back to a bounded in-memory sliding-window `Map` (`max 10,000` entries with periodic eviction to stay safe within Render Free's 512 MB RAM).
  - **Endpoint Tiers**:
    - `authStrict` (`/auth/login`, `/auth/register`, `/auth/forgot-password`): `10 req / 15 min` per `(ip, normalizedEmailHash)`
    - `authSession` (`/auth/refresh`, `/auth/logout`): `30 req / 15 min` per `ip`
    - `bookingWrite` (`POST /bookings`, `POST /bookings/:id/payment-session`, `POST /bookings/:id/cancel`): `15 req / 1 min` per `(userId || ip)`
    - `publicRead` (`GET /t/:slug/...`): `90 req / 1 min` per `ip`
    - `webhookBurst` (`/webhooks/*`): `300 req / 1 min` per `ip` (high ceiling so legitimate Stripe/Razorpay retries are never throttled)
    - `adminAnalytics` (`/tenants/:id/analytics/*`): `30 req / 1 min` per `(tenantId, userId)`
- **Request Size Limits**:
  - Webhook routes: `express.raw({ type: 'application/json', limit: '1mb' })` mounted **before** `express.json()`.
  - Standard API routes: `express.json({ limit: '100kb' })`, `express.urlencoded({ extended: false, limit: '32kb' })`.
- **Structured Logging & Sensitive-Data Redaction**:
  - Pino JSON logs written strictly to `stdout` (Render ephemeral disk never used for log files), tagged with `requestId` (`X-Request-Id`), `tenantId`, `userId` (never email/phone in info logs).
  - Pino `redact` array: `['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-csrf-token"]', 'req.headers["stripe-signature"]', 'req.headers["x-razorpay-signature"]', '*.password', '*.passwordHash', '*.token', '*.refreshToken', '*.tokenHash', '*.secret', '*.clientSecret', '*.apiKey', '*.card']`.
  - Production error handler masks stack traces and Mongo internal error messages behind typed `AppError` codes.

---

## 3. Payment Gateway Abstraction & Lifecycle

### 3.1 Common `PaymentGateway` Interface

Both **Stripe Test Mode** and **Razorpay Test Mode** implement a unified contract in `src/modules/payments/gateway/`:

```typescript
export interface CreatePaymentSessionInput {
  tenantId: string;
  providerId: string;
  bookingId: string;
  paymentId: string;
  amountMinor: number;
  currency: string;           // Uppercase ISO 4217 (e.g., 'USD', 'INR'), >= 100 in v1
  idempotencyKey: string;     // Deterministic: `pay_${paymentId}_att_${attemptNumber}`
  customerEmail: string;
  description: string;
}

export interface CreatePaymentSessionResult {
  gateway: 'STRIPE' | 'RAZORPAY';
  gatewayOrderId?: string;          // Razorpay `order_xxx`
  gatewayPaymentIntentId?: string;  // Stripe `pi_xxx`
  clientPayload: Record<string, string | number>; // Safe public checkout params (`clientSecret` or `orderId` + `keyId`)
}

export interface VerifiedWebhookPayload {
  gateway: 'STRIPE' | 'RAZORPAY';
  eventId: string;
  eventType: string;
  payloadHash: string;
  occurredAt: Date;
  normalizedKind:
    | 'PAYMENT_AUTHORIZED'
    | 'PAYMENT_CAPTURED'
    | 'PAYMENT_FAILED'
    | 'REFUND_PENDING'
    | 'REFUND_SUCCEEDED'
    | 'REFUND_FAILED'
    | 'UNHANDLED';
  lookup: {
    tenantId?: string;
    bookingId?: string;
    paymentId?: string;
    gatewayOrderId?: string;
    gatewayPaymentIntentId?: string;
    gatewayPaymentId?: string;
    gatewayRefundId?: string;
  };
  amountMinor?: number;
  refundedAmountMinor?: number;
  currency?: string;
  failureCode?: string;
  failureReason?: string;
  sanitizedSummary: Record<string, unknown>;
}

export interface RefundPaymentInput {
  paymentId: string;
  gatewayPaymentId?: string;
  gatewayPaymentIntentId?: string;
  amountMinor: number;
  reason: string;
  idempotencyKey: string; // e.g. `refund_${bookingId}_${paymentId}`
}

export interface RefundPaymentResult {
  gatewayRefundId: string;
  status: 'PENDING' | 'SUCCEEDED';
  amountMinor: number;
}

export interface PaymentGateway {
  readonly gateway: 'STRIPE' | 'RAZORPAY';
  createOrderOrIntent(input: CreatePaymentSessionInput): Promise<CreatePaymentSessionResult>;
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): VerifiedWebhookPayload;
  refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult>;
  fetchPaymentStatus(lookup: {
    gatewayOrderId?: string;
    gatewayPaymentIntentId?: string;
    gatewayPaymentId?: string;
  }): Promise<{ status: 'PENDING' | 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'REFUNDED'; gatewayPaymentId?: string }>;
}
```

#### Gateway-Specific Implementation Notes
- **Stripe (`StripeGateway`)**:
  - `createOrderOrIntent`: Calls `stripe.paymentIntents.create({ amount: amountMinor, currency: currency.toLowerCase(), automatic_payment_methods: { enabled: true }, metadata: { tenantId, bookingId, paymentId } }, { idempotencyKey })`.
  - `verifyWebhook`: Calls `stripe.webhooks.constructEvent(rawBody, headers['stripe-signature'], STRIPE_WEBHOOK_SECRET)`. Maps `payment_intent.succeeded` -> `PAYMENT_CAPTURED`, `payment_intent.amount_capturable_updated` -> `PAYMENT_AUTHORIZED`, `payment_intent.payment_failed` / `payment_intent.canceled` -> `PAYMENT_FAILED`, `charge.refunded` -> `REFUND_SUCCEEDED`, `refund.updated` (`pending` -> `REFUND_PENDING`, `succeeded` -> `REFUND_SUCCEEDED`, `failed`/`canceled` -> `REFUND_FAILED`).
  - `refundPayment`: Calls `stripe.refunds.create({ payment_intent: gatewayPaymentIntentId, amount: amountMinor, reason: 'requested_by_customer', metadata: { paymentId } }, { idempotencyKey })`.
- **Razorpay (`RazorpayGateway`)**:
  - `createOrderOrIntent`: Calls `razorpay.orders.create({ amount: amountMinor, currency, receipt: bookingId, notes: { tenantId, bookingId, paymentId }, payment_capture: 1 })` (auto-capture enabled).
  - `verifyWebhook`: Verifies `X-Razorpay-Signature` by computing `crypto.createHmac('sha256', RAZORPAY_WEBHOOK_SECRET).update(rawBody).digest('hex')` and comparing with `crypto.timingSafeEqual` after verifying equal byte lengths. Extracts `eventId` from `X-Razorpay-Event-Id` header (falling back to deterministic `sha256(event + ':' + entityId + ':' + created_at)` only if test payload omits the header). Maps `payment.authorized` -> `PAYMENT_AUTHORIZED`, `payment.captured` & `order.paid` -> `PAYMENT_CAPTURED`, `payment.failed` -> `PAYMENT_FAILED`, `refund.created` -> `REFUND_PENDING`, `refund.processed` -> `REFUND_SUCCEEDED`, `refund.failed` -> `REFUND_FAILED`.
  - `refundPayment`: Calls `razorpay.payments.refund(gatewayPaymentId, { amount: amountMinor, speed: 'normal', notes: { paymentId, idempotencyKey }, receipt: idempotencyKey.slice(0, 40) })`.

**Critical Ordering Rule**: Express mounts `/api/v1/webhooks/stripe` and `/api/v1/webhooks/razorpay` with `express.raw({ type: 'application/json', limit: '1mb' })` **before** `app.use(express.json(...))` so `req.body` arrives as the exact unmodified `Buffer` required by HMAC verification.

---

### 3.2 `Payment` & `Booking` State Machines and Allowed Transitions

#### `Payment.status` Transition Matrix

States: `CREATED`, `PENDING`, `AUTHORIZED`, `CAPTURED`, `FAILED`, `REFUND_PENDING`, `REFUNDED`

| From \ To | `CREATED` | `PENDING` | `AUTHORIZED` | `CAPTURED` | `FAILED` | `REFUND_PENDING` | `REFUNDED` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`CREATED`** | — | Gateway order created | Instant webhook | Instant webhook | Hold expired / gateway error / superseded | — | — |
| **`PENDING`** | — | — | `payment.authorized` | `payment.captured` / `pi.succeeded` | `payment.failed` / `pi.failed` / hold expired / superseded | — | — |
| **`AUTHORIZED`** | — | — | — | Capture confirmed | Auth voided / expired | — | — |
| **`CAPTURED`** | — | — | — | *(idempotent)* | **FORBIDDEN** | Refund API started | Direct gateway refund webhook |
| **`FAILED`** | — | — | — | **Same-Order Retry** while `Booking.status === 'PENDING_PAYMENT'` (`hold.expiresAt > now` & active order) OR **Late/Duplicate Capture Reconciliation** (`reconciliationStatus = LATE_CAPTURE_REFUND_PENDING`) | *(idempotent)* | — | — |
| **`REFUND_PENDING`** | — | — | — | — | — | *(idempotent)* | `refund.processed` / `refund.updated` (`succeeded`) |
| **`REFUNDED`** | — | — | — | — | — | — | *(terminal)* |

*Note on `CREATED -> CAPTURED/AUTHORIZED` Guard*: When `createOrderOrIntent()` completes after Transaction #1, it updates `gatewayOrderId` / `gatewayPaymentIntentId` unconditionally and transitions `status: 'CREATED' -> 'PENDING'` **strictly guarded** by `{ _id: paymentId, status: 'CREATED' }` so a fast webhook that already moved `Payment` to `AUTHORIZED` or `CAPTURED` is never overwritten backwards.

*Note on Payment Session Retry & In-Session Card Retries While Hold Active*:
- **Same-Modal Retries (`hold.expiresAt > now`)**: When a card declines (`payment.failed` / `payment_intent.payment_failed`), that `Payment` records `failureCode`/`failureReason` and `status = 'FAILED'`, and Socket.IO emits `payment:failed` to the customer room—**but `Booking` remains `PENDING_PAYMENT` and `SlotClaim`s remain `HELD` until `hold.expiresAt`!** This lets the customer immediately retry another card/UPI method inside the same Stripe PaymentIntent (`requires_payment_method`) or Razorpay Order (`pay_2` on the same `order_xxx`), or request a fresh session via `POST /api/v1/bookings/:id/payment-session`.
- **`POST /api/v1/bookings/:id/payment-session` Guards**: Rejects with `409 HOLD_EXPIRED` if `hold.expiresAt <= now` or `Booking.status !== 'PENDING_PAYMENT'`, and rejects `409 INVALID_STATE_TRANSITION` if **any** `Payment` on the booking is already `AUTHORIZED`, `CAPTURED`, `REFUND_PENDING`, or `REFUNDED`. If latest `Payment` is `CREATED` (prior `502` timeout), it retries `createOrderOrIntent()`. If latest `Payment` is `PENDING` on the same gateway, Razorpay returns the existing `gatewayOrderId` and Stripe calls `paymentIntents.retrieve()` (never storing `clientSecret` in MongoDB). If switching gateways or retrying after `FAILED`, any prior `CREATED/PENDING` `Payment` is marked `FAILED` (`SUPERSEDED_BY_NEW_ATTEMPT`) and `attemptNumber + 1` is created.

#### `Booking.status` Transition Matrix

States: `PENDING_PAYMENT`, `CONFIRMED`, `CANCELLED`, `EXPIRED`, `PAYMENT_FAILED`, `REFUND_PENDING`, `REFUNDED`

| From \ To | `PENDING_PAYMENT` | `CONFIRMED` | `CANCELLED` | `EXPIRED` | `PAYMENT_FAILED` | `REFUND_PENDING` | `REFUNDED` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`PENDING_PAYMENT`** | — | Capture webhook while `SlotClaim`s still `HELD` | Customer/Admin cancels unpaid hold (`SlotClaim -> RELEASED`) | Hold sweep (`hold.expiresAt <= now`) with no prior payment failure (`SlotClaim -> RELEASED`) | Active attempt `payment_intent.canceled` OR hold expires (`hold.expiresAt <= now`) after a failed `Payment` attempt (`SlotClaim -> RELEASED`) | — | — |
| **`CONFIRMED`** | — | *(idempotent)* | Admin/Customer cancels **non-refundable** (past window) booking (`SlotClaim -> RELEASED`) | **FORBIDDEN** | **FORBIDDEN** | Admin/Customer cancels **refundable** booking (`SlotClaim -> RELEASED`, initiate full refund) | Immediate synchronous full refund (`SlotClaim -> RELEASED`) |
| **`CANCELLED`** | — | **FORBIDDEN** | *(idempotent)* | — | — | — | — |
| **`EXPIRED`** | — | **FORBIDDEN** *(triggers Late-Payment Reconciliation instead!)* | — | *(idempotent)* | — | — | — |
| **`PAYMENT_FAILED`** | — | **FORBIDDEN** *(triggers Late-Payment Reconciliation instead!)* | — | — | *(idempotent)* | — | — |
| **`REFUND_PENDING`** | — | — | — | — | — | *(idempotent)* | Refund webhook `succeeded` / `processed` |
| **`REFUNDED`** | — | — | — | — | — | — | *(terminal)* |

#### Cancellation & Refund Policy Rule (v1 Full Refunds Only)
- **v1 Full-Refund Invariant**: In v1, all refunds (`cancel` and `POST /payments/:paymentId/refund`) are **full refunds only** (`amountMinor === payment.amountMinor`); partial refunds are rejected with `400 VALIDATION_ERROR`.
- **Unpaid Hold (`PENDING_PAYMENT`)**: Customer or `TENANT_ADMIN` can cancel anytime -> `Booking: CANCELLED`, `Payment: FAILED` (`USER_CANCELLED`), `SlotClaim: RELEASED (releaseReason: 'CANCELLED')`, post-commit `slot:released`.
- **Confirmed Booking (`CONFIRMED`)**:
  - Check `minutesUntilStart = (booking.serviceStartUtc - now) / 60_000`.
  - **Customer Self-Service**: Allowed ONLY if `minutesUntilStart >= tenant.bookingSettings.cancellationWindowMinutes`. Otherwise rejected `409 CANCELLATION_WINDOW_CLOSED`. Within window -> atomic Tx transitions `Booking: REFUND_PENDING`, `Payment: REFUND_PENDING` (`refundInitiatedAt: now`), `SlotClaim: RELEASED (releaseReason: 'CANCELLED')`, `EmailOutbox` (`BOOKING_CANCELLED`), `AuditLog`, commits, emits post-commit `slot:released` + `booking:cancelled`, and then invokes `PaymentGateway.refundPayment()` outside Tx (saving `gatewayRefundId`, or transitioning straight to `REFUNDED` if synchronous). If the outbound gateway call fails before `gatewayRefundId` is stored, Sweep #5 retries it safely using the deterministic `idempotencyKey`.
  - **`TENANT_ADMIN` Override**: Can cancel even inside the window (or trigger full refund via `POST /payments/:paymentId/refund`), explicitly specifying `issueRefund: boolean` -> either `REFUND_PENDING` (with the exact same two-phase Tx-first + outside-Tx recoverable full refund flow, `SlotClaim -> RELEASED`) or `CANCELLED` (`refundEligible: false`), always releasing `SlotClaim`s (`releaseReason: 'CANCELLED'` or `'REFUNDED'`).

---

### 3.3 Webhook Idempotency, Out-of-Order & Delayed Webhooks

Every webhook request follows this exact pipeline:
1. **Verify Raw Signature First**: Invoke `gateway.verifyWebhook(req.body, req.headers)` before parsing or touching DB. Invalid signature -> `400 WEBHOOK_INVALID_SIGNATURE`.
2. **Idempotent `WebhookEvent` Ledger Insert & Concurrency**:
   - Insert `WebhookEvent { gateway, eventId, eventType, signatureVerified: true, payloadHash, processingStatus: 'RECEIVED', sanitizedSummary, receivedAt: now }`.
   - Unique index `{ gateway: 1, eventId: 1 }` catches duplicate or concurrent deliveries (`E11000`):
     - If existing `processingStatus` is `'PROCESSED'` or `'IGNORED_DUPLICATE_OR_STALE'`: verify `payloadHash` matches (log alert if mismatched!) and immediately return `200 OK { received: true, deduplicated: true }`.
     - If existing `processingStatus === 'RECEIVED'`: if `receivedAt > now - 60_000`, another handler is actively processing in-flight -> return `503 WEBHOOK_IN_FLIGHT` (gateway retries cleanly); if `receivedAt <= now - 60_000` (crashed handler), reclaim atomically via `findOneAndUpdate({ gateway, eventId, processingStatus: 'RECEIVED', receivedAt: { $lte: now - 60_000 } }, { $set: { receivedAt: now }, $inc: { attempts: 1 } })`.
     - If existing `processingStatus === 'FAILED'`: allow retry via atomic `findOneAndUpdate({ gateway, eventId, processingStatus: 'FAILED' }, { $set: { processingStatus: 'RECEIVED', receivedAt: now }, $inc: { attempts: 1 } })`.
   - Wrap downstream transaction processing in `try/catch`: on any unexpected error after ledger insert, update `WebhookEvent` (`processingStatus: 'FAILED'`, `errorMessage: redactedMessage`) outside the aborted transaction and return `500` so the gateway retries.
3. **Target Resolution**:
   - Match `Payment` inside MongoDB via `lookup.paymentId` (from `metadata`/`notes`) OR `(gateway, gatewayPaymentIntentId)` OR `(gateway, gatewayOrderId)` OR `(gateway, gatewayPaymentId)`.
   - If still unresolved (only possible in extreme edge cases), mark `WebhookEvent` `'FAILED'` for investigation and return `500` so gateway retries with backoff.
4. **Out-of-Order, Retry & Delayed Handling**:
   - **Normal Confirmation (`Booking.status === 'PENDING_PAYMENT'`)**:
     - Inside MongoDB transaction (handles both fresh `CREATED`/`PENDING`/`AUTHORIZED` attempts AND Razorpay `pay_2` capture on a same-order `FAILED` attempt while `hold.expiresAt > now` and no newer superseded attempt exists):
       - Guarded update `Booking { _id, tenantId, status: 'PENDING_PAYMENT' }` -> `status: 'CONFIRMED'`, `confirmedAt: now` (also verifying `SlotClaim`s for `bookingId` are `isActive: true`).
       - Update `SlotClaim`s `{ bookingId, status: 'HELD', isActive: true }` -> `{ status: 'CONFIRMED', expiresAt: null }`.
       - Update `Payment` -> `status: 'CAPTURED'`, `capturedAt: now`, `gatewayPaymentId`.
       - Insert `EmailOutbox` (`BOOKING_CONFIRMED`, `idempotencyKey: 'booking:' + bookingId + ':confirmed'`), `AuditLog` (`PAYMENT_CAPTURED`, `BOOKING_CONFIRMED`).
       - Update `WebhookEvent` -> `processingStatus: 'PROCESSED'`, `processedAt: now`.
     - Post-commit: emit `booking:confirmed` to customer, provider, and admin rooms.
   - **Duplicate Capture Across Two Distinct `Payment` Attempts (`P1` captures after `P2` already confirmed/refunded `Booking`)**:
     - If `PAYMENT_CAPTURED` arrives for `P1` while `Booking.status IN ['CONFIRMED', 'REFUND_PENDING', 'REFUNDED']` and `P1` is NOT the booking's confirmed payment (e.g., `P1` was `SUPERSEDED_BY_NEW_ATTEMPT` or `FAILED` before `P2` confirmed):
       - Leave `Booking` and `SlotClaim`s completely untouched!
       - Inside Tx: set `P1.status = 'CAPTURED'`, `P1.capturedAt = now`, `P1.gatewayPaymentId`, `P1.reconciliationStatus = 'LATE_CAPTURE_REFUND_PENDING'`; append `AuditLog` (`DUPLICATE_PAYMENT_CAPTURE_DETECTED`) + `EmailOutbox` (`ADMIN_RECONCILIATION_ALERT`, `idempotencyKey: 'payment:' + P1._id + ':duplicate_capture_alert'`); mark `WebhookEvent` `'PROCESSED'`.
       - Post-commit: emit `reconciliation:alert` to `tenant:{tenantId}:admin` and trigger Stage 2 automated full refund on `P1` (with Sweep #5 backup!).
   - **Duplicate Capture Webhook for Same `Payment` (`order.paid` + `payment.captured`)**:
     - First marks `Payment: CAPTURED` / `Booking: CONFIRMED`; second sees same `Payment.status === 'CAPTURED'` -> marks `WebhookEvent: 'IGNORED_DUPLICATE_OR_STALE'`, returns `200 OK`.
   - **Payment Failure / Cancellation (`payment_intent.payment_failed`, `payment.failed`, `payment_intent.canceled`)**:
     - **Superseded-Attempt Guard**: If `payment.failureCode === 'SUPERSEDED_BY_NEW_ATTEMPT'` or a newer `Payment` (`attemptNumber > payment.attemptNumber`) exists for `bookingId`, ignore as `IGNORED_DUPLICATE_OR_STALE` (never fail a booking with a newer active attempt!).
     - **Stale After Capture Guard**: If `Payment.status` is `CAPTURED`, `REFUND_PENDING`, or `REFUNDED`, or `Booking.status` is `CONFIRMED`, ignore as `IGNORED_DUPLICATE_OR_STALE`.
     - **Transient Card Failure (`payment.failed` / `pi.failed`) while `Booking.status === 'PENDING_PAYMENT'` and `hold.expiresAt > now`**: Update `Payment` (`status: 'FAILED'`, `failureCode`, `failureReason`), keep `Booking` in `PENDING_PAYMENT` and `SlotClaim`s `HELD`, emit post-commit `payment:failed` to `tenant:{tenantId}:customer:{customerId}` so customer can retry card #2 before `hold.expiresAt`.
     - **Terminal Failure (`payment_intent.canceled` on active latest attempt OR `pi.failed`/`payment.failed` arriving after `hold.expiresAt <= now`)**: Inside Tx, transition `Booking` (`PENDING_PAYMENT -> PAYMENT_FAILED`), `Payment` (`-> FAILED`), `SlotClaim` (`-> RELEASED`, `releaseReason: 'PAYMENT_FAILED'`), enqueue `EmailOutbox` (`PAYMENT_FAILED`), emit post-commit `slot:released` + `payment:failed`.
   - **Stale `payment.authorized` arriving after `CAPTURED`**:
     - Ignored (`IGNORED_DUPLICATE_OR_STALE`).
   - **Refund Webhook (`refund.processed` / `charge.refunded` / `refund.updated` `succeeded`)**:
     - Transitions `Payment` (`CAPTURED | REFUND_PENDING` -> `REFUNDED`, `refundedAmountMinor = payment.amountMinor`, `refundedAt`).
     - If `Booking.status` is `CONFIRMED` or `REFUND_PENDING` (including dashboard-initiated full refunds!), transitions `Booking -> REFUNDED`, releases any active `SlotClaim`s (`releaseReason: 'REFUNDED'`), emits post-commit `slot:released` + `booking:refunded`, and enqueues `REFUND_PROCESSED` email.
     - If `Payment.reconciliationStatus === 'LATE_CAPTURE_REFUND_PENDING'`, transitions `Payment.reconciliationStatus = 'LATE_CAPTURE_REFUNDED'` and (if `Booking.reconciliation.status !== 'NONE'`) updates `Booking.reconciliation = { status: 'RECONCILED_REFUNDED', resolvedAt: now }`, keeping `Booking.status` unchanged (`EXPIRED` / `PAYMENT_FAILED` / `CANCELLED` / `CONFIRMED`).

---

### 3.4 Late Payment Reconciliation (Capture After Hold Expired / Released)

**Scenario**: Customer A starts checkout at `T=0`, 10-minute hold expires at `T=10m` (`Booking` transitions to `EXPIRED`, `SlotClaim`s released), Customer B possibly claims the slot at `T=10m30s`, and at `T=11m` Stripe/Razorpay delivers `payment_intent.succeeded` or `payment.captured` for Customer A's payment.

**Safety Invariant**: The system **NEVER** revives an `EXPIRED`, `PAYMENT_FAILED`, or `CANCELLED` booking and **NEVER** re-claims `SlotClaim`s (eliminating all possibility of double-booking).

#### Two-Stage Reconciliation Sequence
1. **Stage 1 — Transactional Detection (Inside Webhook Transaction)**:
   - Transaction inspects `Booking` and sees `Booking.status IN ['EXPIRED', 'PAYMENT_FAILED', 'CANCELLED']` (or `SlotClaim`s already released).
   - Keep `Booking.status` unchanged (`EXPIRED` / `PAYMENT_FAILED` / `CANCELLED`).
   - Set `Booking.reconciliation = { status: 'LATE_PAYMENT_DETECTED', detectedAt: now, notes: 'Gateway captured after slot release' }`.
   - Set `Payment.status = 'CAPTURED'`, `Payment.capturedAt = now`, `Payment.gatewayPaymentId`, `Payment.reconciliationStatus = 'LATE_CAPTURE_REFUND_PENDING'`.
   - Insert `AuditLog` (`action: 'LATE_PAYMENT_DETECTED'`) and `EmailOutbox` (`templateKey: 'ADMIN_RECONCILIATION_ALERT'`, `idempotencyKey: 'booking:' + bookingId + ':late_payment_alert'`).
   - Mark `WebhookEvent` `'PROCESSED'`, commit transaction.
   - Post-commit: emit Socket.IO `reconciliation:alert` to `tenant:{tenantId}:admin`.

2. **Stage 2 — Automated Refund & Recovery (Outside Transaction + 30s Sweep)**:
   - Immediately post-commit (and retried every `30s` by the embedded reconciliation sweep if the first outbound call fails):
   - Call `PaymentGateway.refundPayment({ paymentId, gatewayPaymentId, gatewayPaymentIntentId, amountMinor: payment.amountMinor, reason: 'expired_hold_late_capture', idempotencyKey: 'late_refund_' + paymentId })`.
   - **On Refund Accepted (`PENDING` or `SUCCEEDED`)**:
     - Atomic Tx: Update `Booking.reconciliation.status = (status === 'SUCCEEDED' ? 'RECONCILED_REFUNDED' : 'AUTO_REFUND_INITIATED')`, `Payment.status = (status === 'SUCCEEDED' ? 'REFUNDED' : 'REFUND_PENDING')`, `Payment.reconciliationStatus = (status === 'SUCCEEDED' ? 'LATE_CAPTURE_REFUNDED' : 'LATE_CAPTURE_REFUND_PENDING')`, `Payment.gatewayRefundId`, `AuditLog` (`LATE_PAYMENT_AUTO_REFUNDED`), and `EmailOutbox` (`LATE_PAYMENT_REFUND_NOTICE`, `idempotencyKey: 'booking:' + bookingId + ':late_refund_notice'`).
   - **On Refund Failure After Bounded Retries (e.g., 5 attempts or permanent gateway error like insufficient merchant balance / already disputed)**:
     - Escalate `Booking.reconciliation.status = 'MANUAL_ACTION_REQUIRED'`, `Payment.reconciliationStatus = 'MANUAL_REVIEW_REQUIRED'`, emit Socket.IO `reconciliation:alert` + `ADMIN_RECONCILIATION_ALERT` email (`idempotencyKey: 'booking:' + bookingId + ':manual_recon_alert'`).
   - Tenant admins view unresolved incidents via `GET /api/v1/tenants/:tenantId/reconciliations` and mark manual resolution via `POST /api/v1/tenants/:tenantId/reconciliations/:bookingId/resolve`.

---

## 4. Real-Time (Socket.IO) & `EmailOutbox` Worker Security

### 4.1 Socket.IO Handshake, Room Authorization & Post-Commit Guarantees

- **Adapter Choice**: Built-in Socket.IO in-memory adapter on the single Render Free instance (**0 Upstash Redis commands**).
- **Handshake JWT Verification (`io.use`)**:
  - Require `socket.handshake.auth.token` containing a valid short-lived Access JWT (do NOT rely on cross-origin cookies during WS upgrade).
  - Verify JWT signature, expiration, `User.status === 'ACTIVE'`, and `passwordChangedAt`. Reject unauthorized handshakes with `Error('UNAUTHORIZED')` before connection establishes.
  - Attach verified `socket.data.auth = { userId, platformRole }` (never mutable from client events).
- **Room Subscriptions & Authorization**:
  - Clients request room subscription via explicit typed events (`subscribe:slots`, `subscribe:booking-updates`, `subscribe:provider`, `subscribe:admin`) supplying `{ tenantId, providerId? }`.
  - Server verifies every join against MongoDB:
    1. `tenant:{tenantId}:provider:{providerId}:slots`: Verify `Tenant { _id: tenantId, status: 'ACTIVE' }` and `ProviderProfile { _id: providerId, tenantId, isActive: true }`. Emits **only** `{ tenantId, providerId, slotStartUtc: string[], status: 'HELD' | 'RELEASED', expiresAt?: string }` (**zero customer PII, zero `bookingId`**).
    2. `tenant:{tenantId}:customer:{customerId}`: Verify `customerId === socket.data.auth.userId` AND active `TenantMembership(tenantId, userId)`.
    3. `tenant:{tenantId}:provider:{providerId}`: Verify active `TenantMembership(tenantId, userId)` AND (`role === 'TENANT_ADMIN'` OR `ProviderProfile { _id: providerId, tenantId, userId, isActive: true }`).
    4. `tenant:{tenantId}:admin`: Verify `TenantMembership { tenantId, userId, role: 'TENANT_ADMIN', status: 'ACTIVE' }`.
    5. **Booking-level authorization**: Any booking-specific subscription or sync check additionally verifies `Booking { _id: bookingId, tenantId }` belongs to `customerId === userId`, `providerId === actorProvider._id`, or `TENANT_ADMIN` within that tenant.
  - Socket disconnects/reconnects: On `reconnect`, frontend calls `GET /t/:slug/availability` and `GET /bookings` to recover any events missed during a Render 15-min spin-down or temporary network loss.
- **Post-Commit Emit Guarantee**:
  - Domain services publish events exclusively to `core/postCommitBus` **after** `await session.commitTransaction()` resolves. If a transaction aborts or retries, **zero** Socket.IO events are emitted.

### 4.2 `EmailOutbox` Delivery Flow, Quotas, Sweeps & Graceful Shutdown

- **Why MongoDB `EmailOutbox`**: Enqueued atomically inside the same `ClientSession` as `Booking` / `Payment` / `RefreshSession` mutations (`idempotencyKey` unique index prevents duplicate rows on retry), consuming **0 Upstash Redis polling commands**.
- **Pluggable Providers & Verified Free-Tier Quotas**:
  - `ResendAdapter` (`RESEND`): `3,000/month`, strict **100/day** UTC midnight cap (`429` error, no auto-queue). Note: unverified `onboarding@resend.dev` sender can ONLY email the Resend account owner; custom verified domain (SPF/DKIM/DMARC) is required for real customer emails.
  - `BrevoAdapter` (`BREVO`): `300/day` (~9,000/mo, queues up to 1,000 overflow, adds `"Sent with Brevo"` footer on free tier).
  - `MockAdapter` (`MOCK`): Captures payloads in-memory/test buffer for Jest & local dev.
- **Atomic Worker Claim & Delivery**:
  1. Claim due record atomically:
     ```javascript
     EmailOutbox.findOneAndUpdate(
       { status: 'PENDING', nextAttemptAt: { $lte: now } },
       { $set: { status: 'PROCESSING', lockOwner: INSTANCE_ID, lockedUntil: new Date(now.getTime() + 60_000) } },
       { sort: { nextAttemptAt: 1 }, new: true }
     )
     ```
  2. Render HTML/text from strict typed template (`templateKey` + `templatePayload`), HTML-escaping all user-supplied strings (`notes`, `fullName`, `reason`) to prevent HTML/CSS injection in emails.
  3. On success: mark `status: 'SENT'`, `sentAt: now`, `provider`, `providerMessageId`, `lockedUntil: null`.
  4. On transient error (`5xx`, network timeout): increment `attempts`; if `attempts >= maxAttempts (5)`, set `status: 'FAILED_DEAD_LETTER'`, else set `status: 'PENDING'`, `lockedUntil: null`, `nextAttemptAt = now + min(3600s, 30s * 2^attempts) + jitter(0..5s)`.
  5. On **quota / `429` rate limit** (`Resend` 100/day cap): parse `Retry-After` header (or schedule `nextAttemptAt` for next UTC midnight + `60s` jitter) and reset `status: 'PENDING'` without prematurely dead-lettering on the first quota bump (bounded by max 10 total attempts).
- **Embedded Recoverable Worker Sweeps (with `SIGTERM` Shutdown)**:
  - Runs all 5 sweeps on boot catch-up AND on bounded intervals while active:
    1. **Hold Expiration Sweep (`15s`)**: Finds `Booking { status: 'PENDING_PAYMENT', 'hold.expiresAt': { $lte: now } }` -> inspects latest `Payment` for `bookingId`: if latest `Payment.status === 'FAILED'` (not `HOLD_EXPIRED`/`USER_CANCELLED`), atomic Tx transitions `Booking -> PAYMENT_FAILED`, `SlotClaim -> RELEASED (PAYMENT_FAILED)`, enqueues `PAYMENT_FAILED`, emits `slot:released` + `payment:failed`; otherwise transitions `Booking -> EXPIRED`, `SlotClaim -> RELEASED (HOLD_EXPIRED)`, fails `CREATED/PENDING` `Payment`s, enqueues `BOOKING_EXPIRED` `EmailOutbox` + `AuditLog`, emits post-commit `slot:released` + `booking:expired`.
    2. **EmailOutbox Dispatch Sweep (`15s` + post-commit wakeup)**: Claims & delivers up to `10` due `EmailOutbox` items per tick.
    3. **Stale Outbox Lock Recovery (`30s`)**: Resets `EmailOutbox { status: 'PROCESSING', lockedUntil: { $lte: now } }` back to `'PENDING'` so crashes/`SIGKILL` never orphan emails.
    4. **Appointment Reminder Sweep (`60s`)**: Claims `Booking { status: 'CONFIRMED', reminderSentAt: null, serviceStartUtc: { $gt: now, $lte: now + 24h } }` via `findOneAndUpdate`, sets `reminderSentAt: now`, enqueues `EmailOutbox` (`BOOKING_REMINDER`, `idempotencyKey: 'booking:' + id + ':reminder_24h'`).
    5. **Late-Payment Reconciliation & Stuck-Refund Sweep (`30s`)**: Retries pending auto-refunds where `Booking.reconciliation.status IN ['LATE_PAYMENT_DETECTED', 'AUTO_REFUND_INITIATED']`, duplicate-attempt late captures where `Payment { reconciliationStatus: 'LATE_CAPTURE_REFUND_PENDING', gatewayRefundId: null }`, and interrupted cancellation refunds where `Payment { status: 'REFUND_PENDING', gatewayRefundId: null, refundInitiatedAt: { $lte: now - 15_000 } }`.
  - **Graceful Shutdown (`SIGTERM` / `SIGINT` — Render 30s Limit)**:
    1. Trigger `AbortController` to stop starting new sweep iterations.
    2. Close HTTP/Socket.IO listener (`server.close()`), stopping new incoming connections.
    3. Wait up to `22 seconds` for active transactions and outbound gateway/email requests to complete.
    4. Close Mongoose connection pool and Redis client cleanly before `process.exit(0)`.
