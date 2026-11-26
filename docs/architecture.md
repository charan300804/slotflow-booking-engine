# System Architecture — Multi-Tenant SaaS Booking & Payment Engine

## 1. System Context & Deployment Topology

This system is a **multi-tenant SaaS appointment booking and payment platform** (B2B2C) enabling businesses (`Tenants`) to configure services, providers, timezone-aware schedules, and collect online payments (`Stripe` and `Razorpay`) with real-time slot synchronization across concurrent customers.

### 1.1 Runtime Components & Free-Tier Infrastructure Mapping

- **Client SPA (Vercel Hobby)**: Vite + React 19 + TypeScript static build served over Vercel CDN (100 GB Fast Data Transfer, 100 deploys/day).
  - *Cross-Origin Cookie Note*: Because `*.vercel.app` and `*.onrender.com` are both on the Public Suffix List (separate eTLD+1 sites), cross-site `SameSite=None` cookies are blocked by Safari ITP and Chrome third-party cookie restrictions. Production deployments should map custom same-site subdomains (`app.<domain>` + `api.<domain>`) or Vercel `/api/*` rewrites for REST cookies, while Socket.IO authenticates via JWT in the handshake `auth` payload (detailed in `docs/security-and-payments.md`).
- **API & Real-Time Server (Render Free Web Service)**: Node.js (`v22.x`) + Express + TypeScript Modular Monolith + Socket.IO server (`750` free workspace hours/month, `15`-min idle spin-down, `~50-60s` cold start, ephemeral disk, `30s` `SIGTERM` graceful shutdown window).
- **Primary Datastore (MongoDB Atlas M0 Free Cluster)**: 3-node MongoDB `8.0+` replica set supporting multi-document ACID transactions (`512 MB` storage hard cap, `500` concurrent connections max, `~100 CRUD ops/s`, `10 GB in/out` per rolling 7 days, auto-pauses after 30d inactivity). Because M0 lacks VPC peering/PrivateLink and Render Free uses dynamic outbound IPs, Atlas requires `0.0.0.0/0` network allowlist paired with TLS (`mongodb+srv://`) and high-entropy SCRAM credentials.
  - *Local Development & CI*: Local Windows environment runs MongoDB `v8.2.1` as single-node replica set `rs0` (`127.0.0.1:27017/?replicaSet=rs0`); Jest integration and concurrency tests use `mongodb-memory-server` (`MongoMemoryReplSet`, `count: 1`, `--runInBand`) or local `rs0` for isolated transactional verification.
- **Rate Limiting & Ephemeral Cache (Upstash Redis Free Tier)**: `500,000` commands/month, `250 MB` storage, `10 GB/mo` bandwidth. Production uses `@upstash/redis` over HTTPS REST (avoiding idle TCP connection evictions), while local development connects to local Redis (`127.0.0.1:6379`) behind a thin `RateLimitStore` interface with graceful in-memory fallback.
- **Email & Payment Gateways**: Stripe Test Mode & Razorpay Test Mode (raw-body HMAC verification, `ngrok` tunnel for local Razorpay webhooks, `stripe listen` for Stripe); Resend (`3,000/mo`, strict `100/day` midnight UTC cap with `429` error, domain verification required beyond account owner email) or Brevo (`300/day`, queues up to 1,000 overflow, free-tier branding) via pluggable `EmailOutbox` adapter.

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    Client Browser (React 19 + Vite SPA)                 │
│                 Hosted on Vercel Hobby (Static CDN Assets)              │
└───────────────────┬─────────────────────────────────┬───────────────────┘
                    │ HTTPS (REST /api/v1)            │ WSS (Socket.IO)
                    ▼                                 ▼
┌─────────────────────────────────────────────────────────────────────────┐
│            Render Free Web Service (Node.js + Express + TS)             │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │                    Modular Monolith API Server                    │  │
│  │  identity | tenants | catalog | availability | booking | payments │  │
│  │  analytics | audit | notifications | realtime (Socket.IO server)  │  │
│  └────────────────────────────┬───────────────────────────┬──────────┘  │
│                               │                           │             │
│  ┌────────────────────────────▼───────────────────────────▼──────────┐  │
│  │          Embedded Recoverable Worker (In-Process Runner)          │  │
│  │   - Hold Expiration Sweep (15s)    - EmailOutbox Dispatch (15s)   │  │
│  │   - Stale Lock Recovery (30s)      - Late Payment Recon (30s)     │  │
│  │   * Optional standalone entrypoint: src/worker.ts (paid tier)     │  │
│  └──────┬─────────────────────┬──────────────────────────┬───────────┘  │
└─────────┼─────────────────────┼──────────────────────────┼──────────────┘
          │                     │                          │
          ▼                     ▼                          ▼
┌───────────────────┐ ┌────────────────────┐ ┌────────────────────────────┐
│ MongoDB Atlas M0  │ │   Upstash Redis    │ │  External SaaS Providers   │
│ 3-node ReplicaSet │ │   Free Tier        │ │  - Stripe Test Mode        │
│ ACID Transactions │ │   500k cmds/month  │ │  - Razorpay Test Mode      │
│ 512 MB / 500 conn │ │   Rate Limiting &  │ │  - Resend / Brevo Email    │
│ Primary Datastore │ │   Short TTL Cache  │ │    (via EmailOutbox only)  │
└───────────────────┘ └────────────────────┘ └────────────────────────────┘
```

### 1.2 Architectural Choice: Modular Monolith + Embedded Recoverable Worker

We implement a **strictly layered Modular Monolith** (`Express + TypeScript` backend, `Vite + React 19 + TypeScript` frontend) with an **embedded recoverable worker** inside the API process and an **optional standalone worker entrypoint (`src/worker.ts`)** sharing the exact same domain services.

#### Why Modular Monolith Over Microservices
1. **ACID Transaction Integrity**: Creating a booking hold requires atomic multi-document writes across `SlotClaim`, `Booking`, `Payment`, and `AuditLog`. A modular monolith executes this in a single MongoDB replica-set transaction instead of distributed Sagas/2PC across network boundaries.
2. **Render Free-Tier Compute & Cold-Start Economics**: Render's free tier provides **750 instance hours/month** across a workspace and spins down web services after **15 minutes of inactivity** (~50–60s cold start). Splitting into microservices creates cascading 50s cold starts, consumes the 750-hour pool across multiple services, and introduces unnecessary inter-service HTTP overhead.
3. **MongoDB Atlas M0 Budget**: Atlas M0 caps clusters at **500 concurrent connections**, **512 MB storage**, and **~100 CRUD ops/s**. Consolidating into one backend process with a bounded Mongoose connection pool (`maxPoolSize: 10`, `minPoolSize: 1`) preserves connection headroom and keeps latency predictable.
4. **Zero-Cost Worker Availability**: Render Free Tier does **not** include free Background Worker services (paid tier only). Running an in-process worker inside the Express process gives immediate background sweeps when active, while a feature flag (`RUN_EMBEDDED_WORKER=true|false`) lets production scale out to `node dist/worker.js` with zero domain code changes.

#### Why No BullMQ & No Socket.IO Redis Adapter on Free Tier
- **Upstash Redis Free Tier** enforces a hard cap of **500,000 commands/month** (and rejects commands once exceeded).
- **BullMQ** runs continuous Lua polling scripts (`BZPOPMIN`, stall checks, worker heartbeats) that consume hundreds of thousands of Redis commands per month even at low traffic. Instead, `EmailOutbox` and hold-expiration sweeps live in **MongoDB** using indexed atomic `findOneAndUpdate` claiming and run only while the Render instance is awake.
- **Socket.IO Redis Adapter** maintains continuous Pub/Sub traffic across nodes, which is redundant on a **single Render free instance**. Using Socket.IO's built-in in-memory adapter consumes **0 Redis commands** while preserving room semantics (`tenant:{tenantId}:...`). If horizontally scaled later, plugging in `@socket.io/redis-adapter` is a 10-line bootstrap change.
- **Upstash Redis** is reserved strictly for **distributed HTTP rate limiting** (plus optional short-TTL tenant slug caching), falling back gracefully to an in-memory sliding-window limiter if Upstash is unreachable or approaches quota.

### 1.3 Handling Render Free-Tier Spin-Down, Restarts & Zero-Downtime Overlap

Render free web services experience 15-minute idle spin-downs, ephemeral filesystem wipes on restart, and ~30–60s overlapping containers during zero-downtime rolling deploys. The system stays deterministic and race-free via four guarantees:

1. **Startup Catch-Up Sweep**: Immediately after MongoDB connects during server boot (before or concurrently with traffic readiness), the embedded worker executes an immediate catch-up pass for:
   - Expired holds (`Booking` where `status = 'PENDING_PAYMENT'` and `hold.expiresAt <= now`)
   - Stale `PROCESSING` locks on `EmailOutbox` (`lockedUntil <= now`)
   - Pending `EmailOutbox` items (`nextAttemptAt <= now`)
   - Unresolved late-payment reconciliations
2. **Read-Time Hold Validity Guard**: `AvailabilityEngine` NEVER treats an expired `HELD` `SlotClaim` as unavailable. A `SlotClaim` blocks a slot during availability calculation only if `status === 'CONFIRMED'` OR (`status === 'HELD'` AND `expiresAt > now`). Even if the dyno slept past a hold's 10-minute expiration, woken availability queries immediately display the slot as open.
3. **Write-Time Inline Stale-Hold Reclamation**: If a customer submits `POST /api/v1/bookings` immediately after a Render cold start before the boot sweep finishes, and `SlotClaim` insert hits `E11000` against an expired `HELD` claim (`expiresAt <= now`), the booking engine identifies the expired hold's `bookingId`, runs the idempotent `expireSingleHold(staleBookingId)` transaction, and retries booking creation **once**. Active (`expiresAt > now`) or `CONFIRMED` claims fail immediately with `409 Conflict`.
4. **Atomic Multi-Instance Claiming & Graceful Shutdown**:
   - Every worker job uses atomic MongoDB conditional updates (`status: 'PENDING_PAYMENT', 'hold.expiresAt': { $lte: now }` for holds; `findOneAndUpdate` with `lockOwner` + `lockedUntil` for `EmailOutbox`). Overlapping containers during a Render rolling deploy or dual embedded/standalone runners never double-expire a booking or double-send an email.
   - Render sends `SIGTERM` with a **30-second default timeout** before `SIGKILL`. Our shutdown handler traps `SIGTERM` / `SIGINT`, stops new HTTP/WS accepts (`server.close()`), aborts worker loops (`AbortController`), waits up to **22 seconds** for in-flight DB transactions and email API requests to drain cleanly, and closes Socket.IO, Mongoose, and Redis clients before exiting. Any job interrupted by an unexpected kill self-recovers via DB `lockedUntil` lease expiry.
   - Ephemeral disk is never used for state, uploads, or logs (all logs go to `stdout` structured JSON; all state lives in MongoDB/Redis).

### 1.4 Engineering Discipline (Anti-AI-Slop Invariant)

This codebase follows conventional SaaS architecture:
- Clean `routes -> controllers (Zod validation) -> domain services -> Mongoose models` layering.
- Zero LLM APIs, AI agents, RAG pipelines, vector databases, or MCP harnesses.
- No speculative generic repository abstractions wrapping Mongoose `Model`s 1-to-1; domain services interact directly with typed Mongoose models and focused query helpers.

---

## 2. Domain Boundaries & Dependency Rules

### 2.1 Domain Modules

| Module | Directory | Responsibility | Owned Entities |
| :--- | :--- | :--- | :--- |
| **core** | `src/core/` | Env config (Zod), Mongoose connection & `runInTransaction` helper, Upstash Redis client, structured Pino logger + redaction, typed `AppError` hierarchy, UTC/15-min grid time utils, post-commit typed `EventBus` | None |
| **audit** | `src/modules/audit/` | Append-only audit writer (`recordAudit` accepting optional `ClientSession`) & admin audit query endpoints | `AuditLog` |
| **notifications** | `src/modules/notifications/` | Transactional `EmailOutbox` enqueue helper (accepting `ClientSession`), Resend/Brevo gateway adapter, exponential backoff outbox worker | `EmailOutbox` |
| **identity** | `src/modules/identity/` | User registration/login, Argon2id hashing, access JWT issuance/verification, `RefreshSession` rotation & family reuse revocation | `User`, `RefreshSession` |
| **tenants** | `src/modules/tenants/` | Tenant creation/onboarding, slug resolution, `TenantMembership` CRUD, 4-role RBAC guards & tenant context middleware | `Tenant`, `TenantMembership` |
| **catalog** | `src/modules/catalog/` | Services (duration, buffers, minor currency pricing) & ProviderProfiles (eligible services, provider IANA timezone) | `Service`, `ProviderProfile` |
| **availability** | `src/modules/availability/` | Weekly `AvailabilityRule`s, `AvailabilityException`s, DST/IANA window resolution, 15-min UTC slot generation, inside-tx availability revalidation | `AvailabilityRule`, `AvailabilityException` |
| **booking** | `src/modules/booking/` | Concurrency-safe booking engine, `SlotClaim` management, 10-min hold lifecycle, cancellation rules, hold expiration sweep | `Booking`, `SlotClaim` |
| **payments** | `src/modules/payments/` | `PaymentGateway` interface (Stripe + Razorpay), order/intent creation, raw-body HMAC webhook verification, `WebhookEvent` idempotency, refunds, late-payment reconciliation | `Payment`, `WebhookEvent` |
| **realtime** | `src/modules/realtime/` | Socket.IO server setup, handshake JWT + room authorization, listener subscribing to post-commit `core/EventBus` domain events | None (reads `TenantMembership`, `ProviderProfile`, `Booking` for room auth) |
| **analytics** | `src/modules/analytics/` | Tenant & platform-level MongoDB aggregation pipelines (booking conversion, gross captured, refunds, net collected revenue, provider utilization) | None (read-only aggregations over `Booking`, `Payment`, `SlotClaim`) |

### 2.2 Acyclic Dependency Graph (Strict Import Rules)

To prevent circular dependencies (`import` cycles), modules follow a strict **Directed Acyclic Graph (DAG)**:

```
Layer 0: core (config, db, redis, logger, errors, time, postCommitBus)
           ▲
Layer 1: audit ◄───────────────────────────────────────────┐
           ▲                                               │
         notifications (EmailOutbox)                       │
           ▲                                               │
Layer 2: identity ──► (AuditLog, EmailOutbox)              │
           ▲                                               │
Layer 3: tenants ──► identity                              │
           ▲                                               │
Layer 4: catalog ──► tenants                               │
           ▲                                               │
Layer 5: availability ──► catalog, tenants                 │
           ▲                                               │
Layer 6: booking ──► availability, catalog, tenants,       │
           ▲         audit, notifications, core.postCommitBus
           │                                               │
Layer 7: payments ──► booking (BookingLifecycleService),   │
           │          tenants, audit, notifications,       │
           │          core.postCommitBus                   │
           │                                               │
Layer 8: realtime ──► identity, tenants, catalog (read),   │
                      booking (read), core.postCommitBus   │
         analytics ─► tenants, booking (models),           │
                      payments (models)                    │
```

#### Explicit Forbidden Dependency Rules
1. **No cycle between `booking` and `payments`**: `booking` MUST NOT import `payments` services or models directly.
   - Instead, `booking` creates the `Booking` + `SlotClaim`s + `AuditLog` inside Transaction #1 and returns the committed `Booking` snapshot (or an injected `PaymentInitializer` interface is invoked by the orchestration handler `BookingCheckoutFacade` in `booking/checkout.facade.ts`? Wait: even cleaner — `payments` exposes `PaymentCheckoutService` and **owns** `POST /bookings` checkout orchestration OR `booking` defines a tiny `PaymentRecordFactory` / `BookingCheckoutCoordinator` in Layer 7!).
   - Specifically: `BookingService` (Layer 6) handles atomic hold creation (`createHoldTransaction`), hold confirmation (`confirmBookingInTx`), hold expiration (`expireHoldTransaction`), cancellation (`cancelBookingInTx`), and stale-hold cleanup. `PaymentService` (Layer 7) imports `BookingService` to create/confirm/fail/refund bookings and coordinates `POST /api/v1/bookings` (calling `BookingService.createHoldWithInitialPayment` or creating `Booking` + `Payment` cleanly — let's ensure `Payment` record `CREATED` is inserted inside Transaction #1! How? Either `BookingService.createHoldWithPendingPayment` accepts a callback/payment-draft input `{ gateway, idempotencyKey }` and inserts the `Payment` document via a `PaymentPersistence` port passed in, OR `booking` owns creating `Booking` + `SlotClaim` + `AuditLog` and `payments` sits at Layer 7 passing a `txHook(session, booking)` callback into `booking.runBookingHoldTx`!).
   - **Adopted Pattern (Zero Cycle & Single Atomic Tx)**: `BookingHoldEngine.executeHoldTransaction(params, beforeCommitHook?)` executes Transaction #1 (`SlotClaim` + `Booking` + `AuditLog`) and invokes an optional `beforeCommitHook(session, booking)` inside the SAME `ClientSession` before commit. `BookingCheckoutCoordinator` (in Layer 7 `payments` / composition layer) passes `beforeCommitHook` to insert `Payment { status: 'CREATED' }` in the **exact same MongoDB transaction**, commits, emits post-commit Socket.IO events, and THEN calls `PaymentGateway.createOrderOrIntent()` outside the transaction! Zero circular imports, and 100% atomic `Booking` + `SlotClaim` + `Payment` + `AuditLog` creation!
2. **No cycle between `realtime` and `booking`/`payments`**: `booking` and `payments` NEVER import `realtime`. After a transaction commits, they call `postCommitBus.publish(event, payload)` (in `core`). `realtime` subscribes to `postCommitBus` at startup and broadcasts to the authorized Socket.IO rooms:
   - **Room Conventions** *(authenticated JWT handshake required on all Socket.IO connections; unauthenticated guests query `GET /api/v1/t/:tenantSlug/availability` via REST)*:
     - `tenant:{tenantId}:provider:{providerId}:slots` — authenticated live availability viewers for an active provider in an active tenant (receives `slot:held` and `slot:released` only; contains NO customer PII and NO `bookingId`).
     - `tenant:{tenantId}:customer:{customerId}` — authenticated customer's own booking updates (`booking:created`, `booking:confirmed`, `booking:expired`, `booking:cancelled`, `booking:refunded`, `payment:failed`).
     - `tenant:{tenantId}:provider:{providerId}` — authenticated provider's schedule updates.
     - `tenant:{tenantId}:admin` — `TENANT_ADMIN` operational feed (including `reconciliation:alert` for late-payment captures).
   - **Strict Post-Commit Guarantee**: No `slot:*`, `booking:*`, `payment:*`, or `reconciliation:*` socket event may ever be emitted prior to `session.commitTransaction()` resolving.
3. **Strict Tenant Scoping**: Every query helper outside `identity` and `PLATFORM_SUPER_ADMIN` paths MUST require `tenantId: Types.ObjectId` as a mandatory first argument (enforced by TypeScript function signatures).

---

## 3. Concurrency-Safe Booking Engine Specification

### 3.1 Fixed 15-Minute UTC Slot Grid

All booking times and availability intervals resolve onto a **fixed 15-minute UTC grid**:
- Constant: `SLOT_GRID_MS = 15 * 60 * 1000` (`900_000` ms).
- Grid alignment invariant: For every `SlotClaim`, `slotStartUtc.getTime() % 900_000 === 0` (i.e., seconds = `00`, milliseconds = `000`, minutes $\in \{00, 15, 30, 45\}$ in UTC).
- Customer booking requests supply `serviceStartUtc` (ISO-8601 UTC timestamp) which MUST also satisfy `serviceStartUtc.getTime() % 900_000 === 0`.
- Note on half-hour / 45-minute IANA timezones: Offsets such as `Asia/Kolkata` (`UTC+05:30`), `Asia/Kathmandu` (`UTC+05:45`), and `America/St_Johns` (`UTC-03:30`) are exact integer multiples of 15 minutes from UTC, so local `:00/:15/:30/:45` wall times map 1-to-1 onto the 15-minute UTC grid without phase drift.

### 3.2 Duration + BeforeBuffer + AfterBuffer Discretization

Every `Service` specifies:
- `durationMinutes`: positive integer multiple of 15 (`15..480`)
- `beforeBufferMinutes`: non-negative integer multiple of 15 (`0..120`)
- `afterBufferMinutes`: non-negative integer multiple of 15 (`0..120`)

For a requested `serviceStartUtc`:
$$\text{effectiveStartUtc} = \text{serviceStartUtc} - \text{beforeBufferMinutes} \times 60{,}000$$
$$\text{serviceEndUtc} = \text{serviceStartUtc} + \text{durationMinutes} \times 60{,}000$$
$$\text{effectiveEndUtc} = \text{serviceEndUtc} + \text{afterBufferMinutes} \times 60{,}000$$

The half-open occupied interval $[\text{effectiveStartUtc}, \text{effectiveEndUtc})$ is discretized into contiguous 15-minute UTC grid segments $[g, g + 15\text{m})$ where $g < \text{effectiveEndUtc}$ and $g + 15\text{m} > \text{effectiveStartUtc}$:

```typescript
const firstSlotMs = Math.floor(effectiveStartUtc.getTime() / SLOT_GRID_MS) * SLOT_GRID_MS;
const endBoundaryMs = Math.ceil(effectiveEndUtc.getTime() / SLOT_GRID_MS) * SLOT_GRID_MS;
const segments: Array<{ slotStartUtc: Date; segmentType: 'BEFORE_BUFFER' | 'SERVICE' | 'AFTER_BUFFER' }> = [];

for (let t = firstSlotMs; t < endBoundaryMs; t += SLOT_GRID_MS) {
  let segmentType: 'BEFORE_BUFFER' | 'SERVICE' | 'AFTER_BUFFER' = 'SERVICE';
  if (t + SLOT_GRID_MS <= serviceStartUtc.getTime()) segmentType = 'BEFORE_BUFFER';
  else if (t >= serviceEndUtc.getTime()) segmentType = 'AFTER_BUFFER';
  segments.push({ slotStartUtc: new Date(t), segmentType });
}
```

#### Worked Overlap & Buffer Examples
Assume **Booking A**: `serviceStartUtc = 10:00Z`, `duration = 30m`, `beforeBuffer = 15m`, `afterBuffer = 15m`.
- `effectiveStartUtc = 09:45Z`, `effectiveEndUtc = 10:45Z`.
- Occupied `SlotClaim`s: `09:45Z (BEFORE_BUFFER)`, `10:00Z (SERVICE)`, `10:15Z (SERVICE)`, `10:30Z (AFTER_BUFFER)`.

| Competing Request | `effective` Interval | Candidate `SlotClaim`s | Outcome | Reason |
| :--- | :--- | :--- | :--- | :--- |
| **B1**: `09:30Z`, `dur=30m`, `buf=(0,0)` | `[09:30Z, 10:00Z)` | `09:30Z`, `09:45Z` | **409 Conflict** | Collides on `09:45Z` (A's `BEFORE_BUFFER`) |
| **B2**: `10:30Z`, `dur=30m`, `buf=(0,0)` | `[10:30Z, 11:00Z)` | `10:30Z`, `10:45Z` | **409 Conflict** | Collides on `10:30Z` (A's `AFTER_BUFFER`) |
| **B3**: `09:15Z`, `dur=60m`, `buf=(0,0)` | `[09:15Z, 10:15Z)` | `09:15Z`, `09:30Z`, `09:45Z`, `10:00Z` | **409 Conflict** | Partial overlap on `09:45Z`, `10:00Z` |
| **B4**: `10:45Z`, `dur=30m`, `buf=(15m,0)` | `[10:30Z, 11:15Z)` | `10:30Z`, `10:45Z`, `11:00Z` | **409 Conflict** | Buffer-vs-buffer collision on `10:30Z` |
| **B5**: `10:45Z`, `dur=30m`, `buf=(0,0)` | `[10:45Z, 11:15Z)` | `10:45Z`, `11:00Z` | **201 Held** | Disjoint from `{09:45Z..10:30Z}` |

**Policy Invariant**: Buffers represent active provider prep/cleanup time and MUST fit within the provider's available working schedule (i.e., the full `[effectiveStartUtc, effectiveEndUtc)` span must be covered by open working intervals without crossing breaks or `BLOCKED_WINDOW` exceptions). Buffer-to-service and buffer-to-buffer overlaps are strictly forbidden.

### 3.3 `SlotClaim` Partial Unique Index & Re-Booking Lifecycle

A `SlotClaim` has `status` $\in \{\text{'HELD'}, \text{'CONFIRMED'}, \text{'RELEASED'}\}$ and a boolean `isActive` invariant:
- `isActive: true` $\iff$ `status` $\in \{\text{'HELD'}, \text{'CONFIRMED'}\}$
- `isActive: false` $\iff$ `status === 'RELEASED'`

We enforce uniqueness via a **partial unique compound index** (NOT a plain unique index and NOT deleting released rows on release):
```javascript
{ tenantId: 1, providerId: 1, slotStartUtc: 1 }
// options: { unique: true, partialFilterExpression: { isActive: true } }
```

#### Why Partial Unique Index + Soft-Release (`status: 'RELEASED', isActive: false`) Over Deleting Claims
1. **Clean Re-Bookability**: When a booking hold expires, fails payment, or is cancelled/refunded, its `SlotClaim`s are atomically updated to `{ status: 'RELEASED', isActive: false, releasedAt: now, releaseReason }`. MongoDB immediately removes those documents from the partial unique index B-tree. A subsequent customer booking the same `(tenantId, providerId, slotStartUtc)` inserts a fresh `SlotClaim` (`isActive: true`) with zero `E11000` conflict.
2. **Intact Historical Audit Lineage**: Every past hold attempt retains its `SlotClaim` rows linked to `bookingId`, `segmentType`, `createdAt`, `releasedAt`, and `releaseReason`, rather than disappearing when deleted.
3. **Bounded Atlas M0 Storage**: To prevent unbounded growth toward Atlas M0's 512 MB cap, ONLY already-released claims (`isActive: false`) carry an archival TTL index on `releasedAt` (`expireAfterSeconds: 7776000` = 90 days, `partialFilterExpression: { isActive: false }`). This archival cleanup operates strictly on historical `RELEASED` records and is **completely unrelated** to active hold expiration.

### 3.4 Exact Multi-Document Booking & Payment Initiation Sequence

**Critical Invariant**: MongoDB transactions are **NEVER** held open during external HTTP calls (Stripe, Razorpay, Resend/Brevo). Booking + Hold creation (Transaction #1) commits before calling the payment gateway.

```
Customer POST /api/v1/bookings (Idempotency-Key header + body)
  │
  ├─► [Pre-Tx Validation]
  │     1. Zod validation; verify serviceStartUtc % 15m === 0
  │     2. Verify authenticated CUSTOMER / TENANT_ADMIN membership in resolved tenant
  │        (CUSTOMER uses req.auth.userId; only TENANT_ADMIN may supply optional walk-in customerId)
  │     3. Compute idempotencyRequestHash = sha256(providerId, serviceId, serviceStartUtc, targetCustomerId);
  │        Check existing Booking by (tenantId, createdByUserId, idempotencyKey):
  │        - Exists & hash matches -> return existing booking + payment status idempotently
  │        - Exists & hash differs -> return 409 IDEMPOTENCY_KEY_CONFLICT
  │
  ├─► [Transaction #1 — MongoDB Replica Set ACID Tx]
  │     (readConcern: 'snapshot', writeConcern: { w: 'majority' }, readPreference: 'primary')
  │     1. Fetch & validate Tenant (ACTIVE), ProviderProfile (ACTIVE, offers serviceId), Service (ACTIVE)
  │     2. Compute [effectiveStartUtc, effectiveEndUtc) and sorted occupiedSlotsUtc[]
  │     3. Revalidate AvailabilityEngine inside Tx:
  │        - Check minNoticeMinutes & maxAdvanceBookingDays against now
  │        - Load AvailabilityRule + AvailabilityException for local date(s) in provider timezone
  │        - Verify [effectiveStartUtc, effectiveEndUtc) falls entirely in open working windows
  │        - If unavailable -> abort Tx, return 409 SLOT_NOT_AVAILABLE
  │     4. SlotClaim.insertMany(sortedSegmentDocs, { session, ordered: true })
  │        - Ascending slotStartUtc order eliminates multi-doc lock-order deadlocks
  │        - If E11000: abort Tx -> query ALL active conflicting claims in occupiedSlotsUtc:
  │          * If ANY has status==='CONFIRMED' or (status==='HELD' && expiresAt > now) -> return 409 SLOT_ALREADY_CLAIMED immediately (no retry!)
  │          * Otherwise collect ALL distinct expired bookingIds (status==='HELD' && expiresAt <= now),
  │            run idempotent expireSingleHold(staleBookingId, now) for each, and retry Tx once
  │     5. Compute authoritative pricing from Service.priceMinor & Tenant/Service currency
  │     6. Create Booking { status: 'PENDING_PAYMENT', hold: { expiresAt: now + holdMin }, snapshots, occupiedSlotsUtc, idempotencyRequestHash }
  │     7. Create Payment { status: 'CREATED', providerId, gateway, amountMinor, currency, attemptNumber: 1, idempotencyKey }
  │     8. Create AuditLog { action: 'BOOKING_HOLD_CREATED', ... }
  │     9. Commit Transaction #1!
  │
  ├─► [Post-Commit Realtime Broadcast] (outside Tx)
  │     - Emit Socket.IO 'slot:held' -> room tenant:{tenantId}:provider:{providerId}:slots
  │     - Emit Socket.IO 'booking:created' -> customer/provider/admin rooms
  │
  └─► [External Payment Order/Intent Creation] (outside Tx, 8s timeout)
        1. Call PaymentGateway.createOrderOrIntent({ amountMinor, currency, bookingId, paymentId, tenantId, idempotencyKey })
           - Always embed { tenantId, bookingId, paymentId } in Stripe metadata / Razorpay notes so an instant webhook arriving before step 2 still resolves the Payment deterministically.
        2. On gateway success:
           - Persist gatewayOrderId / gatewayPaymentIntentId unconditionally on Payment { _id: paymentId } and conditionally transition status 'CREATED' -> 'PENDING' ONLY if status === 'CREATED' (so an ultra-fast webhook that already transitioned Payment to CAPTURED/AUTHORIZED is never overwritten backwards!).
           - Return HTTP 201 { booking, paymentSession }.
        3. On gateway failure/timeout:
           - Booking remains PENDING_PAYMENT up to hold.expiresAt (slots stay protected against double-book);
           - Return HTTP 502 { code: 'PAYMENT_GATEWAY_UNAVAILABLE', bookingId, holdExpiresAt, retryEndpoint: '/api/v1/bookings/:id/payment-session' }.
```

### 3.5 Bounded Retry Policy vs Immediate `409 Conflict`

| Error Condition | Detection | Action | Retry Limit | HTTP Response |
| :--- | :--- | :--- | :--- | :--- |
| **`WriteConflict` / `TransientTransactionError` / `UnknownTransactionCommitResult`** | `err.hasErrorLabel('TransientTransactionError')` or `err.code === 112` | Abort transaction, sleep jittered backoff (`25ms`, `75ms`, `150ms` + `0..25ms` jitter), re-run full Transaction #1 closure | Max **3** attempts | `503 Service Unavailable` if exhausted |
| **Duplicate `SlotClaim` (`E11000`) on active unexpired/confirmed claim** | `err.code === 11000` on `SlotClaim` & any conflicting claim in `occupiedSlotsUtc` is `CONFIRMED` or unexpired `HELD` (`expiresAt > now`) | Abort transaction immediately; **do NOT retry** | **0** retries | `409 Conflict` (`SLOT_ALREADY_CLAIMED`) |
| **Duplicate `SlotClaim` (`E11000`) solely on stale expired `HELD` claims (`expiresAt <= now`)** | `err.code === 11000` & all conflicting claims in `occupiedSlotsUtc` have `status === 'HELD' && expiresAt <= now` | Abort Tx #1, collect all distinct stale `bookingId`s, execute `expireSingleHold(staleId, now)` for each, retry booking Tx | Max **1** reclamation retry | `409 Conflict` if re-claimed by another racer |
| **Duplicate `Booking` idempotency key (`E11000`)** | `err.code === 11000` on `(tenantId, createdByUserId, idempotencyKey)` | Abort Tx #1, read existing `Booking` + `Payment`, compare `idempotencyRequestHash` | **0** retries | `200`/`201` if hash matches; `409 IDEMPOTENCY_KEY_CONFLICT` if mismatched |

### 3.6 Hold Expiration Engine (Default 10 Minutes)

#### Why MongoDB TTL Indexes CANNOT Be Relied Upon
1. **Unacceptable Timing Drift**: MongoDB's background TTL monitor executes roughly once every **60 seconds** (best-effort, deprioritized under load), meaning a 10-minute hold can remain locked for 11+ minutes.
2. **No Multi-Document Side Effects**: A TTL index only deletes a single document. It cannot atomically transition `Booking` (`PENDING_PAYMENT` -> `EXPIRED`), mark `Payment` (`CREATED`/`PENDING` -> `FAILED`), append an `AuditLog`, enqueue a `BOOKING_EXPIRED` notification in `EmailOutbox`, or trigger post-commit Socket.IO `slot:released` broadcasts.
3. **Data Integrity Corruption**: Deleting `SlotClaim` via TTL destroys claim audit history while leaving `Booking` stuck in `PENDING_PAYMENT`.

#### Active Sweep Query & Atomic Expiration Transaction
The embedded worker sweeps every **15 seconds** (and on process startup):
```javascript
const expiredBookings = await Booking.find({
  status: 'PENDING_PAYMENT',
  'hold.expiresAt': { $lte: now },
})
  .sort({ 'hold.expiresAt': 1 })
  .limit(50)
  .select('_id tenantId providerId customerId')
  .lean();
```
For each candidate `bookingId`, `expireSingleHold(bookingId, now)` runs inside a MongoDB transaction:
1. **Idempotent Guarded Transition**:
   - Inspect the latest `Payment` for `bookingId` (`sort: { attemptNumber: -1 }`, `{ session }`): if its `status === 'FAILED'` (e.g., card declined while hold was active and never retried/captured before `hold.expiresAt`), target booking terminal status is `'PAYMENT_FAILED'` and claim release reason is `'PAYMENT_FAILED'`; otherwise (abandoned `'CREATED'`/`'PENDING'` checkout), target booking status is `'EXPIRED'` and release reason is `'HOLD_EXPIRED'`.
   ```javascript
   const booking = await Booking.findOneAndUpdate(
     { _id: bookingId, status: 'PENDING_PAYMENT', 'hold.expiresAt': { $lte: now } },
     { $set: { status: targetStatus, 'hold.expiredAt': now, 'hold.releasedAt': now } },
     { session, new: true }
   );
   if (!booking) return null; // Already confirmed by concurrent webhook or expired by another worker
   ```
2. **Release Claims**:
   `SlotClaim.updateMany({ bookingId, isActive: true }, { $set: { status: 'RELEASED', isActive: false, releasedAt: now, releaseReason } }, { session })`
3. **Fail Any Remaining Unpaid Payments**:
   `Payment.updateMany({ bookingId, status: { $in: ['CREATED', 'PENDING'] } }, { $set: { status: 'FAILED', failureCode: 'HOLD_EXPIRED', failureReason: 'Hold expired before payment capture' } }, { session })`
4. **Transactional Outbox & Audit**:
   - Insert `EmailOutbox` (`templateKey: targetStatus === 'PAYMENT_FAILED' ? 'PAYMENT_FAILED' : 'BOOKING_EXPIRED'`, `idempotencyKey: 'booking:' + bookingId + ':' + targetStatus.toLowerCase()`).
   - Insert `AuditLog` (`action: targetStatus === 'PAYMENT_FAILED' ? 'BOOKING_PAYMENT_FAILED' : 'BOOKING_EXPIRED'`, `actorRole: 'SYSTEM_WORKER'`).
5. **Commit Transaction**, then publish post-commit Socket.IO events:
   - `slot:released` -> `tenant:{tenantId}:provider:{providerId}:slots`
   - `booking:expired` or `payment:failed` -> `tenant:{tenantId}:customer:{customerId}` & `tenant:{tenantId}:admin`

---

## 4. Availability Calculation Engine

### 4.1 Inputs, Precedence & Overrides

Provider availability for `(tenantId, providerId, serviceId, rangeStartUtc, rangeEndUtc)` combines:
1. **Tenant & Provider Policy**: `Tenant.status === 'ACTIVE'`, `ProviderProfile.isActive === true`, `serviceId` $\in$ `ProviderProfile.serviceIds`, `Service.isActive === true`.
2. **Notice & Horizon Bounds**:
   - Earliest bookable start: `now + effectiveMinNoticeMinutes` (service override or `Tenant.bookingSettings.minNoticeMinutes`).
   - Latest bookable start: `now + effectiveMaxAdvanceBookingDays` (service override or `Tenant.bookingSettings.maxAdvanceBookingDays`).
3. **Weekly `AvailabilityRule`s** (resolved in `ProviderProfile.timezone`):
   - `dayOfWeek` uses ISO weekday (`1 = Monday .. 7 = Sunday`, matching Luxon `DateTime.weekday`).
   - Time windows support `startTime` in `00:00..23:45` and `endTime` in `00:15..24:00` (`:00/:15/:30/:45` boundaries, `startTime < endTime`), where `24:00` maps in Luxon to `DateTime.fromISO(dateLocal + 'T00:00', { zone: providerTz }).plus({ days: 1 })` (midnight closing the local day, cleanly supporting late-night windows such as `18:00–24:00`).
   - **Seasonal & Service-Specific Precedence** for local date `D` (`(effectiveFrom == null || effectiveFrom <= D) && (effectiveTo == null || D <= effectiveTo)`):
     1. Bounded seasonal service-specific rules (`serviceId === requestedServiceId` AND (`effectiveFrom != null || effectiveTo != null`))
     2. Default service-specific rules (`serviceId === requestedServiceId` AND `effectiveFrom == null && effectiveTo == null`)
     3. Bounded seasonal generic rules (`serviceId == null` AND (`effectiveFrom != null || effectiveTo != null`))
     4. Default generic rules (`serviceId == null` AND `effectiveFrom == null && effectiveTo == null`)
     *(Admin/provider writes reject overlapping seasonal date ranges within the same `(providerId, serviceId, dayOfWeek)` scope. `PUT .../availability-rules` atomically replaces only the targeted `serviceId` scope—`null` for generic weekly rules or a specific `serviceId` for service overrides—without wiping other scopes.)*
   - Base intervals = `workingWindows` minus `breaks`.
4. **Date-Specific `AvailabilityException`s** (keyed by `dateLocal: 'YYYY-MM-DD'` in `ProviderProfile.timezone`):
   - Precedence per local date `D`:
     1. If any exception on `D` has `type === 'HOLIDAY_CLOSED'` -> Day working intervals = `[]` (closed all day).
     2. Else if an exception on `D` has `type === 'CUSTOM_HOURS'` -> Base working intervals for `D` become that exception's `windows` (replacing the weekly rule for `D`).
     3. Subtract all exceptions on `D` with `type === 'BLOCKED_WINDOW'` (leaves, partial-day blocks, meetings) from the day's working intervals.
5. **Active `SlotClaim` Subtraction**:
   - Query `SlotClaim` where `{ tenantId, providerId, isActive: true, slotStartUtc: { $gte: paddedRangeStart, $lt: paddedRangeEnd } }`.
   - Filter out expired holds in memory: keep claims where `status === 'CONFIRMED'` OR (`status === 'HELD'` AND `expiresAt > now`).

### 4.2 IANA Timezone & DST Transition Handling (Luxon)

- **Storage Rule**: `Tenant.timezone` and `ProviderProfile.timezone` store valid IANA timezone names (e.g. `'America/New_York'`, `'Europe/London'`, `'Asia/Kolkata'`), validated via `IANAZone.isValidZone(tz)`. Numeric UTC offsets (`-05:00`) are strictly rejected.
- **Mapping Local Days to UTC Range**: Given `[rangeStartUtc, rangeEndUtc)`, compute `startLocalDate = DateTime.fromJSDate(rangeStartUtc, { zone: providerTz }).minus({ days: 1 }).toISODate()` and `endLocalDate = ...plus({ days: 1 }).toISODate()`. Padding by $\pm 1$ local day ensures slots with buffers near midnight or across DST boundaries are never clipped.
- **Parsing `24:00` Window End**: Any `endTime === '24:00'` on `dateLocal` resolves to `DateTime.fromISO(`${dateLocal}T00:00`, { zone: providerTz }).plus({ days: 1 })` before DST normalization, enabling continuous late-night schedules (`18:00–24:00`) and adjacent `23:45–00:00` slots without special-casing midnight wraparound.

#### DST Edge-Case Rules (Deterministic Luxon Behavior)
1. **Spring-Forward (Skipped / Non-Existent Local Wall Times)**:
   - Example: `America/New_York` jumps from `01:59:59 EST` directly to `03:00:00 EDT`; `02:00..02:59` never exists.
   - When converting `(dateLocal, HH:mm)` via `DateTime.fromISO(`${dateLocal}T${time}`, { zone: providerTz })`:
     - Luxon shifts a non-existent wall time forward by the DST jump (e.g. `02:15` becomes `03:15 EDT`).
     - **Normalization Rule**:
       - If an entire window `[startLocal, endLocal)` falls inside the skipped gap (`02:00 - 02:45`), both endpoints shift equivalently or collapse; after mapping, any window where `endUtc <= startUtc` (or where both original local times did not exist in the zone) is discarded as empty.
       - For a normal shift spanning the jump (e.g. `01:00 - 05:00`): `01:00 EST` = `06:00Z`, `05:00 EDT` = `09:00Z` -> continuous 3-hour UTC span `[06:00Z, 09:00Z)`. Available slots jump seamlessly from `01:45 EST` (`06:45Z`) to `03:00 EDT` (`07:00Z`), guaranteeing no phantom bookings during the skipped hour.
       - If a shift or break *starts* inside the skipped gap (e.g. `02:30 - 06:00`), we detect non-round-trip (`dt.hour !== parsedHour || dt.minute !== parsedMinute`) and clamp the skipped boundary to the exact DST transition instant (`03:00 EDT`), yielding `[03:00 EDT, 06:00 EDT)` instead of shifting to `03:30 EDT`.
2. **Fall-Back (Repeated / Ambiguous Local Wall Times)**:
   - Example: `America/New_York` repeats `01:00..01:59` (`01:00..01:59 EDT` = `05:00Z..05:59Z`, then `01:00..01:59 EST` = `06:00Z..06:59Z`).
   - **Normalization Rule**:
     - For working windows (`workingWindows` / `CUSTOM_HOURS`) spanning the transition (e.g. `00:00 - 05:00`): `00:00` is unambiguously `EDT` (`04:00Z`), `05:00` is unambiguously `EST` (`10:00Z`) -> continuous 6-hour UTC span `[04:00Z, 10:00Z)`, generating slots for both `01:00 EDT` (`05:00Z`) and `01:00 EST` (`06:00Z`), each uniquely identified by `slotStartUtc`!
     - If an endpoint itself is ambiguous (`01:30`), a working window `start` resolves to the **earliest** UTC instant (`EDT` / first offset) and `end` resolves to the **latest** UTC instant (`EST` / second offset) so full working coverage is preserved. For `breaks` and `BLOCKED_WINDOW`s specifying an ambiguous local time (e.g. `01:00 - 02:00`), both occurrences can overlap unless qualified; by default, a break `[01:00, 02:00)` blocks the **first** occurrence (`05:00Z..06:00Z`) and admins can explicitly block UTC ranges or both offsets if needed.
     - API responses always return unambiguous `slotStartUtc` (`ISO-8601 Z`) alongside `localDisplay` including zone offset/abbreviation (e.g. `"2026-11-01T01:30:00-04:00"` vs `"2026-11-01T01:30:00-05:00"`).

### 4.3 Candidate Slot Generation & Atomic Revalidation Invariant

Given merged/subtracted UTC working intervals $W = \{[w_{\text{start}}, w_{\text{end}})\}$ and active blocked segments $B$:
1. Iterate candidate `serviceStartUtc` along the 15-minute UTC grid within `[effectiveQueryStart, effectiveQueryEnd)`.
2. Compute `effectiveStartUtc`, `serviceEndUtc`, `effectiveEndUtc`.
3. A candidate `serviceStartUtc` is **bookable** iff ALL three conditions hold:
   - **Lead/Horizon**: `serviceStartUtc >= minBookableUtc` AND `serviceStartUtc <= maxBookableUtc`.
   - **Schedule Containment**: $\exists [w_{\text{start}}, w_{\text{end}}) \in W$ such that `effectiveStartUtc >= w_start` AND `effectiveEndUtc <= w_end`.
   - **Zero Claim Collision**: Every 15-minute UTC grid cell covering `[effectiveStartUtc, effectiveEndUtc)` is absent from active claims $B$.
4. **Atomic Revalidation Invariant**: During Transaction #1 (`createHoldTransaction`), `AvailabilityEngine.assertWindowBookableInTx()` executes steps 1–2 inside the `ClientSession` snapshot before `SlotClaim.insertMany`, ensuring concurrent admin schedule changes (`HOLIDAY_CLOSED`, provider deactivation, service update) cannot be bypassed by stale browser slot lists.

---

## 5. Major Architectural Decision Records (ADRs)

### ADR-001: Modular Monolith + Embedded Recoverable Worker vs Microservices
- **Context**: Multi-tenant SaaS deployed on Render Free Web Service (750 hrs/mo, 15m idle spin-down, no free background worker service) and MongoDB Atlas M0 (500 max connections, 512 MB storage).
- **Decision**: Build a single Express + TypeScript modular monolith with strict internal module DAG boundaries, an embedded recoverable worker loop (`RUN_EMBEDDED_WORKER=true`), and a separate `src/worker.ts` entrypoint sharing the same domain modules.
- **Alternatives**: (a) Separate API + Worker + Payment microservices; (b) Serverless functions (Vercel API routes).
- **Trade-offs**:
  - *Pros*: Single MongoDB connection pool, multi-document ACID transactions across modules without distributed Sagas, Socket.IO stateful connections without paid external Pub/Sub, zero extra cold-start hops, instant extraction path to `src/worker.ts` on paid tiers.
  - *Cons*: Single-process memory/CPU ceiling (~512 MB RAM on Render Free); requires disciplined DAG import boundaries and graceful `SIGTERM` handling so worker ticks don't corrupt shutdown.

### ADR-002: Fixed 15-Minute UTC `SlotClaim` Grid with Partial Unique Index
- **Context**: Different services have variable durations (15m–480m) and before/after buffers, causing arbitrary partial overlaps that range-check queries in read-committed isolation cannot safely prevent under 100+ concurrent requests.
- **Decision**: Discretize `[effectiveStartUtc, effectiveEndUtc)` onto a fixed 15-minute UTC grid (`SlotClaim`) enforced by a partial unique index `{ tenantId: 1, providerId: 1, slotStartUtc: 1 }` with `partialFilterExpression: { isActive: true }`. Released claims update `status: 'RELEASED', isActive: false` instead of being deleted.
- **Alternatives**: (a) `find()` overlapping time range check inside transaction without slot documents; (b) Deleting `SlotClaim` docs on release with a non-partial unique index; (c) PostgreSQL `EXCLUDE USING gist` ranges (unavailable in MongoDB).
- **Trade-offs**:
  - *Pros*: MongoDB lacks range exclusion constraints, and a plain `find()` range query inside MongoDB snapshot isolation allows write skew if two concurrent transactions insert disjoint booking documents whose ranges overlap. Inserting shared grid `SlotClaim` docs turns range overlap into an **O(1) deterministic B-tree unique key violation (`E11000`)**. Partial unique index preserves claim audit history while enabling immediate re-booking.
  - *Cons*: Service durations and buffers are standardized to 15-minute granularity (or rounded up to 15-minute grid segments); creates ~4–8 `SlotClaim` docs per booking (mitigated on Atlas M0 by 90-day TTL pruning of *already-released* claims only).

### ADR-003: Two-Phase Booking Transaction (No External Payment Calls Inside DB Transactions)
- **Context**: Creating a payment intent/order requires an outbound HTTPS call to Stripe or Razorpay (200ms–3000ms latency, network timeouts).
- **Decision**: Commit Transaction #1 (`SlotClaim` + `Booking: PENDING_PAYMENT` + `Payment: CREATED` + `AuditLog`) **first**, emit post-commit Socket.IO events, and invoke `PaymentGateway.createOrderOrIntent()` **outside** the MongoDB transaction using a deterministic gateway idempotency key (`pay_{paymentId}_att_{attempt}`).
- **Alternatives**: Holding the MongoDB transaction open while awaiting Stripe/Razorpay HTTP responses.
- **Trade-offs**:
  - *Pros*: Eliminates long-lived WiredTiger cache/oplog locks, avoids Atlas M0 60s transaction timeout aborts and cascading `WriteConflict` failures under high concurrency.
  - *Cons*: If the payment gateway is temporarily down after Transaction #1 commits, the booking stays in `PENDING_PAYMENT` until the customer retries payment initiation (`POST /bookings/:id/payment-session`) or the 10-minute hold expires cleanly.

### ADR-004: Explicit Worker Sweeps + Inline Stale Reclamation vs MongoDB TTL Hold Expiration
- **Context**: Unpaid holds expire after 10 minutes (configurable 5–30m), and Render free-tier web services sleep after 15 minutes of inactivity.
- **Decision**: Use an active worker sweep (every 15s + immediate startup catch-up), read-time `expiresAt > now` filtering in availability queries, and write-time inline stale-hold reclamation upon `E11000` conflict against an expired `HELD` claim. MongoDB TTL is NEVER used for hold expiration.
- **Alternatives**: Putting a MongoDB TTL index on `SlotClaim.expiresAt`.
- **Trade-offs**:
  - *Pros*: Eliminates up to 60s TTL monitor drift, guarantees atomic multi-document state updates (`Booking` -> `EXPIRED`, `SlotClaim` -> `RELEASED`, `Payment` -> `FAILED`, `EmailOutbox`, `AuditLog`, post-commit `slot:released`), and survives arbitrarily long Render free-tier sleep periods without ghost locks.
  - *Cons*: Requires explicit idempotent sweep logic and careful concurrency guards between the expiry worker and late-arriving payment webhooks.

### ADR-005: MongoDB-Backed `EmailOutbox` & Single-Node Socket.IO vs BullMQ + Redis Adapter
- **Context**: Upstash Redis Free Tier limits traffic to 500,000 commands/month.
- **Decision**: Persist outbound email jobs in MongoDB `EmailOutbox` (atomic `findOneAndUpdate` lease claiming) and use Socket.IO's default in-memory adapter on the single Render instance; restrict Upstash Redis to HTTP rate limiting and optional short-TTL tenant slug lookup caching.
- **Alternatives**: Using BullMQ queues and `@socket.io/redis-adapter` on Upstash Redis.
- **Trade-offs**:
  - *Pros*: Zero Redis polling commands while idle or between requests, saving >95% of monthly Upstash quota; transactional `EmailOutbox` inserts commit atomically alongside `Booking`/`Payment` state transitions (no lost emails on process crash after DB commit).
  - *Cons*: Outbox delivery has up to ~15s polling latency when idle (mitigated by triggering an immediate asynchronous outbox wakeup hint post-commit); horizontal scaling past 1 API instance later requires enabling `@socket.io/redis-adapter`.

### ADR-006: Wall-Clock Local Schedule Rules + UTC Persisted Timestamps (Luxon DST Engine)
- **Context**: Providers operate in local IANA timezones subject to DST shifts, while booking claims and analytics require unambiguous universal instants.
- **Decision**: Store recurring schedules (`AvailabilityRule`) and date overrides (`AvailabilityException`) in local wall-clock strings (`HH:mm`, `YYYY-MM-DD`) paired with IANA timezone IDs (`ProviderProfile.timezone`), dynamically materialized to UTC via **Luxon** using deterministic spring-forward clamping and fall-back disambiguation; persist all transactional timestamps (`SlotClaim`, `Booking`, `Payment`, `AuditLog`) strictly as UTC `Date`s.
- **Alternatives**: Storing recurring rules in UTC (breaks twice a year on DST transitions!) or storing local naive timestamps in `Booking` (causes ambiguous fall-back collisions).
- **Trade-offs**:
  - *Pros*: Weekly `09:00-17:00` provider schedules remain stable across DST transitions while `SlotClaim`s remain globally unique UTC instants even during repeated fall-back hours (`01:00 EDT` vs `01:00 EST`).
  - *Cons*: Every availability check and booking revalidation must dynamically compute local-to-UTC conversions via Luxon for the spanned local dates (fast in-memory calculation, ~<1ms per provider query).
