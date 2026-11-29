# SlotFlow — Multi-Tenant SaaS Booking & Payment Engine

A production-oriented multi-tenant appointment scheduling, live availability, and payment orchestration platform built with **Node.js 22**, **TypeScript**, **Express**, **MongoDB (Replica Set ACID Transactions)**, **Socket.IO**, and a **React 19 + Vite + Tailwind CSS** frontend in [`web/`](./web).

---

## Core Engineering Capabilities

- **Strict Multi-Tenant Isolation & 4-Role RBAC:** Logical multi-tenancy across every collection, API route, analytics aggregation, Socket.IO room, and background sweep supporting `PLATFORM_SUPER_ADMIN`, `TENANT_ADMIN`, `PROVIDER`, and `CUSTOMER`.
- **Double-Booking Prevention on a 15-Minute UTC Grid:** Bookings discretize `[serviceStart - beforeBuffer, serviceEnd + afterBuffer)` onto 15-minute UTC slots backed by a partial unique MongoDB index (`{ tenantId, providerId, slotStartUtc }` where `isActive: true`), sorted lock acquisition, and inline stale-hold reclamation.
- **Two-Phase Payment Orchestration (Stripe & Razorpay):** Holds (`PENDING_PAYMENT`) commit inside an ACID transaction before calling external payment gateways. Raw-body HMAC-verified webhooks (`/api/v1/webhooks/stripe`, `/api/v1/webhooks/razorpay`) enforce `WebhookEvent` idempotency, handle in-session card retries, and reconcile late captures via automated refunds.
- **Timezone- & DST-Safe Availability Engine:** Powered by Luxon IANA timezones with weekly working windows (including split shifts and `24:00` boundaries), breaks, service-level overrides, and date exceptions (`HOLIDAY_CLOSED`, `CUSTOM_HOURS`, `BLOCKED_WINDOW`).
- **Session Security & Abuse Protection:** Argon2id (`19 MiB`) password hashing, short-lived JWT access tokens (`15m`), atomic refresh-token rotation with token-family reuse detection, double-submit CSRF + Origin checks, NoSQL injection sanitization, redacted Pino JSON logging, and 6-tier Redis/in-memory rate limiting.
- **Post-Commit Real-Time & Transactional Outbox Worker:** Socket.IO room broadcasts and email notifications fire only after MongoDB commits, supported by a 5-sweep embedded/standalone worker (`src/worker.ts`).

---

## System Architecture

```mermaid
flowchart LR
  Browser["Browser (React 19 SPA on Vercel / Vite)"]
  Proxy["Same-Origin API Proxy (/api/* -> Render)"]
  API["Express API Server (Node 22 + TypeScript)"]
  WS["Socket.IO Server (JWT Auth + Room Guards)"]
  Worker["Embedded / Standalone Worker (5 Sweeps)"]
  Mongo[("MongoDB Replica Set (rs0 / Atlas M0)")]
  Redis[("Redis / Upstash REST (Rate Limits & Revocation)")]
  Stripe["Stripe Test/Live API + Webhooks"]
  Razorpay["Razorpay Test/Live API + Webhooks"]
  Email["Resend / Brevo Email API"]

  Browser -->|HTTPS REST + Cookies| Proxy
  Proxy --> API
  Browser <-->|"WebSocket (JWT Handshake)"| WS
  API <--> Mongo
  WS --> API
  Worker <--> Mongo
  API <--> Redis
  API -->|Gateway Sessions & Refunds| Stripe
  API -->|Gateway Orders & Refunds| Razorpay
  Stripe -->|Raw-Body Signed Webhook| API
  Razorpay -->|Raw-Body HMAC Webhook| API
  Worker -->|Transactional Outbox| Email
```

### Enforced Module Dependency DAG

ESLint (`import/no-cycle` and `import/no-restricted-paths` in [`eslint.config.mjs`](./eslint.config.mjs)) enforces an acyclic layered architecture under `src/`:

```mermaid
flowchart TD
  Core["Layer 0: src/core (env, db, redis, time, http, logger, postCommitBus)"]
  Audit["Layer 1: audit"]
  Notif["Layer 1: notifications"]
  Identity["Layer 2: identity"]
  Tenants["Layer 3: tenants"]
  Catalog["Layer 4: catalog"]
  Avail["Layer 5: availability"]
  Booking["Layer 6: booking"]
  Payments["Layer 7: payments"]
  Realtime["Layer 8: realtime"]
  Analytics["Layer 8: analytics"]

  Audit --> Core
  Notif --> Core
  Identity --> Core
  Identity --> Audit
  Identity --> Notif
  Tenants --> Identity
  Catalog --> Tenants
  Avail --> Catalog
  Booking --> Avail
  Payments --> Booking
  Realtime --> Booking
  Analytics --> Payments
```

> Cross-layer callbacks use explicit ports and hooks (`IdentityTenantPort`, `SlotClaimReaderPort`, `beforeCommitHook`, and `postCommitBus`) so lower layers never import upper layers.

---

## Concurrency-Safe Booking & Two-Phase Payment Flow

```mermaid
sequenceDiagram
  autonumber
  actor Customer
  participant UI as BookingCheckoutPage
  participant API as Express + HoldEngine
  participant DB as MongoDB (ACID Tx)
  participant GW as Stripe / Razorpay
  participant Bus as PostCommitBus + Socket.IO

  Customer->>UI: Select service, provider, slot & click "Hold Slot & Pay"
  UI->>API: POST /tenants/:id/bookings (Idempotency-Key)
  API->>DB: Run Tx (assertWindowBookableInTx + insert Booking PENDING_PAYMENT + sorted SlotClaims)
  alt Slot already held by active booking
    DB-->>API: E11000 Duplicate Key (isActive: true)
    API-->>UI: 409 SLOT_ALREADY_CLAIMED
  else Slot acquired
    DB-->>API: Commit Tx
    API-->>Bus: Emit slot:held & booking:created
    Bus-->>UI: Broadcast slot:held to tenant:provider:slots room
    API-->>UI: 201 Booking Hold (10m expiry)
  end

  UI->>API: POST /bookings/:id/payment-session
  Note over API,GW: Gateway API calls always run OUTSIDE MongoDB transactions
  API->>GW: Create PaymentIntent / Order
  GW-->>API: Return clientSecret / orderId
  API->>DB: Save Payment (PENDING)
  API-->>UI: Return Payment Session
  Customer->>UI: Complete Stripe Element / Razorpay Checkout

  GW->>API: POST /webhooks/stripe or /razorpay (raw Buffer + HMAC signature)
  API->>DB: Verify signature -> Deduplicate WebhookEvent -> Confirm Booking & SlotClaims
  API-->>Bus: Emit booking:confirmed + payment:updated + enqueueEmail
  Bus-->>UI: Push instant booking:confirmed via Socket.IO
```

### Booking Lifecycle State Machine

```mermaid
stateDiagram-v2
  [*] --> PENDING_PAYMENT: "Hold Transaction (SlotClaims HELD)"
  PENDING_PAYMENT --> CONFIRMED: "Webhook payment.captured (Claims CONFIRMED)"
  PENDING_PAYMENT --> EXPIRED: "Hold expires (Worker / Inline Reclamation)"
  PENDING_PAYMENT --> PAYMENT_FAILED: "Gateway canceled or expired failure"
  PENDING_PAYMENT --> CANCELLED: "Customer / Admin cancel"
  CONFIRMED --> CANCELLED: "Cancel (Optional Refund)"
  CONFIRMED --> REFUND_PENDING: "Cancel / Manual Refund initiated"
  REFUND_PENDING --> REFUNDED: "Webhook refund succeeded"
  EXPIRED --> EXPIRED: "Late capture -> Auto-refund + Reconciliation Alert"
```

---

## Technology Stack

| Layer                  | Technologies                                                                                             |
| :--------------------- | :------------------------------------------------------------------------------------------------------- |
| **Backend Runtime**    | Node.js 22 LTS, TypeScript (strict), Express.js, Zod, `@asteasolutions/zod-to-openapi`                   |
| **Database & Caching** | MongoDB 8 / Atlas M0 (Mongoose, Replica Set ACID transactions), Redis / Upstash REST                     |
| **Auth & Security**    | JWT (15m access + rotating refresh sessions), Argon2id, Helmet, CORS, CSRF double-submit, Pino redaction |
| **Payments & Email**   | Stripe SDK, Razorpay SDK, Resend, Brevo                                                                  |
| **Real-Time**          | Socket.IO + Socket.IO Client (JWT handshake + Mongo-authorized rooms)                                    |
| **Frontend (`web/`)**  | React 19, Vite 6, TypeScript, Tailwind CSS v4, React Router v7, TanStack Query, React Hook Form, Lucide  |
| **Testing & CI**       | Jest, Supertest, `mongodb-memory-server` (`MongoMemoryReplSet`), GitHub Actions                          |

---

## Application Routes & Capabilities

### Frontend Routes (`web/src/App.tsx`)

| Route                                                                          | Access                      | Purpose                                                                                                                      |
| :----------------------------------------------------------------------------- | :-------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| `/`                                                                            | Public                      | Product landing page with interactive booking schedule preview                                                               |
| `/discover`                                                                    | Public                      | Directory with debounced search, category chips, and tenant branding                                                         |
| `/t/:tenantSlug`                                                               | Public                      | Branded business storefront, policy summary, services, and providers                                                         |
| `/t/:tenantSlug/book`                                                          | Public / Customer           | 2-column checkout with 7-day strip, timezone-accurate slots, Stripe/Razorpay UI                                              |
| `/login`, `/register`, `/forgot-password`, `/reset-password`, `/accept-invite` | Public                      | Auth flows, business onboarding (`?intent=business`), password recovery, staff invites                                       |
| `/customer`                                                                    | Authenticated               | Upcoming/Pending/Past/Cancelled tabs, Resume Payment, Reschedule, Cancel, Detail Drawer                                      |
| `/provider`                                                                    | `PROVIDER` / `TENANT_ADMIN` | Provider schedule agenda, self-profile editor, split-shift availability, earnings                                            |
| `/admin`                                                                       | `TENANT_ADMIN`              | Overview analytics charts, Bookings/Walk-ins, Services, Providers/Team, Availability, Payments/Refunds, Settings, Audit Logs |
| `/account`                                                                     | Authenticated               | Profile overview, change password, logout all devices                                                                        |
| `/platform`                                                                    | `PLATFORM_SUPER_ADMIN`      | System readiness check, platform analytics, tenant directory, suspend/activate                                               |

### API Surface (`/api/v1`)

Interactive OpenAPI 3.1 documentation is generated automatically from Zod schemas (`55` registered paths):

- **Swagger UI (non-production):** `GET /api/v1/docs`
- **OpenAPI JSON Spec:** `GET /api/v1/openapi.json`
- **Route Groups:**
  - `GET /api/v1/health`, `GET /api/v1/ready`
  - `/api/v1/auth/*` — CSRF token, register, login, refresh, logout, logout-all, me, change-password, forgot-password, reset-password, accept-invitation
  - `/api/v1/t/*` — Public tenant discovery, tenant storefront, services, providers, live availability slots
  - `/api/v1/tenants/:tenantId/*` — Settings, team memberships, audit logs, services CRUD, providers CRUD, availability rules/exceptions, bookings (`q` search, walk-in, cancel, reschedule), payments & refunds, reconciliations, analytics
  - `/api/v1/bookings/*` & `/api/v1/payments/*` — Customer-scoped booking/payment operations & payment-session creation
  - `/api/v1/webhooks/stripe` & `/api/v1/webhooks/razorpay` — Raw-body HMAC-verified gateway webhooks
  - `/api/v1/platform/*` — Platform tenant management & analytics

### Background Worker Sweeps (`src/worker.ts`)

| Sweep                          | Interval               | Responsibility                                                                |
| :----------------------------- | :--------------------- | :---------------------------------------------------------------------------- |
| **Hold Expiration**            | `15s`                  | Expires overdue `PENDING_PAYMENT` bookings and releases `SlotClaim`s          |
| **EmailOutbox Dispatch**       | `15s` + `email:wakeup` | Delivers queued transactional emails via Resend/Brevo/Mock with retry backoff |
| **Stale Outbox Lock Recovery** | `30s`                  | Resets crashed `PROCESSING` email locks back to `PENDING`                     |
| **Appointment Reminders**      | `60s`                  | Enqueues idempotent 24-hour reminder emails for `CONFIRMED` bookings          |
| **Payment Reconciliation**     | `30s`                  | Retries pending auto-refunds and stuck manual/late-capture refunds            |

---

## Local Development Setup

### Prerequisites

- **Node.js** `>= 22.0.0` (see [`.nvmrc`](./.nvmrc)) and **npm**
- **MongoDB 8.x** running as a **replica set** (`rs0`) — required for multi-document ACID transactions
- **Redis** (optional locally; set `RATE_LIMIT_STORE=memory` to use the bounded in-memory fallback)

### 1. Configure Environment Files

```powershell
# Backend root
Copy-Item .env.example .env

# Frontend (web/)
Copy-Item web/.env.example web/.env
```

In `.env`, ensure `MONGODB_URI` points to your replica set (`mongodb://127.0.0.1:27017/saas_booking?replicaSet=rs0`) and generate distinct 32+ byte secrets for `JWT_ACCESS_SECRET` and `JWT_ACTION_SECRET`:

```powershell
node -e "const c=require('crypto'); console.log('JWT_ACCESS_SECRET='+c.randomBytes(32).toString('hex')); console.log('JWT_ACTION_SECRET='+c.randomBytes(32).toString('hex'))"
```

### 2. Install Dependencies

```powershell
npm ci
npm --prefix web ci
```

### 3. Seed Sample Tenants & Accounts

```powershell
npm run seed
```

Idempotently seeds (default password `DevSeed!2026Pass`, override via `SEED_DEFAULT_PASSWORD`):

| Role / Tenant                                                            | Email                                                                       | Details                                                                                 |
| :----------------------------------------------------------------------- | :-------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------- |
| **Platform Super Admin**                                                 | `superadmin@bookengine.dev`                                                 | Full platform console access (`/platform`)                                              |
| **Sample Customer**                                                      | `customer@bookengine.dev`                                                   | Pre-enrolled customer account (`/customer`)                                             |
| **Apex Dental Clinic** (`apex-dental-clinic`, `America/New_York`, `USD`) | Admin: `admin@apexdental.dev`<br>Provider: `dr.maya@apexdental.dev`         | Services: `dental-exam` (45m + 15m after-buffer), `teeth-whitening` (60m + 15m buffers) |
| **Pulse Fitness Studio** (`pulse-fitness-studio`, `Asia/Kolkata`, `INR`) | Admin: `admin@pulsefitness.dev`<br>Provider: `coach.arjun@pulsefitness.dev` | Services: `strength-coaching` (60m + 15m after-buffer), `hiit-assessment` (30m)         |

### 4. Start Backend & Frontend

```powershell
# Terminal 1: Express API + Socket.IO + embedded worker (port 4000)
npm run dev

# Terminal 2: Vite React 19 SPA (port 5173, proxies /api and /socket.io to :4000)
npm --prefix web run dev
```

### 5. Local Webhook Testing (Stripe & Razorpay)

- **Stripe CLI:**
  ```powershell
  stripe listen --events payment_intent.succeeded,payment_intent.payment_failed,payment_intent.canceled,charge.refunded --forward-to http://localhost:4000/api/v1/webhooks/stripe
  ```
  Copy the printed `whsec_...` into `STRIPE_WEBHOOK_SECRET` in `.env`.
- **Razorpay + ngrok:**
  ```powershell
  ngrok.cmd http 4000
  ```
  Register `https://<your-ngrok-domain>/api/v1/webhooks/razorpay` in the Razorpay Test Dashboard (`payment.captured`, `payment.failed`, `refund.processed`, `order.paid`) and save the secret in `RAZORPAY_WEBHOOK_SECRET`.

---

## Cloud / Production Deployment

Designed for a zero-cost / free-tier cloud deployment footprint:

1. **MongoDB Atlas (M0):** Create a cluster, add a SCRAM database user, allow Render IPs (`0.0.0.0/0` for dynamic outbound IPs), and copy the `mongodb+srv://...` URI.
2. **Upstash Redis:** Create a REST Redis database and copy `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.
3. **Render Backend ([`render.yaml`](./render.yaml)):**
   - Deploy via Blueprint (`npm ci && npm run build`, `node dist/src/server.js`, health check `/api/v1/health`, `NODE_ENV=production`, `RUN_EMBEDDED_WORKER=true`).
   - Populate all `sync: false` environment variables (`MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_ACTION_SECRET`, `CORS_ORIGINS`, `UPSTASH_REDIS_REST_*`, Stripe/Razorpay keys, `RESEND_API_KEY`, `EMAIL_FROM`).
   - Optionally add `RENDER_DEPLOY_HOOK_URL` to GitHub Secrets so [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) triggers deploys after `main` CI passes.
4. **Vercel Frontend ([`web/vercel.json`](./web/vercel.json)):**
   - Set Vercel **Root Directory** to `web`.
   - Replace `https://your-render-api.onrender.com/api/:path*` in `web/vercel.json` with your Render service URL so REST auth/CSRF cookies remain first-party same-origin.
   - Set `VITE_API_BASE_URL=/api/v1`, `VITE_SOCKET_URL=https://<your-render-service>.onrender.com`, `VITE_STRIPE_PUBLISHABLE_KEY`, and `VITE_RAZORPAY_KEY_ID` in Vercel, and add your Vercel domain to `CORS_ORIGINS` on Render.
5. **Cloud Webhooks:** Point Stripe and Razorpay webhooks to `https://<your-render-service>.onrender.com/api/v1/webhooks/stripe` and `/api/v1/webhooks/razorpay`.

---

## Automated Testing & Verification

### Commands

```powershell
# Backend quality gates & build
npm run lint
npm run typecheck
npm run format:check
npm run openapi:check
npm run build
npm test

# Frontend checks & build
npm --prefix web run typecheck
npm --prefix web run build
```

### Jest Integration & Stress Suites (`tests/`)

| Suite                                                                            | Coverage                                                                                                                |
| :------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| [`core.foundation.spec.ts`](./tests/core.foundation.spec.ts)                     | Env validation, Pino redaction, 15-min grid & DST helpers, Redis circuit breaker, transactions, outbox                  |
| [`auth.spec.ts`](./tests/auth.spec.ts)                                           | Registration, Argon2id, JWT lifecycle, CSRF, refresh rotation & family reuse detection, password reset, invites         |
| [`isolation-rbac-foundation.spec.ts`](./tests/isolation-rbac-foundation.spec.ts) | Multi-tenant onboarding, 4-role RBAC matrix, cross-tenant IDOR & header guards, platform suspension                     |
| [`availability-dst.spec.ts`](./tests/availability-dst.spec.ts)                   | Weekly rules, breaks, `24:00` boundaries, exception precedence, `America/New_York` DST spring-forward/fall-back         |
| [`booking-concurrency.spec.ts`](./tests/booking-concurrency.spec.ts)             | 120 identical concurrent holds (`1 x 201`, `119 x 409`), 100 overlapping holds, inline stale reclamation, idempotency   |
| [`booking-reschedule-search.spec.ts`](./tests/booking-reschedule-search.spec.ts) | Case-insensitive `q` booking search, atomic slot-swap reschedule, conflict rollback, stale reclamation                  |
| [`payments-webhooks.spec.ts`](./tests/payments-webhooks.spec.ts)                 | Signed Stripe/Razorpay webhooks, `WebhookEvent` idempotency, retries, duplicate/late-capture auto-refunds, full refunds |
| [`realtime.spec.ts`](./tests/realtime.spec.ts)                                   | Socket.IO JWT handshake rejection, room authorization, zero-PII `:slots` broadcasts after commit                        |
| [`worker.spec.ts`](./tests/worker.spec.ts)                                       | Hold expiration, 24h appointment reminders, stale email lock recovery, clean abort                                      |
| [`security-analytics.spec.ts`](./tests/security-analytics.spec.ts)               | Cross-tenant IDOR across all modules, NoSQLi blocking, CSRF/rate-limit enforcement, log redaction, integer analytics    |

---

## Architecture Documentation

Detailed technical specifications live in [`docs/`](./docs):

- [`docs/architecture.md`](./docs/architecture.md) — System boundaries, 15-minute UTC slot grid, and Architecture Decision Records
- [`docs/database-design.md`](./docs/database-design.md) — Mongoose schemas, embedded snapshots, and ESR/partial indexes
- [`docs/security-and-payments.md`](./docs/security-and-payments.md) — Threat model, RBAC, token rotation, webhook idempotency, and reconciliation
- [`docs/api-and-testing-plan.md`](./docs/api-and-testing-plan.md) — REST contracts, test matrix, analytics pipelines, and CI/CD plan
