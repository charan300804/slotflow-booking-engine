# REST API v1 Contract, Analytics, Testing & Deployment Plan

> Aligned with [architecture.md](./architecture.md), [database-design.md](./database-design.md), and [security-and-payments.md](./security-and-payments.md).

---

## 1. API v1 Conventions & OpenAPI Strategy

### 1.1 Base Path, Versioning & Envelopes

- **Base URL**: `/api/v1`
- **Success Envelope**:
  ```json
  {
    "success": true,
    "data": {},
    "meta": { "page": 1, "limit": 20, "total": 42, "totalPages": 3 },
    "requestId": "req_01J..."
  }
  ```
- **Error Envelope**:
  ```json
  {
    "success": false,
    "error": {
      "code": "SLOT_ALREADY_CLAIMED",
      "message": "One or more requested time segments are no longer available.",
      "details": [{ "field": "serviceStartUtc", "issue": "Overlaps existing claim" }],
      "retryable": false
    },
    "requestId": "req_01J..."
  }
  ```
- **Pagination Defaults**: `page` (int `>= 1`, default `1`), `limit` (int `1..100`, default `20`), deterministic sort (`createdAt: -1, _id: -1` or `serviceStartUtc: 1, _id: 1`).
- **Tenant Context Resolution**:
  - Public catalog/availability routes use `/t/:tenantSlug/...`.
  - Tenant management routes use `/tenants/:tenantId/...`.
  - Operational booking/payment routes (`/bookings`, `/payments`) accept `X-Tenant-Id` (ObjectId) or `X-Tenant-Slug` header, validated server-side against `TenantMembership`.
- **Idempotency-Key Header**: Required on `POST /bookings` (`8..128` chars) and supported on `POST /bookings/:bookingId/payment-session` and `POST /payments/:paymentId/refund`.

### 1.2 OpenAPI 3.1 Code-First Strategy

- **Single Source of Truth**: Define request/response DTOs using **Zod** + `@asteasolutions/zod-to-openapi` inside each module's `*.schema.ts`.
- **Zero Drift**: Controllers execute the exact Zod schema for runtime validation that registers into the OpenAPI 3.1 generator (`GET /api/v1/openapi.json` and `/api/v1/docs` in non-production).
- **CI Enforcement**: `npm run openapi:check` executes the generator in CI and fails if schema generation throws or drifts from committed snapshots.

---

## 2. REST API v1 Endpoint Contract

### 2.1 Auth & Session Endpoints (`/api/v1/auth`)

| Method | Path | Auth / RBAC | Key Validation & Request Body | Responses & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/auth/register` | Public (Rate-limited) | `email`, `password` (12–128 strong), `fullName`, `phone?`, optional `tenantSlug?` (auto-joins as `CUSTOMER`) | `201` `{ user, accessToken, memberships }` + sets `HttpOnly` `rt` cookie + `csrf_token` cookie |
| `POST` | `/auth/login` | Public (Rate-limited) | `email`, `password`, optional `tenantSlug?` | `200` `{ user, accessToken, memberships }` + sets `rt` + `csrf_token` cookies; `401` constant-time generic error |
| `POST` | `/auth/refresh` | Cookie `rt` + `Origin` + `X-CSRF-Token` | No body required | `200` `{ accessToken }` + rotates `rt` cookie; `401` + revokes whole `familyId` on token reuse |
| `GET` | `/auth/csrf` | Public (`Origin`-checked) | Bootstraps CSRF cookie if absent | `200` `{ csrfToken }`, sets `csrf_token` cookie |
| `POST` | `/auth/logout` | Cookie `rt` + `Origin` + `X-CSRF-Token` | Revokes session family | `204 No Content`, clears `rt` + `csrf_token` cookies |
| `POST` | `/auth/logout-all` | Bearer JWT | Revokes all active `RefreshSession`s for `userId` | `204 No Content`, clears current cookies |
| `GET` | `/auth/me` | Bearer JWT | — | `200` `{ user, memberships[] }` |
| `POST` | `/auth/forgot-password` | Public (Rate-limited) | `email` | `202` uniform message; enqueues `PASSWORD_RESET` in `EmailOutbox` if active user exists |
| `POST` | `/auth/reset-password` | Public (Action Token) | `token`, `newPassword` | `200` updates `passwordHash` & `passwordChangedAt`, revokes all `RefreshSession`s |
| `POST` | `/auth/change-password` | Bearer JWT | `currentPassword`, `newPassword` | `200` updates `passwordChangedAt`, revokes all `RefreshSession`s |
| `POST` | `/auth/invitations/accept` | Public (`PENDING_INVITE`) or Bearer JWT (`ACTIVE`) | `token`, `fullName?`, `password?` (required **only** when `User.status === 'PENDING_INVITE'`; ignored/never overwrites `passwordHash` for already-`ACTIVE` users) | `200` sets `User.status -> ACTIVE` (if pending) and flips `TenantMembership.status` `INVITED -> ACTIVE` in Tx |

### 2.2 Tenants, Onboarding & Memberships (`/api/v1/tenants`, `/api/v1/t`, `/api/v1/platform`)

| Method | Path | Auth / RBAC | Key Validation & Request Body | Responses & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/t/:tenantSlug` | Public | `:tenantSlug` (`^[a-z0-9-]{3,50}$`) | `200` safe public tenant config (`name`, `slug`, `timezone`, `currency`, `bookingSettings`, `branding`, `enabledGateways`) |
| `POST` | `/t/:tenantSlug/join` | Bearer JWT (Active `User`) | No body required | `201`/`200` idempotently creates `TenantMembership { role: 'CUSTOMER', status: 'ACTIVE' }` in active tenant; returns `200` unchanged if already `ACTIVE`; `403` if existing membership is `SUSPENDED` |
| `POST` | `/tenants` | Bearer JWT (Any active user) | `name`, `slug`, `timezone` (IANA), `currency` (ISO 4217), optional `bookingSettings` | `201` creates `Tenant` + `TenantMembership (TENANT_ADMIN)` + `AuditLog` in Tx |
| `GET` | `/tenants/:tenantId` | `TENANT_ADMIN` | `:tenantId` | `200` full tenant config (never secrets) |
| `PATCH` | `/tenants/:tenantId` | `TENANT_ADMIN` | `name?`, `timezone?`, `bookingSettings?`, `paymentConfig?`, `branding?` | `200` updates tenant + writes `AuditLog` |
| `GET` | `/tenants/:tenantId/members` | `TENANT_ADMIN` | Query: `role?`, `status?`, `page`, `limit` | `200` paginated member list joined with safe `User` summary |
| `POST` | `/tenants/:tenantId/members/invite` | `TENANT_ADMIN` | `email`, `role` (`TENANT_ADMIN \| PROVIDER`), `fullName?` | `201` creates `User (status: 'PENDING_INVITE')` if new (or links existing `User`) + `TenantMembership (INVITED)` + `EmailOutbox (USER_INVITATION)` in Tx |
| `PATCH` | `/tenants/:tenantId/members/:memberId` | `TENANT_ADMIN` | `role?`, `status?` (`ACTIVE \| SUSPENDED`) | `200` updates membership (cannot demote/suspend last `TENANT_ADMIN`) + `AuditLog` |
| `GET` | `/platform/tenants` | `PLATFORM_SUPER_ADMIN` | Query: `status?`, `page`, `limit` | `200` paginated tenant directory |
| `PATCH` | `/platform/tenants/:tenantId/status` | `PLATFORM_SUPER_ADMIN` | `status` (`ACTIVE \| SUSPENDED`), `reason` | `200` updates `Tenant.status` + `AuditLog` |

### 2.3 Services (`/api/v1/t/:tenantSlug/services`, `/api/v1/tenants/:tenantId/services`)

| Method | Path | Auth / RBAC | Key Validation & Request Body | Responses & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/t/:tenantSlug/services` | Public | Query: `category?`, `page`, `limit` | `200` active services (`isActive: true`) sorted by `displayOrder` |
| `GET` | `/tenants/:tenantId/services` | `TENANT_ADMIN \| PROVIDER` | Query: `isActive?`, `page`, `limit` | `200` all tenant services (including inactive) |
| `POST` | `/tenants/:tenantId/services` | `TENANT_ADMIN` | `name`, `slug`, `durationMinutes` (`15..480`, `%15===0`), `beforeBufferMinutes`, `afterBufferMinutes`, `priceMinor` (int `>=100`, enforces Stripe/Razorpay minimum in v1), `currency` (`=== tenant.currency`) | `201` created service |
| `PATCH` | `/tenants/:tenantId/services/:serviceId` | `TENANT_ADMIN` | Partial editable fields (`durationMinutes` / `priceMinor` changes do NOT alter historical `Booking` snapshots) | `200` updated service |
| `DELETE` | `/tenants/:tenantId/services/:serviceId` | `TENANT_ADMIN` | Soft-deactivates (`isActive: false`) | `200` preserves historical `Booking` integrity |

### 2.4 Providers (`/api/v1/t/:tenantSlug/providers`, `/api/v1/tenants/:tenantId/providers`)

| Method | Path | Auth / RBAC | Key Validation & Request Body | Responses & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/t/:tenantSlug/providers` | Public | Query: `serviceId?`, `page`, `limit` | `200` active providers (filtered by `serviceIds` if `serviceId` provided) |
| `GET` | `/tenants/:tenantId/providers` | `TENANT_ADMIN \| PROVIDER` | Query: `isActive?`, `page`, `limit` | `200` provider profiles |
| `POST` | `/tenants/:tenantId/providers` | `TENANT_ADMIN` | `userId`, `displayName`, `slug`, `timezone` (IANA), `serviceIds[]`, `bio?`, `specialty?` | `201` verifies `userId` has active `TenantMembership` in tenant |
| `PATCH` | `/tenants/:tenantId/providers/:providerId` | `TENANT_ADMIN` or owning `PROVIDER` | `TENANT_ADMIN`: all fields; `PROVIDER`: `bio?`, `specialty?`, `timezone?`, `displayName?` only | `200` updated profile |

### 2.5 Availability Rules, Exceptions & Slot Queries

| Method | Path | Auth / RBAC | Key Validation & Request Body | Responses & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/tenants/:tenantId/providers/:providerId/availability-rules` | `TENANT_ADMIN` or owning `PROVIDER` | Query: `serviceId?` | `200` weekly rules (`dayOfWeek 1..7`) |
| `PUT` | `/tenants/:tenantId/providers/:providerId/availability-rules` | `TENANT_ADMIN` or owning `PROVIDER` | Array of rules (`dayOfWeek`, `isWorkingDay`, `workingWindows[]`, `breaks[]`, `serviceId?`, `effectiveFrom?`, `effectiveTo?`) | `200` validates `HH:mm` `:00/:15/:30/:45`, non-overlapping windows; atomic replacement in Tx |
| `GET` | `/tenants/:tenantId/providers/:providerId/availability-exceptions` | `TENANT_ADMIN` or owning `PROVIDER` | Query: `fromLocal?`, `toLocal?` | `200` date exceptions |
| `POST` | `/tenants/:tenantId/providers/:providerId/availability-exceptions` | `TENANT_ADMIN` or owning `PROVIDER` | `dateLocal` (`YYYY-MM-DD`), `type` (`HOLIDAY_CLOSED \| BLOCKED_WINDOW \| CUSTOM_HOURS`), `windows[]`, `reason?` | `201` created exception |
| `DELETE` | `/tenants/:tenantId/providers/:providerId/availability-exceptions/:exceptionId` | `TENANT_ADMIN` or owning `PROVIDER` | `:exceptionId` | `204` deleted exception |
| `GET` | `/t/:tenantSlug/availability` | Public (Rate-limited) | Query: `providerId`, `serviceId`, `fromUtc` (ISO), `toUtc` (ISO, max 14-day window) | `200` `{ providerTimezone, slots: [{ slotStartUtc, serviceEndUtc, localStartDisplay, localOffset }] }` (excludes active unexpired `SlotClaim`s) |

### 2.6 Bookings (`/api/v1/bookings`)

| Method | Path | Auth / RBAC | Key Validation & Request Body | Responses & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/bookings` | `CUSTOMER` or `TENANT_ADMIN` (+ `X-Tenant-Id`/`X-Tenant-Slug` + `Idempotency-Key` header) | `providerId`, `serviceId`, `serviceStartUtc` (`%15m === 0`), `gateway` (`STRIPE \| RAZORPAY`), `notes?`, `customerId?` (**forbidden** for `CUSTOMER` -> `400`; `TENANT_ADMIN` walk-in only, verified active in tenant) | `201` `{ booking, payment, paymentSession }` (or `200` if `(tenantId, createdByUserId, idempotencyKey)` matches `idempotencyRequestHash`); `409 IDEMPOTENCY_KEY_CONFLICT` if params differ; `409 SLOT_ALREADY_CLAIMED` / `SLOT_NOT_AVAILABLE`; `502 PAYMENT_GATEWAY_UNAVAILABLE` if Tx #1 succeeded but gateway failed |
| `GET` | `/bookings` | `TENANT_ADMIN \| PROVIDER \| CUSTOMER` (+ tenant header) | Query: `status?`, `fromUtc?`, `toUtc?`, `providerId?`, `page`, `limit` | `200` paginated; `CUSTOMER` forced to `customerId === auth.userId`, `PROVIDER` forced to `providerId === actorProvider._id` |
| `GET` | `/bookings/:bookingId` | Owner `CUSTOMER`, assigned `PROVIDER`, or `TENANT_ADMIN` (+ tenant header) | `:bookingId` | `200` booking + latest payment summary |
| `POST` | `/bookings/:bookingId/cancel` | Owner `CUSTOMER` or `TENANT_ADMIN` (+ tenant header) | `reason?`, `issueRefund?` (`TENANT_ADMIN` override only) | `200` transitions `PENDING_PAYMENT -> CANCELLED` or `CONFIRMED -> REFUND_PENDING/CANCELLED`, releases `SlotClaim`s, emits `slot:released` |

### 2.7 Payments, Refunds, Reconciliation & Webhooks

| Method | Path | Auth / RBAC | Key Validation & Request Body | Responses & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/bookings/:bookingId/payment-session` | Owner `CUSTOMER` or `TENANT_ADMIN` (+ tenant header) | `gateway?` (`STRIPE \| RAZORPAY`) | `200` retries/retrieves active payment session while `Booking.status === 'PENDING_PAYMENT'`, `hold.expiresAt > now`, and no payment is `AUTHORIZED`/`CAPTURED` (Razorpay returns existing `gatewayOrderId`; Stripe calls `paymentIntents.retrieve()`); `409 HOLD_EXPIRED` / `INVALID_STATE_TRANSITION` |
| `GET` | `/payments/:paymentId` | Owner `CUSTOMER` or `TENANT_ADMIN` (+ tenant header) | `:paymentId` | `200` payment record (non-secret fields only) |
| `POST` | `/payments/:paymentId/refund` | `TENANT_ADMIN` (+ `Idempotency-Key` optional) | `reason` (**v1 full refunds only**: partial `amountMinor` rejected `400 VALIDATION_ERROR`) | `200` two-phase Tx-first (`Booking & Payment -> REFUND_PENDING`, `SlotClaim -> RELEASED (REFUNDED)`, post-commit `slot:released`) then outside-Tx `PaymentGateway.refundPayment()` (recoverable via Sweep #5) |
| `GET` | `/tenants/:tenantId/reconciliations` | `TENANT_ADMIN` | Query: `status?`, `page`, `limit` | `200` bookings requiring late-payment inspection/resolution |
| `POST` | `/tenants/:tenantId/reconciliations/:bookingId/resolve` | `TENANT_ADMIN` | `resolutionNotes` (mark `MANUAL_ACTION_REQUIRED -> RECONCILED_REFUNDED` after offline refund/verification) | `200` updated reconciliation + `AuditLog` |
| `POST` | `/webhooks/stripe` | Public (`Stripe-Signature` HMAC on raw body) | `express.raw({ type: 'application/json', limit: '1mb' })` | `200` `{ received: true }`; `400` invalid signature |
| `POST` | `/webhooks/razorpay` | Public (`X-Razorpay-Signature` HMAC on raw body) | `express.raw({ type: 'application/json', limit: '1mb' })` | `200` `{ received: true }`; `400` invalid signature |

### 2.8 Analytics, Audit Logs & Health

| Method | Path | Auth / RBAC | Key Validation & Request Body | Responses & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/tenants/:tenantId/analytics/overview` | `TENANT_ADMIN` (or `PROVIDER` scoped to own `providerId`) | Query: `fromUtc`, `toUtc` (max 366d), `currency?`, `providerId?` | `200` KPI summary (Section 3) |
| `GET` | `/tenants/:tenantId/analytics/revenue-timeseries` | `TENANT_ADMIN` (or `PROVIDER` own scope) | Query: `fromUtc`, `toUtc`, `granularity` (`day \| week \| month`), `providerId?` | `200` timezone-grouped series in `Tenant.timezone` |
| `GET` | `/tenants/:tenantId/analytics/providers` | `TENANT_ADMIN` | Query: `fromUtc`, `toUtc` | `200` per-provider bookings, captured revenue, refunds, conversion |
| `GET` | `/tenants/:tenantId/analytics/services` | `TENANT_ADMIN` | Query: `fromUtc`, `toUtc` | `200` per-service booking volume & revenue |
| `GET` | `/platform/analytics/overview` | `PLATFORM_SUPER_ADMIN` | Query: `fromUtc`, `toUtc` | `200` tenant counts, platform booking counts, aggregate GMV by currency |
| `GET` | `/tenants/:tenantId/audit-logs` | `TENANT_ADMIN` | Query: `resourceType?`, `resourceId?`, `action?`, `page`, `limit` | `200` paginated immutable audit log |
| `GET` | `/health` | Public | Liveness probe | `200` `{ status: 'ok', uptimeSeconds }` |
| `GET` | `/ready` | Public | Readiness probe (`mongoose.connection.db.admin().ping()` + Redis mode) | `200` `{ db: 'up', redis: 'up \| fallback' }`; `503` if Mongo down |

### 2.9 Standardized Error Codes

| Error Code | HTTP | Retryable | Trigger |
| :--- | :---: | :---: | :--- |
| `VALIDATION_ERROR` | `400` | No | Zod schema failure, non-15-min timestamp, invalid IANA zone, `$` operator input |
| `WEBHOOK_INVALID_SIGNATURE` | `400` | No | Stripe `constructEvent` or Razorpay `timingSafeEqual` mismatch |
| `AUTH_INVALID_CREDENTIALS` | `401` | No | Bad email/password |
| `AUTH_TOKEN_EXPIRED` / `AUTH_REFRESH_INVALID` | `401` | No | Expired JWT or unknown/expired refresh token |
| `AUTH_TOKEN_REUSE_DETECTED` | `401` | No | Rotated/revoked refresh token replayed (entire family revoked) |
| `CSRF_ORIGIN_MISMATCH` / `CSRF_TOKEN_INVALID` | `403` | No | Origin/Referer or `X-CSRF-Token` mismatch on cookie endpoint |
| `FORBIDDEN` / `TENANT_ACCESS_DENIED` | `403` | No | Missing `TenantMembership`, wrong RBAC role, or IDOR ownership mismatch |
| `TENANT_NOT_FOUND` / `RESOURCE_NOT_FOUND` | `404` | No | Slug/ID missing or belongs to another tenant |
| `SLOT_ALREADY_CLAIMED` | `409` | No | Active `SlotClaim` `E11000` collision (no retry) |
| `SLOT_NOT_AVAILABLE` | `409` | No | Outside provider working windows, `minNoticeMinutes`, or `HOLIDAY_CLOSED` |
| `HOLD_EXPIRED` / `CANCELLATION_WINDOW_CLOSED` / `INVALID_STATE_TRANSITION` | `409` | No | Action disallowed for current booking/payment state or cutoff |
| `IDEMPOTENCY_KEY_CONFLICT` | `409` | No | `Idempotency-Key` reused with a different booking request payload hash |
| `RATE_LIMITED` | `429` | Yes | Upstash/in-memory rate limit exceeded (`Retry-After` returned) |
| `PAYMENT_GATEWAY_UNAVAILABLE` | `502` | Yes | Stripe/Razorpay timeout/error after Tx #1 commit (returns `bookingId` + retry endpoint) |
| `WEBHOOK_IN_FLIGHT` | `503` | Yes | Duplicate webhook arrived concurrently while first `RECEIVED` event is actively executing |
| `DATABASE_CONCURRENCY_EXHAUSTED` | `503` | Yes | `TransientTransactionError` / `WriteConflict` persisted across 3 bounded retries |

---

## 3. Analytics Aggregation Pipeline Definitions

All tenant analytics enforce:
1. Mandatory server-injected leading `$match` on `tenantId` (plus `providerId` when caller is `PROVIDER`).
2. Required UTC date window `[fromUtc, toUtc)` bounded to `<= 366 days`, `allowDiskUse: false` (Atlas M0 memory guard).
3. All monetary outputs remain in **integer minor units grouped by `currency`** (never silently summing `USD` cents with `INR` paise).

### 3.1 Financial Metrics Pipeline (`Payment` Collection)

**Key Financial Invariant**:
- **Gross Captured Revenue** filters by **`capturedAt`** in `[fromUtc, toUtc)` across `status: { $in: ['CAPTURED', 'REFUND_PENDING', 'REFUNDED'] }` and `reconciliationStatus: 'NONE'` (or separates `LATE_CAPTURE_*` so accidental late captures pending auto-refund are tracked distinctly rather than inflating earned revenue!). Wait: if a payment was captured in October and refunded in November, filtering `status: { $in: ['CAPTURED', 'REFUND_PENDING', 'REFUNDED'] }` ensures October's Gross Captured Revenue stays accurate!
- **Refunds** filter by **`refundedAt`** in `[fromUtc, toUtc)` with `status: 'REFUNDED'`, summing `refundedAmountMinor`.
- **Net Collected Revenue** = `grossCapturedMinor - refundedMinor` (cash-basis over `[fromUtc, toUtc)`, per currency).
- **Failed Payments** filter by **`createdAt`** in `[fromUtc, toUtc)` with `status: 'FAILED'`, counting attempts and attempted `amountMinor`.

```javascript
// 1. Captured Revenue Pipeline
// Hits index: { tenantId: 1, status: 1, capturedAt: -1 } OR { tenantId: 1, providerId: 1, status: 1, capturedAt: -1 }
[
  {
    $match: {
      tenantId,
      ...(providerId ? { providerId } : {}),
      status: { $in: ['CAPTURED', 'REFUND_PENDING', 'REFUNDED'] },
      capturedAt: { $gte: fromUtc, $lt: toUtc }
    }
  },
  {
    $group: {
      _id: {
        currency: '$currency',
        localBucket: {
          $dateToString: { date: '$capturedAt', format: bucketFormat, timezone: tenant.timezone }
        },
        isLateCapture: { $ne: ['$reconciliationStatus', 'NONE'] }
      },
      grossCapturedMinor: { $sum: '$amountMinor' },
      capturedCount: { $sum: 1 }
    }
  }
]

// 2. Refunds Pipeline
// Hits partial index: { tenantId: 1, refundedAt: -1 } OR { tenantId: 1, providerId: 1, refundedAt: -1 }
[
  {
    $match: {
      tenantId,
      ...(providerId ? { providerId } : {}),
      status: 'REFUNDED',
      refundedAt: { $gte: fromUtc, $lt: toUtc }
    }
  },
  {
    $group: {
      _id: {
        currency: '$currency',
        localBucket: {
          $dateToString: { date: '$refundedAt', format: bucketFormat, timezone: tenant.timezone }
        },
        isLateCaptureRefund: { $eq: ['$reconciliationStatus', 'LATE_CAPTURE_REFUNDED'] }
      },
      refundedMinor: { $sum: '$refundedAmountMinor' },
      refundCount: { $sum: 1 }
    }
  }
]

// 3. Failed Payments Pipeline (hits index: { tenantId: 1, status: 1, createdAt: -1 })
[
  {
    $match: {
      tenantId,
      ...(providerId ? { providerId } : {}),
      status: 'FAILED',
      createdAt: { $gte: fromUtc, $lt: toUtc }
    }
  },
  {
    $group: {
      _id: { currency: '$currency', failureCode: { $ifNull: ['$failureCode', 'UNKNOWN'] } },
      failedCount: { $sum: 1 },
      failedAttemptedMinor: { $sum: '$amountMinor' }
    }
  }
]
```
*(Because `Payment` stores immutable `providerId`, all tenant and `PROVIDER`-scoped financial aggregations stay strictly single-collection and index-backed with zero `$lookup` joins).*

### 3.2 Booking Value & Conversion Pipeline (`Booking` Collection)

**Distinction**: **Booking Value** (`pricing.totalMinor` on `Booking`) is strictly separated into:
- `confirmedBookingValueMinor`: bookings with `confirmedAt != null` (reached `CONFIRMED`, even if later cancelled/refunded).
- `pendingHoldValueMinor`: active `PENDING_PAYMENT` holds (never counted as revenue).
- **Conversion Rate**: `confirmedBookings / totalInitiatedBookings` (where `confirmedBookings` = count with `confirmedAt != null`), alongside `expirationRate = expiredCount / total` and `paymentFailureRate = paymentFailedCount / total`.

```javascript
// Hits index: { tenantId: 1, createdAt: -1, status: 1 } (or { tenantId: 1, providerId: 1, serviceStartUtc: 1, status: 1 })
[
  {
    $match: {
      tenantId,
      ...(providerId ? { providerId } : {}),
      createdAt: { $gte: fromUtc, $lt: toUtc }
    }
  },
  {
    $group: {
      _id: {
        currency: '$pricing.currency',
        localBucket: {
          $dateToString: { date: '$createdAt', format: bucketFormat, timezone: tenant.timezone }
        }
      },
      totalInitiated: { $sum: 1 },
      confirmedCount: { $sum: { $cond: [{ $ne: ['$confirmedAt', null] }, 1, 0] } },
      expiredCount: { $sum: { $cond: [{ $eq: ['$status', 'EXPIRED'] }, 1, 0] } },
      paymentFailedCount: { $sum: { $cond: [{ $eq: ['$status', 'PAYMENT_FAILED'] }, 1, 0] } },
      cancelledOrRefundedCount: {
        $sum: { $cond: [{ $in: ['$status', ['CANCELLED', 'REFUND_PENDING', 'REFUNDED']] }, 1, 0] }
      },
      confirmedBookingValueMinor: {
        $sum: { $cond: [{ $ne: ['$confirmedAt', null] }, '$pricing.totalMinor', 0] }
      },
      initiatedBookingValueMinor: { $sum: '$pricing.totalMinor' }
    }
  }
]
```
`bucketFormat` maps `granularity` (`day` -> `'%Y-%m-%d'`, `week` -> `'%G-W%V'`, `month` -> `'%Y-%m'`) using MongoDB 8.0's built-in IANA `$dateToString` timezone support.

### 3.3 Provider, Service & Platform Analytics Pipelines

```javascript
// 4. Provider Breakdown (GET /tenants/:tenantId/analytics/providers)
// Combines Booking conversion per providerId + Payment captured/refunded per providerId
// Booking side (hits { tenantId: 1, createdAt: -1, status: 1 }):
[
  { $match: { tenantId, createdAt: { $gte: fromUtc, $lt: toUtc } } },
  {
    $group: {
      _id: { providerId: '$providerId', currency: '$pricing.currency' },
      providerName: { $first: '$providerSnapshot.displayName' },
      totalInitiated: { $sum: 1 },
      confirmedCount: { $sum: { $cond: [{ $ne: ['$confirmedAt', null] }, 1, 0] } },
      confirmedBookingValueMinor: { $sum: { $cond: [{ $ne: ['$confirmedAt', null] }, '$pricing.totalMinor', 0] } }
    }
  }
]
// Merged in service layer with Payment captured ($match { tenantId, status: { $in: ['CAPTURED','REFUND_PENDING','REFUNDED'] }, reconciliationStatus: 'NONE', capturedAt }) and refunded ($match { tenantId, status: 'REFUNDED', refundedAt }) grouped by { providerId, currency }.

// 5. Service Breakdown (GET /tenants/:tenantId/analytics/services)
[
  { $match: { tenantId, createdAt: { $gte: fromUtc, $lt: toUtc } } },
  {
    $group: {
      _id: { serviceId: '$serviceId', currency: '$pricing.currency' },
      serviceName: { $first: '$serviceSnapshot.name' },
      totalInitiated: { $sum: 1 },
      confirmedCount: { $sum: { $cond: [{ $ne: ['$confirmedAt', null] }, 1, 0] } },
      cancelledOrRefundedCount: { $sum: { $cond: [{ $in: ['$status', ['CANCELLED', 'REFUND_PENDING', 'REFUNDED']] }, 1, 0] } },
      expiredCount: { $sum: { $cond: [{ $eq: ['$status', 'EXPIRED'] }, 1, 0] } },
      confirmedBookingValueMinor: { $sum: { $cond: [{ $ne: ['$confirmedAt', null] }, '$pricing.totalMinor', 0] } }
    }
  },
  { $sort: { confirmedBookingValueMinor: -1 } }
]

// 6. Platform Overview (GET /platform/analytics/overview — PLATFORM_SUPER_ADMIN only)
// Pipeline A (Tenant summary): Tenant.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }])
// Pipeline B (Global Payment GMV):
[
  { $match: { status: { $in: ['CAPTURED', 'REFUND_PENDING', 'REFUNDED'] }, reconciliationStatus: 'NONE', capturedAt: { $gte: fromUtc, $lt: toUtc } } },
  { $group: { _id: '$currency', grossCapturedMinor: { $sum: '$amountMinor' }, capturedCount: { $sum: 1 } } }
]
// Plus Booking count in [fromUtc, toUtc) grouped by status; rate-limited + strictly forbidden to tenant roles.
```

---

## 4. Comprehensive Jest + Supertest + Replica-Set Test Plan

### 4.1 Test Infrastructure & Environment Setup

- **Framework**: `jest` + `ts-jest` (or `@swc/jest`), `supertest`, `socket.io-client`.
- **Database**:
  - Default CI & isolated suite: `mongodb-memory-server` (`MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } })`) supporting full multi-document ACID transactions and partial unique indexes (`--runInBand` for deterministic transaction/timing suites; locally `MONGOMS_SYSTEM_BINARY` can point to `C:\Program Files\MongoDB\Server\8.2\bin\mongod.exe`).
  - Heavy concurrency stress profile: optional `TEST_MONGODB_URI=mongodb://127.0.0.1:27017/booking_stress_test?replicaSet=rs0` against local Windows MongoDB `v8.2.1` `rs0`.
- **External Dependencies**:
  - `PaymentGateway`: Deterministic test doubles + real `Stripe.webhooks.generateTestHeaderString` / real Razorpay `crypto.createHmac('sha256', ...)` signed webhook fixtures.
  - `EmailOutbox`: `EMAIL_PROVIDER=mock` capturing sent envelopes in memory for exact assertion.
  - `RateLimitStore`: Tested against both local Redis (`127.0.0.1:6379` with isolated `test:` key prefix cleaned in `afterAll`) and simulated Redis failure (verifying fallback limiter).

### 4.2 Test Suites & Required Assertions

1. **Suite 1 — Authentication, JWT & Refresh Token Reuse (`auth.spec.ts`)**:
   - Register, password complexity rejection (`<12` chars, missing digit/symbol), login timing/generic errors.
   - Access JWT payload omits `passwordHash` and expires cleanly after 15m (using Jest fake timers / signed expired token).
   - `passwordChangedAt` invalidates previously issued Access JWTs and revokes all `RefreshSession`s.
   - **Refresh Rotation & Reuse Detection**:
     - `login` -> `RT1` (`familyId: F1`).
     - `POST /auth/refresh` with `RT1` -> returns `RT2`, marks `RT1` `revokedReason: 'ROTATED'`, keeps `RT1` in DB until `ttlCleanupAt`.
     - Replay `RT1` -> returns `401 AUTH_TOKEN_REUSE_DETECTED`, marks `RT2` (and whole `F1`) `revokedReason: 'REUSE_DETECTED'`, writes `AuditLog`, subsequent `RT2` fails `401`.
   - `logout` revokes active family; `logout-all` revokes all families across multiple devices.

2. **Suite 2 — Multi-Tenant Isolation & IDOR (`isolation-rbac.spec.ts`)**:
   - Seed Tenant A (`alpha`) and Tenant B (`beta`), each with Admin, Provider 1, Provider 2, Customer 1, Customer 2, plus `PLATFORM_SUPER_ADMIN`.
   - `POST /t/:tenantSlug/join` creates `CUSTOMER` membership for an existing global user in Tenant B idempotently without modifying roles, and blocks `SUSPENDED` members (`403`).
   - `POST /auth/invitations/accept` sets password only for `PENDING_INVITE` new users and preserves existing `ACTIVE` users' `passwordHash`.
   - Verify client-supplied `tenantId`/`customerId` tampering in body/headers is rejected (`400` for `CUSTOMER` sending `customerId`) or ignored without active `TenantMembership`.
   - Cross-tenant read/mutate attempts (`TENANT_ADMIN` A accessing Tenant B bookings, services, providers, analytics, audit logs, reconciliations) -> `403`/`404`.
   - `CUSTOMER` 1 attempting `GET/POST cancel/payment-session` on `CUSTOMER` 2's booking or payment -> `403`.
   - `PROVIDER` 1 attempting to update `PROVIDER` 2's `AvailabilityRule`/`AvailabilityException` or view `PROVIDER` 2's bookings -> `403`.
   - `CUSTOMER` attempting `TENANT_ADMIN` or `PLATFORM_SUPER_ADMIN` endpoints -> `403`.

3. **Suite 3 — Availability Engine & DST Transitions (`availability-dst.spec.ts`)**:
   - Weekly rules + breaks + service-specific `AvailabilityRule` override precedence.
   - `AvailabilityException` precedence: `HOLIDAY_CLOSED` wipes entire day; `CUSTOM_HOURS` replaces base weekly windows; `BLOCKED_WINDOW` carves out partial blocks.
   - `Asia/Kolkata` (`UTC+05:30`) produces clean 15-min UTC grid slots.
   - **Spring-Forward (`America/New_York`, `2026-03-08`)**: shift `01:00-05:00` skips `02:00..02:59` (`06:45Z` next slot is `07:00Z` = `03:00 EDT`); rule entirely inside `02:00-02:45` yields 0 slots; shift `02:30-06:00` clamps to `[03:00 EDT, 06:00 EDT)`.
   - **Fall-Back (`America/New_York`, `2026-11-01`)**: shift `00:00-04:00` generates distinct UTC slots for both `01:00 EDT` (`05:00Z`) and `01:00 EST` (`06:00Z`), and two customers can independently book `05:00Z` and `06:00Z` without collision.
   - **Concurrent Schedule Change Revalidation**: Customer queries open slots, admin posts `HOLIDAY_CLOSED` exception, customer submits `POST /bookings` -> Tx #1 revalidation rejects with `409 SLOT_NOT_AVAILABLE`.

4. **Suite 4 — Concurrency Stress Test (`booking-concurrency.spec.ts`, 100+ Simultaneous Requests)**:
   - **Test 4A (100+ Identical Slot Race)**: Fire `120` simultaneous `Promise.all` `POST /api/v1/bookings` calls from distinct customers for the exact same `(tenantId, providerId, serviceStartUtc)`. Assert:
     - Exactly `1` HTTP `201` (`Booking.status === 'PENDING_PAYMENT'`).
     - `119` HTTP `409 SLOT_ALREADY_CLAIMED` (zero `500` errors!).
     - MongoDB `SlotClaim.countDocuments({ tenantId, providerId, isActive: true }) === expectedSegments`.
   - **Test 4B (100+ Partially Overlapping Variable-Duration & Buffer Race)**: Fire `100` concurrent `POST /bookings` across overlapping start times (`09:30Z`, `09:45Z`, `10:00Z`, `10:15Z`) and mixed services (`30m + 15m beforeBuffer`, `60m + 15m afterBuffer`). Assert:
     - All surviving created bookings have **strictly disjoint** `[effectiveStartUtc, effectiveEndUtc)` intervals!
     - Zero duplicate `(tenantId, providerId, slotStartUtc)` active `SlotClaim`s.
   - **Test 4C (Hold Expiry & Re-Booking + Inline Stale Reclamation)**:
     - Expire hold (`hold.expiresAt < now`) -> run worker sweep -> `Booking: EXPIRED`, `SlotClaim: RELEASED (isActive: false)` -> new customer books exact same slot `201` cleanly (historical `RELEASED` claims intact!).
     - Simulate Render cold-start race where hold expired in DB (`expiresAt < now`) BEFORE sweep ran -> new customer `POST /bookings` triggers inline stale reclamation once and succeeds `201`!
   - **Test 4D (Idempotency Replay & Conflict)**: 20 concurrent identical requests with same `Idempotency-Key` from same customer -> create exactly 1 `Booking`, return `200`/`201` cleanly without colliding on own `SlotClaim`; reusing the same `Idempotency-Key` with a different `(providerId, serviceId, serviceStartUtc)` -> `409 IDEMPOTENCY_KEY_CONFLICT`.

5. **Suite 5 — Payment Webhooks, Refunds & Late-Payment Reconciliation (`payments-webhooks.spec.ts`)**:
   - Invalid Stripe/Razorpay signature or parsed-then-reserialized body -> `400`, zero DB change.
   - Duplicate webhook delivery (`evt_1` / `X-Razorpay-Event-Id`) -> second call `200`, `WebhookEvent` stays single row; concurrent in-flight `RECEIVED` race returns `503 WEBHOOK_IN_FLIGHT`; stale `RECEIVED >60s` or `FAILED` reclaims cleanly.
   - Out-of-order: webhook arrives before `createOrderOrIntent()` persists `gatewayOrderId` (resolved via `metadata`/`notes`), and late `createOrderOrIntent()` DB save does NOT revert `CAPTURED -> PENDING`.
   - **In-Session Card Retry & Delayed `PAYMENT_FAILED` Transitions**:
     - `payment.failed` / `pi.failed` while `hold.expiresAt > now` marks `Payment` `FAILED`, keeps `Booking: PENDING_PAYMENT` & `SlotClaim: HELD`, allowing card #2 / Razorpay same-order `pay_2` capture or `POST /bookings/:id/payment-session` (`Attempt #2`) to confirm the booking.
     - Hold expiry after failed `Payment` attempt transitions `Booking -> PAYMENT_FAILED` (`SlotClaim: RELEASED`, `releaseReason: 'PAYMENT_FAILED'`); delayed `payment.failed` from superseded `Attempt #1` cannot fail a booking with active `Attempt #2`; `payment.failed` arriving after `CAPTURED` is ignored.
   - **Duplicate Capture Across Two Distinct `Payment` Attempts**: `Attempt #2` confirms `Booking` (`CONFIRMED`), then delayed capture webhook for superseded `Attempt #1` transitions `Attempt #1` to `CAPTURED` + `LATE_CAPTURE_REFUND_PENDING` and triggers automated refund on `Attempt #1` without altering `Booking` or `SlotClaim`s.
   - **Late-Payment Capture After Hold Expiry**:
     - Booking expires at `T+10m` (`Booking: EXPIRED`, `SlotClaim: RELEASED`); Customer B books same slot (`CONFIRMED`).
     - Customer A's `payment_intent.succeeded` / `payment.captured` webhook arrives -> Customer B's booking remains untouched (`CONFIRMED`), Customer A's booking stays `EXPIRED` with `reconciliation.status: 'AUTO_REFUND_INITIATED'`, gateway `refundPayment()` called once, `ADMIN_RECONCILIATION_ALERT` + `LATE_PAYMENT_REFUND_NOTICE` queued -> subsequent `refund.updated (succeeded)` transitions to `RECONCILED_REFUNDED`.
   - Refund failure escalation -> `MANUAL_ACTION_REQUIRED` + admin resolve endpoint.
   - Customer cancellation inside vs outside `cancellationWindowMinutes`; `POST /payments/:id/refund` rejects partial refund (`400`) and executes full refund + Sweep #5 stuck-refund recovery.

6. **Suite 6 — Socket.IO Room Security & Post-Commit Guarantees (`realtime.spec.ts`)**:
   - Unauthenticated / expired / wrong-secret handshake rejected.
   - Customer A rejected from joining Customer B's room or `tenant:{id}:admin` room; Provider A rejected from Provider B's private room.
   - `:slots` room receives `slot:held` and `slot:released` **only after** transaction commits (aborted Tx emits nothing), and payload contains **zero** PII (`customerId`, `customerSnapshot`, `bookingId` absent).

7. **Suite 7 — Security Controls & Analytics (`security-analytics.spec.ts`)**:
   - NoSQLi payloads (`{ "$ne": null }`, `{ "$gt": "" }`, prototype keys) rejected `400`.
   - CSRF check on `/auth/refresh` & `/auth/logout` rejects missing/bad `Origin` or `X-CSRF-Token` (`403`).
   - Rate limiter returns `429` + `Retry-After` on burst and gracefully falls back when Redis errors.
   - Log spy + API DTO assertions confirm `passwordHash`, `STRIPE_WEBHOOK_SECRET`, `Authorization`, and refresh tokens never leak.
   - Analytics assertions verify Gross Captured Revenue vs Pending Hold Value vs Refunds vs Net Collected Revenue vs Conversion Rate across multi-currency and DST dates in `Tenant.timezone`.

---

## 5. Deployment, CI/CD & Free-Tier Operations Plan

### 5.1 GitHub Actions CI/CD Pipeline (`.github/workflows/ci.yml`)

Triggered on `pull_request` and `push` to `main`:
1. **Setup**: `ubuntu-latest`, Node `22.x`, install `libcurl4` (required by `mongodb-memory-server` binaries on Ubuntu), cache npm/pnpm store + `~/.cache/mongodb-memory-server`.
2. **Backend Quality Gates**:
   - `npm run lint` (ESLint + import-cycle check enforcing DAG boundaries)
   - `npm run typecheck` (`tsc --noEmit`)
   - `npm run openapi:check` (verify OpenAPI spec generation from Zod schemas)
   - `npm test -- --runInBand` (full Jest + Supertest + `MongoMemoryReplSet` suite including concurrency test)
3. **Frontend Quality Gates**:
   - `npm --prefix web run typecheck`
   - `npm --prefix web run build` (Vite React 19 production bundle verification)
4. **Deploy CD (`main` branch only, after all jobs pass)**:
   - Trigger Render Deploy Hook (`RENDER_DEPLOY_HOOK_URL`) or native Render GitHub auto-deploy (wait-for-CI enabled).
   - Vercel native GitHub integration deploys static SPA from `web/` (or `vercel deploy --prod`).

### 5.2 Platform Provisioning Topology

| Component | Service & Tier | Key Configuration |
| :--- | :--- | :--- |
| **Frontend SPA** | Vercel Hobby | Static Vite + React 19 build. Recommended custom domain `app.<domain>`; free-tier fallback adds `vercel.json` rewrite `/api/:path* -> https://<api>.onrender.com/api/:path*` so REST auth cookies stay first-party same-origin. |
| **Backend API + Worker** | Render Free Web Service | Node `22`, `npm run build && node dist/server.js`, health check `/api/v1/health`, `RUN_EMBEDDED_WORKER=true`, graceful `SIGTERM` drain (`<25s` inside Render's `30s` limit). *(Optional standalone worker `node dist/worker.js` when upgrading to paid Render Worker).* |
| **Database** | MongoDB Atlas M0 | 3-node replica set (`mongodb+srv://...`), `maxPoolSize=10`, Atlas Network Access `0.0.0.0/0` (required due to dynamic Render IPs) + strong SCRAM user + TLS, TTL archival indexes on `AuditLog` (180d), `WebhookEvent` (90d), `EmailOutbox` `SENT` (90d), released `SlotClaim` (90d), `RefreshSession` (`ttlCleanupAt`). |
| **Rate Limiting** | Upstash Redis Free | `@upstash/redis` REST URL + Token (`500k` cmds/mo). **Strictly** rate limiting + optional 60s tenant slug cache (**never** BullMQ or `@socket.io/redis-adapter`). |
| **Transactional Email** | Resend (primary) / Brevo (fallback) | Verified custom sending domain (SPF/DKIM/DMARC); `EmailOutbox` treats `429` daily cap (`100/day` Resend, `300/day` Brevo) as retryable backoff. |
| **Payments** | Stripe Test & Razorpay Test | Raw-body webhooks configured to `/api/v1/webhooks/stripe` and `/api/v1/webhooks/razorpay`. Local dev uses `stripe listen` and `ngrok http 4000` (for Razorpay Test Dashboard webhook URL). |

### 5.3 Complete `.env.example` Inventory

```ini
# === Server & Runtime ===
NODE_ENV=development
PORT=4000
APP_INSTANCE_ID=local-dev-1
RUN_EMBEDDED_WORKER=true
CORS_ORIGINS=http://localhost:5173
TRUST_PROXY=1

# === MongoDB (Replica Set Required for ACID Transactions) ===
MONGODB_URI=mongodb://127.0.0.1:27017/saas_booking?replicaSet=rs0
MONGODB_MAX_POOL_SIZE=10

# === Auth & Security Secrets (Generate 32+ Byte Random Secrets) ===
JWT_ACCESS_SECRET=replace_with_64_hex_char_secret
JWT_ACCESS_EXPIRES_IN=15m
JWT_ACTION_SECRET=replace_with_distinct_64_hex_char_secret
REFRESH_TOKEN_TTL_DAYS=7
REFRESH_FAMILY_MAX_DAYS=30
COOKIE_SECURE=false
COOKIE_SAME_SITE=lax
COOKIE_DOMAIN=

# === Rate Limiting (Upstash REST in Prod; Local TCP Redis or In-Memory in Dev) ===
RATE_LIMIT_STORE=redis
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=
REDIS_URL=redis://127.0.0.1:6379

# === Payment Gateways (Test Mode Keys) ===
STRIPE_SECRET_KEY=sk_test_replace_me
STRIPE_WEBHOOK_SECRET=whsec_replace_me
RAZORPAY_KEY_ID=rzp_test_replace_me
RAZORPAY_KEY_SECRET=replace_me
RAZORPAY_WEBHOOK_SECRET=replace_me

# === Transactional Email ===
EMAIL_PROVIDER=mock
EMAIL_FROM=Bookings <no-reply@example.com>
RESEND_API_KEY=
BREVO_API_KEY=

# === Frontend (web/.env.example) ===
VITE_API_BASE_URL=/api/v1
VITE_SOCKET_URL=http://localhost:4000
VITE_STRIPE_PUBLISHABLE_KEY=pk_test_replace_me
VITE_RAZORPAY_KEY_ID=rzp_test_replace_me
```

### 5.4 Operational Trade-Offs & Free-Tier Caveats

| Platform Limit | Operational Risk | Architectural Mitigation | Paid Graduation Path |
| :--- | :--- | :--- | :--- |
| **Render Free 15m Spin-Down & ~60s Cold Start** | Scheduled timers pause while asleep; first request after idle waits ~1 min. | Startup catch-up sweep + read-time `expiresAt > now` guard + inline stale-hold reclamation on `E11000` + `EmailOutbox` DB persistence + client reconnect REST sync. | Render Starter ($7/mo) eliminates spin-down; run `node dist/worker.js` as dedicated Worker. |
| **Render Free 750 hrs/month** | Workspace-wide pool (~1 service 24/7); extra always-on services exhaust quota mid-month. | Single modular monolith web service with embedded worker (`RUN_EMBEDDED_WORKER=true`). | Dedicated API + Worker services on paid plan. |
| **Atlas M0 512 MB Storage & 500 Conn Cap** | Writes fail abruptly if 512 MB exceeded; connection churn drops pools. | `maxPoolSize=10`, lean DTOs (no raw webhook/HTML dumps), partial indexes on hot active rows, 90d/180d archival TTLs on historical logs/released claims. | Atlas M10+ (auto-scaling storage, VPC peering/PrivateLink, dedicated IPs). |
| **Upstash Free 500k Commands/Month** | Polling queues (BullMQ) or Socket.IO Redis Pub/Sub silently hit quota & reject commands. | MongoDB `EmailOutbox`, single-node Socket.IO in-memory adapter, Upstash restricted to rate limiting with `ephemeralCache` + automatic in-memory fallback. | Upstash Pay-as-you-go + `@socket.io/redis-adapter` when scaling >1 API instance. |
| **Resend 100/day / Brevo 300/day** | Traffic spikes trigger `429` and drop transactional confirmations if sent inline. | `EmailOutbox` treats `429` as retryable backoff until next window without blocking booking/webhook HTTP paths. | Paid Resend/Postmark plan with dedicated IP reputation. |
| **Vercel + Render PSL Cross-Site Cookies** | Safari ITP / Chrome block `SameSite=None` cookies across `*.vercel.app` & `*.onrender.com`. | Same-site custom subdomains (`app.` + `api.`) or Vercel `/api/*` rewrite fallback + JWT handshake auth for Socket.IO. | Custom parent domain (`app.domain.com` + `api.domain.com`). |
