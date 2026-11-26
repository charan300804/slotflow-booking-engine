# Multi-Tenant SaaS Booking & Payment Engine

A production-oriented multi-tenant appointment booking, availability, and payment orchestration engine built with **Node.js 22**, **TypeScript**, **Express**, **MongoDB (Replica Set ACID Transactions)**, **Socket.IO**, and a **React 19 + Vite** frontend in `web/`.

---

## Architecture & Multi-Tenant Design

- **Modular Monolith with Enforced DAG Boundaries**: Source code under `src/` is organized into layered modules (`core` -> `audit` / `notifications` -> `identity` -> `tenants` -> `catalog` -> `availability` -> `booking` -> `payments` -> `realtime` / `analytics`). ESLint (`import/no-cycle`, `import/no-restricted-paths`) enforces acyclic dependencies.
- **Logical Multi-Tenancy**: Every tenant-scoped collection carries an indexed `tenantId`. Public routes resolve tenants via `/api/v1/t/:tenantSlug/...`, admin routes via `/api/v1/tenants/:tenantId/...`, and operational booking/payment routes via `X-Tenant-Id` or `X-Tenant-Slug` validated against `TenantMembership`.
- **Double-Booking Prevention (`SlotClaim`)**: Time is modeled on a 15-minute UTC grid. Booking creation acquires discrete `SlotClaim` documents inside a MongoDB ACID transaction backed by a partial unique index on `{ tenantId, providerId, slotStartUtc }` where `isActive: true`. Concurrent requests for overlapping windows fail deterministically with `409 SLOT_ALREADY_CLAIMED`.
- **Two-Phase Payments & Webhook Idempotency**: Booking holds (`PENDING_PAYMENT`) are committed before calling Stripe or Razorpay. Raw-body HMAC-verified webhooks (`/api/v1/webhooks/stripe`, `/api/v1/webhooks/razorpay`) use `WebhookEvent` deduplication and handle late captures after hold expiry via automated refund + reconciliation tracking.
- **Real-Time Updates & Outbox Worker**: Socket.IO rooms (`tenant:{tenantId}:slots`, user/provider/admin rooms) emit updates only after transaction commit. `RUN_EMBEDDED_WORKER=true` runs hold-expiry, stale-refund recovery, and `EmailOutbox` delivery inside the API process (with a standalone `npm run worker` entrypoint available).

---

## Local Development Setup

### Prerequisites

- **Node.js** `>= 22.0.0` and **npm**
- **MongoDB 8.x** running as a **replica set** (`rs0`) — required for multi-document ACID transactions
- **Redis** (optional in dev; set `RATE_LIMIT_STORE=memory` to use the in-memory rate-limit fallback without Redis)

### 1. Configure Environment

Copy `.env.example` to `.env` and fill in your local values:

```bash
cp .env.example .env
```

Ensure `MONGODB_URI` points to your local replica set (e.g. `mongodb://127.0.0.1:27017/saas_booking?replicaSet=rs0`) and generate distinct 32+ character secrets for `JWT_ACCESS_SECRET` and `JWT_ACTION_SECRET`.

### 2. Install Dependencies

```bash
npm ci
npm --prefix web ci
```

### 3. Seed Sample Tenants & Users

Run the idempotent development seed script:

```bash
npm run seed
```

This creates/updates:

- **Platform Super Admin**: `superadmin@bookengine.dev`
- **Sample Customer**: `customer@bookengine.dev`
- **Tenant 1 (`apex-dental-clinic`, `America/New_York`, `USD`)**:
  - Admin: `admin@apexdental.dev`
  - Provider: `dr.maya@apexdental.dev` (`Dr. Maya Lin`, Mon–Fri `09:00–17:00` with `12:00–13:00` break)
  - Services: `dental-exam` (45m + 15m after-buffer), `teeth-whitening` (60m + 15m before/after buffers)
- **Tenant 2 (`pulse-fitness-studio`, `Asia/Kolkata`, `INR`)**:
  - Admin: `admin@pulsefitness.dev`
  - Provider: `coach.arjun@pulsefitness.dev` (`Coach Arjun Mehta`, Mon–Sat `07:00–19:00` with `13:00–14:00` break)
  - Services: `strength-coaching` (60m + 15m after-buffer), `hiit-assessment` (30m)

Default dev password is `DevSeed!2026Pass` (override with `SEED_DEFAULT_PASSWORD`).

### 4. Start Backend & Frontend

```bash
# Terminal 1: Express API + Socket.IO + embedded worker (port 4000)
npm run dev

# Terminal 2: Vite React 19 SPA (port 5173)
npm --prefix web run dev
```

- API base URL: `http://localhost:4000/api/v1`
- Health / Readiness: `GET /api/v1/health`, `GET /api/v1/ready`
- OpenAPI docs (non-production): `http://localhost:4000/api/v1/docs` and `/api/v1/openapi.json`

---

## Payment Webhooks Local Testing

Webhook routes expect raw `application/json` bytes for HMAC signature verification.

- **Stripe**:

  ```bash
  stripe listen --forward-to http://localhost:4000/api/v1/webhooks/stripe
  ```

  Copy the printed `whsec_...` signing secret into `STRIPE_WEBHOOK_SECRET` in `.env`.

- **Razorpay**:
  ```bash
  ngrok http 4000
  ```
  Set your Razorpay Test Dashboard webhook URL to `https://<your-ngrok-subdomain>.ngrok-free.app/api/v1/webhooks/razorpay` and copy the webhook secret into `RAZORPAY_WEBHOOK_SECRET`.

---

## Production Deployment

1. **MongoDB Atlas (M0)**:
   - Provision a 3-node replica set cluster and configure Network Access (`0.0.0.0/0` for dynamic Render IPs) with a dedicated SCRAM database user.
   - Set `MONGODB_URI` (`mongodb+srv://...`) and `MONGODB_MAX_POOL_SIZE=10`.
2. **Upstash Redis**:
   - Create a Redis database and set `RATE_LIMIT_STORE=redis`, `UPSTASH_REDIS_REST_URL`, and `UPSTASH_REDIS_REST_TOKEN`.
3. **Render Backend (`render.yaml`)**:
   - Deploy via the included [`render.yaml`](./render.yaml) Blueprint (`npm ci && npm run build`, `npm start`, health check `/api/v1/health`, `RUN_EMBEDDED_WORKER=true`).
   - Populate all `sync: false` environment variables in the Render dashboard.
   - Optionally set `RENDER_DEPLOY_HOOK_URL` in GitHub repository secrets so `.github/workflows/ci.yml` triggers a deploy after `main` CI passes.
4. **Vercel Frontend (`web/`)**:
   - Set Root Directory to `web/`.
   - Update [`web/vercel.json`](./web/vercel.json) so `/api/:path*` rewrites to your Render API URL (`https://<your-service>.onrender.com/api/:path*`), keeping REST auth/CSRF cookies first-party same-origin.
   - Set `VITE_API_BASE_URL=/api/v1`, `VITE_SOCKET_URL=https://<your-service>.onrender.com`, `VITE_STRIPE_PUBLISHABLE_KEY`, and `VITE_RAZORPAY_KEY_ID` in Vercel environment variables.
5. **Transactional Email (Resend / Brevo)**:
   - Verify your sending domain (SPF/DKIM/DMARC), set `EMAIL_PROVIDER=resend` (or `brevo`), `EMAIL_FROM`, and `RESEND_API_KEY` (or `BREVO_API_KEY`).

---

## Testing & Verification Commands

### Backend

```bash
npm run lint
npm run typecheck
npm run format:check
npm run openapi:check
npm run build
npm test
```

> Note: `npm test` runs Jest (`--runInBand`) against `mongodb-memory-server` (`MongoMemoryReplSet`). On Ubuntu/CI, `libcurl4` is required by `mongodb-memory-server`. You can optionally set `TEST_MONGODB_URI` to run against a local replica set.

### Frontend (`web/`)

```bash
npm --prefix web run typecheck
npm --prefix web run build
```
