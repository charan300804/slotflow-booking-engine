# Database Design — MongoDB & Mongoose Schema Specification

## 1. Global Storage, Monetary & Temporal Conventions

- **Database Engine**: MongoDB 8.0+ (MongoDB Atlas M0 3-node Replica Set in production; single-node `rs0` or `MongoMemoryReplSet` in dev/test for multi-document ACID transactions).
- **ODM**: Mongoose 8.x with `strict: 'throw'` (or strict schema filtering + Zod input validation at controller boundaries) and `timestamps: true` (`createdAt`, `updatedAt` in UTC).
- **Atlas M0 Resource Discipline**:
  - **512 MB total storage hard cap** (data + indexes): Keep documents lean, store bounded metadata only (never dump unredacted raw payment webhooks or full HTML email bodies), and apply targeted archival TTLs ONLY on terminal historical logs/released claims where noted.
  - **500 concurrent connection limit**: Single API process configures `maxPoolSize: 10, minPoolSize: 1, serverSelectionTimeoutMS: 5000`.
  - **Multi-Tenancy Index Rule**: Every tenant-scoped collection places `tenantId` as the **leading field** in compound indexes so tenant isolation filters are always index-backed.
- **Monetary Representation (Integer Minor Currency Units)**:
  - All monetary amounts (`priceMinor`, `amountMinor`, `refundedAmountMinor`, `subtotalMinor`, `taxMinor`, `totalMinor`) are stored as **non-negative JavaScript safe integers** (`Number.isInteger(v) && v >= 0`) representing the currency's smallest minor unit (e.g., `150000` paise = ₹1,500.00 INR; `5000` cents = $50.00 USD).
  - Floating-point numbers are strictly forbidden for financial math to prevent IEEE-754 rounding errors.
  - `currency` is stored as a 3-letter uppercase ISO 4217 string (`'USD' | 'INR' | 'EUR' | 'GBP'`, etc.).
- **Temporal Representation**:
  - All point-in-time instants (`slotStartUtc`, `serviceStartUtc`, `expiresAt`, `capturedAt`, `createdAt`, etc.) are persisted as UTC `Date` (`ISODate`).
  - Recurring wall-clock schedule rules (`AvailabilityRule`, `AvailabilityException`) use local strings (`dateLocal: 'YYYY-MM-DD'`, `startTime: 'HH:mm'`, `endTime: 'HH:mm'`) evaluated against IANA timezone strings (`'Asia/Kolkata'`, `'America/New_York'`).

---

## 2. Entity Schemas (All 14 Collections)

### 2.1 `Tenant` (`tenants`)
Represents an isolated business workspace.

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `name` | `String` | Yes | `trim`, len `2..120` | Display name |
| `slug` | `String` | Yes | `lowercase`, `trim`, `^[a-z0-9-]{3,50}$` | Globally unique; reserved slugs (`api`, `admin`, `auth`, `webhooks`, `health`, `ready`, `docs`, `platform`) disallowed |
| `status` | `String` Enum | Yes | `'ACTIVE' \| 'SUSPENDED'`, default `'ACTIVE'` | |
| `timezone` | `String` | Yes | Valid IANA zone (`IANAZone.isValidZone`), default `'UTC'` | Default business timezone |
| `currency` | `String` | Yes | Uppercase 3-char ISO 4217 (`^[A-Z]{3}$`), default `'USD'` | Tenant default billing currency |
| `bookingSettings.slotStepMinutes` | `Number` | Yes | Constant `15` | Fixed 15-min UTC grid invariant |
| `bookingSettings.defaultHoldMinutes` | `Number` | Yes | Int `5..30`, default `10` | Unpaid checkout hold duration |
| `bookingSettings.minNoticeMinutes` | `Number` | Yes | Int `0..43200`, default `60` | Minimum lead time before slot start |
| `bookingSettings.maxAdvanceBookingDays` | `Number` | Yes | Int `1..365`, default `60` | Booking horizon |
| `bookingSettings.cancellationWindowMinutes` | `Number` | Yes | Int `0..43200`, default `120` | Cutoff before `serviceStartUtc` for self-service cancellation |
| `paymentConfig.enabledGateways` | `[String]` | Yes | Subset of `['STRIPE', 'RAZORPAY']`, default `['STRIPE', 'RAZORPAY']` | Non-secret gateway capabilities |
| `paymentConfig.defaultGateway` | `String` Enum | Yes | `'STRIPE' \| 'RAZORPAY'`, default `'STRIPE'` | |
| `branding.supportEmail` | `String` | No | Valid email | Public customer support contact |
| `branding.primaryColor` | `String` | No | `^#[0-9A-Fa-f]{6}$` | |
| `ownerUserId` | `ObjectId` (`User`) | Yes | Ref `User` | Primary tenant creator/owner |
| `createdAt`, `updatedAt` | `Date` | Auto | UTC `ISODate` | |

---

### 2.2 `User` (`users`)
Global platform identity (one account can hold memberships across multiple tenants).

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `email` | `String` | Yes | `lowercase`, `trim`, valid email | Globally unique |
| `passwordHash` | `String` | Conditional | Argon2id hash string (`select: false`); required iff `status !== 'PENDING_INVITE'` | Null/absent for unaccepted staff invites; never serialized in DTOs or logs |
| `fullName` | `String` | Yes | `trim`, len `2..100` | |
| `phone` | `String` | No | E.164 pattern `^\+[1-9]\d{6,14}$` | Optional contact |
| `platformRole` | `String` Enum | Yes | `'STANDARD' \| 'PLATFORM_SUPER_ADMIN'`, default `'STANDARD'` | Global super-admin capability |
| `status` | `String` Enum | Yes | `'PENDING_INVITE' \| 'ACTIVE' \| 'SUSPENDED'`, default `'ACTIVE'` | `'PENDING_INVITE'` until invited staff sets password via `/auth/invitations/accept` |
| `emailVerified` | `Boolean` | Yes | default `false` | |
| `lastLoginAt` | `Date` | No | UTC | |
| `passwordChangedAt` | `Date` | No | UTC | Invalidates JWTs issued prior to password change |
| `createdAt`, `updatedAt` | `Date` | Auto | UTC | |

---

### 2.3 `TenantMembership` (`tenant_memberships`)
Maps a `User` to a `Tenant` with a strictly enforced server-side role.

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `tenantId` | `ObjectId` (`Tenant`) | Yes | Immutable ref `Tenant` | Leading tenant key |
| `userId` | `ObjectId` (`User`) | Yes | Immutable ref `User` | |
| `role` | `String` Enum | Yes | `'TENANT_ADMIN' \| 'PROVIDER' \| 'CUSTOMER'` | Tenant-scoped RBAC role |
| `status` | `String` Enum | Yes | `'ACTIVE' \| 'INVITED' \| 'SUSPENDED'`, default `'ACTIVE'` | |
| `invitedByUserId` | `ObjectId` (`User`) | No | Ref `User` | Null for self-registered customers |
| `joinedAt` | `Date` | No | UTC | |
| `createdAt`, `updatedAt` | `Date` | Auto | UTC | |

*Note*: A `TENANT_ADMIN` who also delivers services (solo practitioner) receives a `ProviderProfile` in that tenant without needing multiple `TenantMembership` rows.

---

### 2.4 `Service` (`services`)
Bookable service catalog item belonging to a `Tenant`.

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `tenantId` | `ObjectId` (`Tenant`) | Yes | Immutable ref `Tenant` | |
| `name` | `String` | Yes | `trim`, len `2..120` | |
| `slug` | `String` | Yes | `lowercase`, `^[a-z0-9-]{2,60}$` | Unique per `tenantId` |
| `description` | `String` | No | Max `1000` chars | |
| `category` | `String` | No | `trim`, max `60` chars | |
| `durationMinutes` | `Number` | Yes | Int `15..480`, `v % 15 === 0` | Core service duration |
| `beforeBufferMinutes` | `Number` | Yes | Int `0..120`, `v % 15 === 0`, default `0` | Prep buffer before `serviceStartUtc` |
| `afterBufferMinutes` | `Number` | Yes | Int `0..120`, `v % 15 === 0`, default `0` | Cleanup buffer after `serviceEndUtc` |
| `priceMinor` | `Number` | Yes | Int `>= 100` | Authoritative price in minor currency units (v1 min `100` satisfies Stripe/Razorpay minimums) |
| `currency` | `String` | Yes | Uppercase ISO 4217 (`^[A-Z]{3}$`) | Must match `Tenant.currency` |
| `minNoticeMinutes` | `Number` | No | Int `0..43200` | Optional override of tenant default |
| `maxAdvanceBookingDays` | `Number` | No | Int `1..365` | Optional override of tenant default |
| `isActive` | `Boolean` | Yes | default `true` | Soft-disable without breaking past bookings |
| `displayOrder` | `Number` | Yes | Int, default `0` | Catalog UI sort order |
| `createdAt`, `updatedAt` | `Date` | Auto | UTC | |

---

### 2.5 `ProviderProfile` (`provider_profiles`)
Staff/practitioner profile linked to a `User` and `TenantMembership` within a `Tenant`.

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `tenantId` | `ObjectId` (`Tenant`) | Yes | Immutable ref `Tenant` | |
| `userId` | `ObjectId` (`User`) | Yes | Immutable ref `User` | Links to `User` account |
| `displayName` | `String` | Yes | `trim`, len `2..100` | Public booking name |
| `slug` | `String` | Yes | `lowercase`, `^[a-z0-9-]{2,60}$` | Unique per `tenantId` |
| `bio` | `String` | No | Max `1000` chars | |
| `specialty` | `String` | No | Max `100` chars | |
| `timezone` | `String` | Yes | Valid IANA timezone (`IANAZone.isValidZone`) | Defaults to `Tenant.timezone`; supports remote providers |
| `serviceIds` | `[ObjectId]` | Yes | Refs `Service`, default `[]` | Services this provider is qualified to perform |
| `isActive` | `Boolean` | Yes | default `true` | |
| `createdAt`, `updatedAt` | `Date` | Auto | UTC | |

---

### 2.6 `AvailabilityRule` (`availability_rules`)
Recurring weekly local schedule for a provider (and optional service-specific override).

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `tenantId` | `ObjectId` (`Tenant`) | Yes | Ref `Tenant` | |
| `providerId` | `ObjectId` (`ProviderProfile`) | Yes | Ref `ProviderProfile` | |
| `serviceId` | `ObjectId` (`Service`) | No | `null` = default schedule; non-null = service override | |
| `dayOfWeek` | `Number` | Yes | Int `1..7` (ISO weekday: 1=Mon..7=Sun) | Matches Luxon `weekday` |
| `isWorkingDay` | `Boolean` | Yes | default `true` | |
| `workingWindows` | `[{ startTime, endTime }]` | Yes | `startTime` in `00:00..23:45`, `endTime` in `00:15..24:00` on 15-min ticks (`startTime < endTime`), non-overlapping | E.g. `[{ startTime: '09:00', endTime: '17:00' }]` or `18:00..24:00` |
| `breaks` | `[{ startTime, endTime }]` | Yes | Same 15-min grid (`00:00..24:00`), `startTime < endTime`, default `[]` | Subtracted from `workingWindows` (e.g. lunch `12:00-13:00`) |
| `effectiveFrom` | `String` | No | `YYYY-MM-DD` (local) or `null` | Optional schedule start date |
| `effectiveTo` | `String` | No | `YYYY-MM-DD` (local) or `null` | Optional schedule end date |
| `isActive` | `Boolean` | Yes | default `true` | |
| `createdAt`, `updatedAt` | `Date` | Auto | UTC | |

---

### 2.7 `AvailabilityException` (`availability_exceptions`)
Date-specific overrides (holidays, PTO/leave, blocked intervals, special working hours) in the provider's IANA timezone.

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `tenantId` | `ObjectId` (`Tenant`) | Yes | Ref `Tenant` | |
| `providerId` | `ObjectId` (`ProviderProfile`) | Yes | Ref `ProviderProfile` | |
| `dateLocal` | `String` | Yes | `^\d{4}-\d{2}-\d{2}$` | Calendar date in `ProviderProfile.timezone` |
| `type` | `String` Enum | Yes | `'HOLIDAY_CLOSED' \| 'BLOCKED_WINDOW' \| 'CUSTOM_HOURS'` | Precedence: `HOLIDAY_CLOSED` > `CUSTOM_HOURS` - `BLOCKED_WINDOW` |
| `windows` | `[{ startTime, endTime }]` | Yes | Required non-empty for `BLOCKED_WINDOW` & `CUSTOM_HOURS`; `[]` for `HOLIDAY_CLOSED` | `startTime` in `00:00..23:45`, `endTime` in `00:15..24:00` on 15-min ticks (`startTime < endTime`) |
| `reason` | `String` | No | Max `200` chars | E.g., "Diwali Holiday", "Doctor Appointment" |
| `createdByUserId` | `ObjectId` (`User`) | Yes | Ref `User` | Audit accountability |
| `createdAt`, `updatedAt` | `Date` | Auto | UTC | |

---

### 2.8 `SlotClaim` (`slot_claims`)
Discrete 15-minute UTC occupancy lock preventing all partial, buffer, and concurrent overlaps.

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `tenantId` | `ObjectId` (`Tenant`) | Yes | Immutable ref `Tenant` | |
| `providerId` | `ObjectId` (`ProviderProfile`) | Yes | Immutable ref `ProviderProfile` | |
| `bookingId` | `ObjectId` (`Booking`) | Yes | Immutable ref `Booking` | Owning booking |
| `slotStartUtc` | `Date` | Yes | UTC `ISODate`; `getTime() % 900_000 === 0` | Exact 15-min UTC bucket start |
| `segmentType` | `String` Enum | Yes | `'BEFORE_BUFFER' \| 'SERVICE' \| 'AFTER_BUFFER'` | Segment role for diagnostics/UI |
| `status` | `String` Enum | Yes | `'HELD' \| 'CONFIRMED' \| 'RELEASED'` | Lifecycle state |
| `isActive` | `Boolean` | Yes | `true` iff `status IN ['HELD', 'CONFIRMED']`, else `false` (enforced by Mongoose `pre('validate')` hook & explicit query updates) | Controls partial unique index membership |
| `expiresAt` | `Date` | No | Required when `status === 'HELD'`; `null` when `CONFIRMED` or `RELEASED` | Hold expiration timestamp (not TTL-driven) |
| `releasedAt` | `Date` | No | Set when `status === 'RELEASED'` | Used for 90-day archival TTL only |
| `releaseReason` | `String` Enum | No | `'HOLD_EXPIRED' \| 'CANCELLED' \| 'PAYMENT_FAILED' \| 'REFUNDED' \| null` | Forensic release reason |
| `createdAt`, `updatedAt` | `Date` | Auto | UTC | |

---

### 2.9 `Booking` (`bookings`)
Authoritative booking record with immutable point-in-time snapshots and embedded lifecycle metadata.

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `tenantId` | `ObjectId` (`Tenant`) | Yes | Immutable ref `Tenant` | |
| `bookingCode` | `String` | Yes | Unique per `tenantId` (`BK-YYYYMMDD-<6-hex>`) | Human-readable support reference |
| `providerId` | `ObjectId` (`ProviderProfile`) | Yes | Ref `ProviderProfile` | |
| `serviceId` | `ObjectId` (`Service`) | Yes | Ref `Service` | |
| `customerId` | `ObjectId` (`User`) | Yes | Ref `User` | Booking owner |
| `createdByUserId` | `ObjectId` (`User`) | Yes | Immutable ref `User` | Caller who initiated booking (`customerId` for self-booking; `TENANT_ADMIN` `userId` for walk-ins) |
| `idempotencyKey` | `String` | Yes | Len `8..128` | Client retry deduplication key |
| `idempotencyRequestHash` | `String` | Yes | 64-char SHA-256 hex of `{ providerId, serviceId, serviceStartUtc, customerId }` | Detects payload mismatch on key reuse -> `409 IDEMPOTENCY_KEY_CONFLICT` |
| `status` | `String` Enum | Yes | `'PENDING_PAYMENT' \| 'CONFIRMED' \| 'CANCELLED' \| 'EXPIRED' \| 'PAYMENT_FAILED' \| 'REFUND_PENDING' \| 'REFUNDED'` | Authoritative booking state machine |
| `serviceStartUtc` | `Date` | Yes | UTC `ISODate`, 15-min aligned | Customer-facing appointment start |
| `serviceEndUtc` | `Date` | Yes | UTC `ISODate` (`> serviceStartUtc`) | `serviceStartUtc + durationMinutes` |
| `effectiveStartUtc` | `Date` | Yes | UTC `ISODate` (`<= serviceStartUtc`) | Includes `beforeBufferMinutes` |
| `effectiveEndUtc` | `Date` | Yes | UTC `ISODate` (`>= serviceEndUtc`) | Includes `afterBufferMinutes` |
| `occupiedSlotsUtc` | `[Date]` | Yes | Non-empty sorted UTC 15-min timestamps | Exact slots claimed in `SlotClaim` |
| `providerTimezone` | `String` | Yes | IANA snapshot | |
| `tenantTimezone` | `String` | Yes | IANA snapshot | |
| `serviceSnapshot` | `Object` | Yes | `{ name, durationMinutes, beforeBufferMinutes, afterBufferMinutes, priceMinor, currency }` | Frozen at booking creation |
| `providerSnapshot` | `Object` | Yes | `{ displayName, userId }` | Frozen at booking creation |
| `customerSnapshot` | `Object` | Yes | `{ fullName, email }` | Frozen at booking creation |
| `pricing` | `Object` | Yes | `{ subtotalMinor, taxMinor, totalMinor, refundedMinor, currency }` | Integer minor currency units (`>= 0`) |
| `hold` | `Object` | Yes | `{ expiresAt: Date, expiredAt?: Date, releasedAt?: Date }` | Hold tracking (default `createdAt + 10m`) |
| `cancellation` | `Object` | No | `{ cancelledAt?: Date, cancelledByUserId?: ObjectId, cancelledByRole?: String, reason?: String, refundEligible?: Boolean }` | Embedded cancellation details |
| `reconciliation` | `Object` | Yes | `{ status: 'NONE' \| 'LATE_PAYMENT_DETECTED' \| 'AUTO_REFUND_INITIATED' \| 'RECONCILED_REFUNDED' \| 'MANUAL_ACTION_REQUIRED', detectedAt?: Date, resolvedAt?: Date, notes?: String }` | Late-payment capture safety state |
| `confirmedAt` | `Date` | No | UTC | Set upon payment capture |
| `reminderSentAt` | `Date` | No | UTC | Prevents duplicate reminder emails |
| `notes` | `String` | No | Max `500` chars | Customer notes |
| `createdAt`, `updatedAt` | `Date` | Auto | UTC | |

---

### 2.10 `Payment` (`payments`)
Tracks individual payment gateway orders/intents, captures, failures, and refunds.

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `tenantId` | `ObjectId` (`Tenant`) | Yes | Immutable ref `Tenant` | |
| `bookingId` | `ObjectId` (`Booking`) | Yes | Immutable ref `Booking` | |
| `providerId` | `ObjectId` (`ProviderProfile`) | Yes | Immutable ref `ProviderProfile` | Denormalized from `Booking.providerId` for index-backed `PROVIDER` financial analytics (zero `$lookup`) |
| `customerId` | `ObjectId` (`User`) | Yes | Immutable ref `User` | |
| `gateway` | `String` Enum | Yes | `'STRIPE' \| 'RAZORPAY'` | |
| `attemptNumber` | `Number` | Yes | Int `>= 1`, default `1` | Supports payment session retry while hold active |
| `idempotencyKey` | `String` | Yes | Unique global string (e.g. `pay_{paymentId}` or `bk_{bookingId}_att_{n}`) | Passed to gateway `createOrderOrIntent` |
| `amountMinor` | `Number` | Yes | Int `>= 100` | Authoritative server-calculated amount |
| `refundedAmountMinor` | `Number` | Yes | Int `0` or `amountMinor` (v1 full refunds only) | Partial refunds are disallowed in v1 to keep `Payment`/`Booking`/`SlotClaim` state machines deterministic |
| `currency` | `String` | Yes | Uppercase 3-char ISO 4217 | |
| `status` | `String` Enum | Yes | `'CREATED' \| 'PENDING' \| 'AUTHORIZED' \| 'CAPTURED' \| 'FAILED' \| 'REFUND_PENDING' \| 'REFUNDED'` | Authoritative payment state machine |
| `reconciliationStatus` | `String` Enum | Yes | `'NONE' \| 'LATE_CAPTURE_REFUND_PENDING' \| 'LATE_CAPTURE_REFUNDED' \| 'MANUAL_REVIEW_REQUIRED'`, default `'NONE'` | Tracks payment captured after `Booking` expired |
| `gatewayOrderId` | `String` | No | Razorpay `order_xxx` (nullable) | Indexed partial unique `(gateway, gatewayOrderId)` |
| `gatewayPaymentIntentId` | `String` | No | Stripe `pi_xxx` (nullable) | Indexed partial unique `(gateway, gatewayPaymentIntentId)` |
| `gatewayPaymentId` | `String` | No | Razorpay `pay_xxx` / Stripe `ch_xxx` | |
| `gatewayRefundId` | `String` | No | Stripe `re_xxx` / Razorpay `rfnd_xxx` | |
| `failureCode` | `String` | No | Max `80` chars | Safe error code (e.g. `HOLD_EXPIRED`, `USER_CANCELLED`, `SUPERSEDED_BY_NEW_ATTEMPT`, gateway decline code) |
| `failureReason` | `String` | No | Max `300` chars | Redacted diagnostic message |
| `authorizedAt` | `Date` | No | UTC | |
| `capturedAt` | `Date` | No | UTC | Used in captured revenue analytics |
| `refundInitiatedAt` | `Date` | No | UTC | |
| `refundedAt` | `Date` | No | UTC | Used in refund analytics |
| `metadata` | `Map/Object` | No | Flat key-value summary only | Strictly NO card PAN, CVV, or auth secrets |
| `createdAt`, `updatedAt` | `Date` | Auto | UTC | |

---

### 2.11 `WebhookEvent` (`webhook_events`)
Idempotency & verification ledger for incoming Stripe and Razorpay webhooks.

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `gateway` | `String` Enum | Yes | `'STRIPE' \| 'RAZORPAY'` | |
| `eventId` | `String` | Yes | Stripe `evt_xxx`; Razorpay `x-razorpay-event-id` or deterministic `sha256(event + entityId + createdAt)` | Deduplicates webhook retries |
| `eventType` | `String` | Yes | E.g. `'payment_intent.succeeded'`, `'payment.captured'` | |
| `tenantId` | `ObjectId` (`Tenant`) | No | Resolved from payment/order metadata | |
| `bookingId` | `ObjectId` (`Booking`) | No | Resolved target booking | |
| `paymentId` | `ObjectId` (`Payment`) | No | Resolved target payment | |
| `signatureVerified` | `Boolean` | Yes | Must be `true` before processing | Verified via raw-body HMAC/SDK |
| `payloadHash` | `String` | Yes | 64-char SHA-256 hex of raw request buffer | Tamper/drift verification |
| `processingStatus` | `String` Enum | Yes | `'RECEIVED' \| 'PROCESSED' \| 'IGNORED_DUPLICATE_OR_STALE' \| 'FAILED'` | |
| `sanitizedSummary` | `Object` | No | Minimal allowlisted non-PII fields (`gatewayPaymentId`, `amountMinor`, `currency`, `status`) | Prevents Atlas M0 bloat from huge raw payloads |
| `errorMessage` | `String` | No | Max `500` chars | |
| `attempts` | `Number` | Yes | Int `>= 1`, default `1` | Incremented if failed webhook retried |
| `receivedAt` | `Date` | Yes | UTC | |
| `processedAt` | `Date` | No | UTC | |

---

### 2.12 `RefreshSession` (`refresh_sessions`)
Opaque hashed refresh token store supporting rotation chains and reuse-attack family revocation.

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `userId` | `ObjectId` (`User`) | Yes | Immutable ref `User` | |
| `familyId` | `String` | Yes | UUIDv4 | Shared across one login lineage for family revocation |
| `tokenHash` | `String` | Yes | 64-char SHA-256 hex of 256-bit random token | Plaintext token NEVER persisted |
| `parentSessionId` | `ObjectId` (`RefreshSession`) | No | Previous token in rotation chain | |
| `replacedBySessionId` | `ObjectId` (`RefreshSession`) | No | Next token in rotation chain | |
| `activeTenantId` | `ObjectId` (`Tenant`) | No | Optional active tenant context | |
| `userAgent` | `String` | No | Max `256` chars | Device metadata |
| `ipAddress` | `String` | No | Masked or IPv4/IPv6 string (max `45` chars) | Security audit context |
| `expiresAt` | `Date` | Yes | UTC (e.g. `now + 7d` per token) | Token validity cutoff |
| `ttlCleanupAt` | `Date` | Yes | UTC (`familyCreatedAt + 30d + 7d`) | Keeps rotated tokens around for full family lifetime so reuse attacks are always detected before Atlas M0 TTL cleanup |
| `revokedAt` | `Date` | No | UTC (`null` when active) | |
| `revokedReason` | `String` Enum | No | `'ROTATED' \| 'REUSE_DETECTED' \| 'LOGOUT' \| 'LOGOUT_ALL' \| 'PASSWORD_CHANGED' \| 'ADMIN_REVOKED' \| null` | |
| `lastUsedAt` | `Date` | No | UTC | |
| `createdAt`, `updatedAt` | `Date` | Auto | UTC | |

---

### 2.13 `EmailOutbox` (`email_outbox`)
Transactional email delivery queue stored in MongoDB (zero Upstash Redis polling cost).

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `tenantId` | `ObjectId` (`Tenant`) | No | Ref `Tenant` (nullable for global auth emails) | |
| `bookingId` | `ObjectId` (`Booking`) | No | Ref `Booking` | |
| `userId` | `ObjectId` (`User`) | No | Ref `User` | |
| `idempotencyKey` | `String` | Yes | Unique string (e.g. `booking:{id}:confirmed`) | Prevents duplicate email enqueue across retries |
| `toEmail` | `String` | Yes | `lowercase`, valid email | |
| `templateKey` | `String` Enum | Yes | `'BOOKING_HOLD_CREATED' \| 'BOOKING_CONFIRMED' \| 'BOOKING_CANCELLED' \| 'BOOKING_EXPIRED' \| 'PAYMENT_FAILED' \| 'BOOKING_REMINDER' \| 'REFUND_PROCESSED' \| 'LATE_PAYMENT_REFUND_NOTICE' \| 'ADMIN_RECONCILIATION_ALERT' \| 'USER_INVITATION' \| 'PASSWORD_RESET'` | |
| `subject` | `String` | Yes | Max `200` chars | |
| `templatePayload` | `Object` | Yes | Compact JSON variables only (no full HTML blobs) | Rendered by worker template engine |
| `status` | `String` Enum | Yes | `'PENDING' \| 'PROCESSING' \| 'SENT' \| 'FAILED_DEAD_LETTER'`, default `'PENDING'` | |
| `attempts` | `Number` | Yes | Int `0..10`, default `0` | |
| `maxAttempts` | `Number` | Yes | Int, default `5` | Exponential backoff cap |
| `nextAttemptAt` | `Date` | Yes | UTC, default `now` | Controls exponential backoff & `429` / `Retry-After` quota rescheduling |
| `lockedUntil` | `Date` | No | UTC (`null` unless `PROCESSING`) | Enables stale lock recovery after crash |
| `lockOwner` | `String` | No | Instance ID / PID | Identifies worker holding lease |
| `provider` | `String` Enum | No | `'RESEND' \| 'BREVO' \| 'MOCK'` | Delivery provider used |
| `providerMessageId` | `String` | No | Provider tracking ID | |
| `lastError` | `String` | No | Max `500` chars | |
| `sentAt` | `Date` | No | UTC | Used for 90-day archival TTL on `SENT` emails |
| `createdAt`, `updatedAt` | `Date` | Auto | UTC | |

---

### 2.14 `AuditLog` (`audit_logs`)
Immutable append-only security and domain event log.

| Field | Type / Enum | Required | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `_id` | `ObjectId` | Auto | Primary key | |
| `tenantId` | `ObjectId` (`Tenant`) | No | Ref `Tenant` (`null` for global platform/auth events) | |
| `actorUserId` | `ObjectId` (`User`) | No | Ref `User` (`null` for system worker / webhook) | |
| `actorRole` | `String` Enum | Yes | `'PLATFORM_SUPER_ADMIN' \| 'TENANT_ADMIN' \| 'PROVIDER' \| 'CUSTOMER' \| 'USER' \| 'SYSTEM_WORKER' \| 'WEBHOOK'` | `'USER'` covers global account-level auth/session events outside a single tenant |
| `action` | `String` | Yes | Standardized uppercase event code (e.g. `BOOKING_HOLD_CREATED`, `BOOKING_CONFIRMED`, `BOOKING_EXPIRED`, `PAYMENT_CAPTURED`, `LATE_PAYMENT_RECONCILED`, `REFRESH_TOKEN_REUSE_DETECTED`, `MEMBER_ROLE_CHANGED`) | |
| `resourceType` | `String` Enum | Yes | `'Tenant' \| 'User' \| 'TenantMembership' \| 'Service' \| 'ProviderProfile' \| 'AvailabilityRule' \| 'AvailabilityException' \| 'SlotClaim' \| 'Booking' \| 'Payment' \| 'WebhookEvent' \| 'RefreshSession'` | |
| `resourceId` | `String` | Yes | Stringified ObjectId / entity key | |
| `correlationId` | `String` | No | Request / trace UUID | |
| `metadata` | `Object` | No | Strictly allowlisted/redacted diff summary (`<= 4 KB`) | NEVER stores secrets, tokens, or raw card details |
| `createdAt` | `Date` | Auto | UTC (`updatedAt` disabled — immutable append-only) | |

---

## 3. Concrete Query Patterns & Index Mapping

Every index below follows MongoDB's **ESR (Equality -> Sort -> Range)** rule and avoids redundant single-field indexes already covered by compound prefixes.

| Collection | Index Definition (Keys) | Options | Mapped Concrete Query Patterns |
| :--- | :--- | :--- | :--- |
| **Tenant** | `{ slug: 1 }` | `unique: true` | Public `/t/:slug` & `X-Tenant-Slug` tenant resolution |
| **Tenant** | `{ status: 1, createdAt: -1 }` | | Platform super-admin tenant listing & status filtering |
| **User** | `{ email: 1 }` | `unique: true` | Login, registration duplicate check, password reset lookup |
| **TenantMembership** | `{ tenantId: 1, userId: 1 }` | `unique: true` | Auth middleware membership & RBAC verification on every tenant-scoped request |
| **TenantMembership** | `{ userId: 1, status: 1 }` | | "My workspaces / tenants" lookup on user login |
| **TenantMembership** | `{ tenantId: 1, role: 1, status: 1 }` | | Admin listing of tenant staff/providers/customers |
| **Service** | `{ tenantId: 1, slug: 1 }` | `unique: true` | Service lookup by slug; duplicate slug prevention within tenant |
| **Service** | `{ tenantId: 1, isActive: 1, displayOrder: 1 }` | | Public & admin active service catalog listing |
| **ProviderProfile** | `{ tenantId: 1, userId: 1 }` | `unique: true` | Provider identity lookup (`userId` -> `providerId`) & one profile per user per tenant |
| **ProviderProfile** | `{ tenantId: 1, slug: 1 }` | `unique: true` | Public provider profile route lookup |
| **ProviderProfile** | `{ tenantId: 1, isActive: 1, serviceIds: 1 }` | | Finding active providers eligible for a chosen `serviceId` |
| **AvailabilityRule** | `{ tenantId: 1, providerId: 1, isActive: 1, dayOfWeek: 1, serviceId: 1 }` | | Availability engine & tx revalidation: load active rules for provider + day of week (+ service override) |
| **AvailabilityException** | `{ tenantId: 1, providerId: 1, dateLocal: 1 }` | | Range query `{ dateLocal: { $gte: startLocal, $lte: endLocal } }` during slot calculation & booking revalidation |
| **SlotClaim** | `{ tenantId: 1, providerId: 1, slotStartUtc: 1 }` | `unique: true`, `partialFilterExpression: { isActive: true }` | **Core concurrency lock** (`insertMany` collision detection) AND availability range scan (`{ tenantId, providerId, isActive: true, slotStartUtc: { $gte, $lt } }`) |
| **SlotClaim** | `{ bookingId: 1, isActive: 1 }` | | Bulk claim confirmation (`HELD` -> `CONFIRMED`) and release (`isActive: true` -> `RELEASED`) |
| **SlotClaim** | `{ status: 1, expiresAt: 1 }` | `partialFilterExpression: { status: 'HELD' }` | Diagnostic/reclamation inspection of expired `HELD` claims |
| **SlotClaim** | `{ releasedAt: 1 }` | `expireAfterSeconds: 7776000` (90d), `partialFilterExpression: { isActive: false }` | Archival storage cap protection on already-released claims (NEVER touches `HELD` or `CONFIRMED` claims) |
| **Booking** | `{ tenantId: 1, createdByUserId: 1, idempotencyKey: 1 }` | `unique: true` | Client retry idempotency check & `idempotencyRequestHash` conflict check (supports both customer self-bookings and admin walk-ins) |
| **Booking** | `{ tenantId: 1, bookingCode: 1 }` | `unique: true` | Support search by `bookingCode` within tenant |
| **Booking** | `{ tenantId: 1, createdAt: -1, status: 1 }` | | Conversion-rate & booking-volume analytics over `[from, to]` date range across all statuses |
| **Booking** | `{ tenantId: 1, status: 1, createdAt: -1 }` | | Tenant admin booking list pagination filtered by `status` |
| **Booking** | `{ tenantId: 1, providerId: 1, serviceStartUtc: 1, status: 1 }` | | Provider calendar schedule view & provider-level analytics |
| **Booking** | `{ tenantId: 1, customerId: 1, createdAt: -1 }` | | Customer "My Bookings" paginated history (IDOR-scoped to `customerId`) |
| **Booking** | `{ status: 1, 'hold.expiresAt': 1 }` | `partialFilterExpression: { status: 'PENDING_PAYMENT' }` | **Hold expiration sweep** (tiny partial index containing only active unpaid holds!) |
| **Booking** | `{ status: 1, reminderSentAt: 1, serviceStartUtc: 1 }` | `partialFilterExpression: { status: 'CONFIRMED' }` | **Upcoming appointment reminder sweep** (ESR: equality `status` & `reminderSentAt: null`, range `serviceStartUtc`) |
| **Booking** | `{ 'reconciliation.status': 1, updatedAt: 1 }` | `partialFilterExpression: { 'reconciliation.status': { $in: ['LATE_PAYMENT_DETECTED', 'AUTO_REFUND_INITIATED', 'MANUAL_ACTION_REQUIRED'] } }` | Late-payment reconciliation worker sweep & admin alert dashboard |
| **Payment** | `{ bookingId: 1, attemptNumber: 1 }` | `unique: true` | Lookup payment for a booking & prevent duplicate attempt numbers |
| **Payment** | `{ idempotencyKey: 1 }` | `unique: true` | Prevent duplicate gateway order creation |
| **Payment** | `{ gateway: 1, gatewayOrderId: 1 }` | `unique: true`, `partialFilterExpression: { gatewayOrderId: { $type: 'string' } }` | Razorpay webhook & status sync lookup (`order_xxx`) |
| **Payment** | `{ gateway: 1, gatewayPaymentIntentId: 1 }` | `unique: true`, `partialFilterExpression: { gatewayPaymentIntentId: { $type: 'string' } }` | Stripe webhook & status sync lookup (`pi_xxx`) |
| **Payment** | `{ tenantId: 1, status: 1, createdAt: -1 }` | | **Failed-payment & status-filtered payment ledger queries** (ESR: equality `tenantId`, `status`, range `createdAt`) |
| **Payment** | `{ tenantId: 1, status: 1, capturedAt: -1 }` | | **Tenant-wide captured revenue analytics aggregations** by capture date range |
| **Payment** | `{ tenantId: 1, providerId: 1, status: 1, capturedAt: -1 }` | | **Provider-scoped & per-provider captured revenue analytics** without `$lookup` |
| **Payment** | `{ tenantId: 1, refundedAt: -1 }` | `partialFilterExpression: { status: 'REFUNDED' }` | **Tenant-wide refund analytics aggregations** by refund date range |
| **Payment** | `{ tenantId: 1, providerId: 1, refundedAt: -1 }` | `partialFilterExpression: { status: 'REFUNDED' }` | **Provider-scoped refund analytics aggregations** without `$lookup` |
| **Payment** | `{ status: 1, refundInitiatedAt: 1 }` | `partialFilterExpression: { status: 'REFUND_PENDING' }` | **Sweep #5 stuck cancellation-refund recovery** (`gatewayRefundId: null, refundInitiatedAt <= now - 15s`) |
| **Payment** | `{ reconciliationStatus: 1, updatedAt: 1 }` | `partialFilterExpression: { reconciliationStatus: 'LATE_CAPTURE_REFUND_PENDING' }` | **Sweep #5 late-capture automated refund retry** |
| **WebhookEvent** | `{ gateway: 1, eventId: 1 }` | `unique: true` | **Webhook idempotency lock** (rejects duplicate Stripe/Razorpay deliveries) |
| **WebhookEvent** | `{ processingStatus: 1, receivedAt: 1 }` | | Dead-letter / failed webhook monitoring |
| **WebhookEvent** | `{ receivedAt: 1 }` | `expireAfterSeconds: 7776000` (90d), `partialFilterExpression: { processingStatus: { $in: ['PROCESSED', 'IGNORED_DUPLICATE_OR_STALE'] } }` | Keeps Atlas M0 below 512 MB by pruning verified processed event logs after 90 days |
| **RefreshSession** | `{ tokenHash: 1 }` | `unique: true` | Refresh token lookup & reuse-attack detection |
| **RefreshSession** | `{ familyId: 1, revokedAt: 1 }` | | Bulk revocation of entire compromised token family |
| **RefreshSession** | `{ userId: 1, revokedAt: 1 }` | | "Logout all devices" & password-change revocation |
| **RefreshSession** | `{ ttlCleanupAt: 1 }` | `expireAfterSeconds: 0` | Removes expired session families only after `familyExpiresAt + 7d` |
| **EmailOutbox** | `{ idempotencyKey: 1 }` | `unique: true` | Guarantees at-most-once enqueue per booking event |
| **EmailOutbox** | `{ status: 1, nextAttemptAt: 1 }` | `partialFilterExpression: { status: { $in: ['PENDING', 'PROCESSING'] } }` | **Outbox worker due-job polling** |
| **EmailOutbox** | `{ status: 1, lockedUntil: 1 }` | `partialFilterExpression: { status: 'PROCESSING' }` | **Stale worker crash-lock recovery** |
| **EmailOutbox** | `{ tenantId: 1, createdAt: -1 }` | | Tenant notification audit/troubleshooting |
| **EmailOutbox** | `{ sentAt: 1 }` | `expireAfterSeconds: 7776000` (90d), `partialFilterExpression: { status: 'SENT' }` | Bounds Atlas M0 storage by pruning sent emails after 90 days (retaining `FAILED_DEAD_LETTER`) |
| **AuditLog** | `{ tenantId: 1, createdAt: -1 }` | | Tenant admin audit feed pagination |
| **AuditLog** | `{ tenantId: 1, resourceType: 1, resourceId: 1, createdAt: -1 }` | | Entity timeline inspection (e.g., all state changes for a Booking) |
| **AuditLog** | `{ actorUserId: 1, createdAt: -1 }` | | Security investigation by actor |
| **AuditLog** | `{ createdAt: 1 }` | `expireAfterSeconds: 15552000` (180d) | Prevents unbounded Atlas M0 growth past 512 MB (configurable/removable on dedicated M10+ tiers with archival export) |

---

## 4. Material Schema Decisions & Trade-Offs

### 4.1 Partial Unique Index on `SlotClaim` (`isActive: true`) vs Deleting Claims or Plain Unique Index
- **Decision**: Retain released `SlotClaim` rows (`status: 'RELEASED', isActive: false, releasedAt, releaseReason`) and enforce uniqueness via `partialFilterExpression: { isActive: true }` on `{ tenantId: 1, providerId: 1, slotStartUtc: 1 }`.
- **Rationale**:
  - A plain unique index across all documents would permanently brick re-booking after an expiration or cancellation.
  - Hard-deleting claims on release destroys forensic proof of which overlapping hold blocked another request or when a slot was released.
  - Using `isActive: true` (a boolean equality predicate supported uniformly across all MongoDB 5+/8+ engines and `mongodb-memory-server`) cleanly drops released rows from the unique B-tree while retaining the full lineage. Only already-released claims (`isActive: false`) age out via a 90-day archival TTL to respect Atlas M0's 512 MB limit.

### 4.2 Embedding Snapshots & Lifecycle Subdocuments in `Booking` vs Separate Collections
- **Decision**: Embed `serviceSnapshot`, `providerSnapshot`, `customerSnapshot`, `pricing`, `hold`, `cancellation`, and `reconciliation` inside `Booking`.
- **Rationale**:
  - **Historical Accuracy**: If a tenant admin edits `Service.priceMinor` or `Service.durationMinutes` next month, historical bookings and analytics MUST still reflect the exact price, duration, buffers, and provider name at booking time.
  - **Single-Read Performance**: Booking confirmation emails, invoices, customer dashboards, and cancellation rules read `Booking` in a single point lookup without `$lookup` joins across `Service`, `ProviderProfile`, and `Hold` collections.
  - **Bounded Size**: None of these embedded fields are unbounded arrays (`occupiedSlotsUtc` has at most 32–40 `Date` elements for an 8-hour service), avoiding MongoDB's 16 MB document limit and minimizing working-set bloat.

### 4.3 Integer Minor Currency Units vs Floating-Point / `Decimal128`
- **Decision**: Store all amounts as safe integers (`priceMinor`, `amountMinor`, `refundedAmountMinor`) alongside an uppercase ISO 4217 `currency` code.
- **Rationale**:
  - Both **Stripe** (`amount: 5000` for $50.00) and **Razorpay** (`amount: 50000` for ₹500.00) natively operate in integer minor units.
  - Eliminates floating-point precision bugs (`19.99 * 100 === 1998.9999999999998`) and avoids Mongoose `Decimal128` serialization friction in JSON APIs and TypeScript arithmetic.

### 4.4 Global `User` + `TenantMembership` vs Per-Tenant User Collections/Rows
- **Decision**: Single `User` collection keyed by globally unique lowercase `email`, paired with `TenantMembership` `(tenantId, userId, role)`.
- **Rationale**:
  - A customer or freelance provider can book or work across multiple businesses on the SaaS platform using one login credential, while RBAC permissions remain strictly isolated per `tenantId`.
  - Refresh tokens (`RefreshSession`) belong cleanly to `userId` while recording `activeTenantId`, enabling seamless "logout all devices" across the entire account.

### 4.5 `RefreshSession.ttlCleanupAt` Aligned to Family Lifetime
- **Decision**: Index `ttlCleanupAt` (set to `familyCreatedAt + 30d + 7d`) for MongoDB TTL removal rather than setting TTL directly on individual rotated token `expiresAt`.
- **Rationale**:
  - If Token #1 (`expiresAt = day 7`) is rotated to Token #2 (valid until day 14) inside a 30-day session family, a TTL directly on `expiresAt` would delete Token #1 on day 7. If an attacker later replayed Token #1 on day 10, the DB wouldn't recognize it as a rotated token and wouldn't trigger family revocation! Keeping rotated records until `ttlCleanupAt` preserves full reuse-detection coverage while capping collection size.

### 4.6 Partial Indexes for Hot Sweeps on Atlas M0
- **Decision**: Apply `partialFilterExpression` on sweep indexes (`Booking` active `PENDING_PAYMENT` holds, `Booking` active `reconciliation.status`, `Payment` active `REFUND_PENDING` & `LATE_CAPTURE_REFUND_PENDING` rows, `EmailOutbox` active `PENDING`/`PROCESSING` rows).
- **Rationale**: Over months, 99% of `Booking`s are `CONFIRMED`/`EXPIRED`/`CANCELLED`, 99% of `Payment`s are `CAPTURED`/`FAILED`/`REFUNDED`, and 99% of `EmailOutbox` rows are `SENT`. Partial indexes keep the B-tree working set tiny (dozens of keys instead of hundreds of thousands), dramatically reducing Atlas M0 RAM pressure and disk footprint within the 512 MB ceiling.

### 4.7 Immutable `Payment.providerId` Denormalization & Full-Refund-Only v1 Scope
- **Decision**: Copy immutable `providerId` from `Booking` onto `Payment` at creation, and restrict v1 refunds to full refunds (`refundedAmountMinor === amountMinor`) alongside minimum service price `priceMinor >= 100` minor units.
- **Rationale**: Storing `providerId` on `Payment` enables `PROVIDER`-scoped financial analytics and `/analytics/providers` pipelines to execute directly against `Payment` via ESR indexes without `$lookup` memory overhead (`allowDiskUse: false` on Atlas M0). Restricting v1 to full refunds and `>= 100` minor unit services eliminates partial-refund state drift across `Booking`/`Payment`/`SlotClaim` and prevents Stripe/Razorpay `$0`/sub-minimum order rejections.
