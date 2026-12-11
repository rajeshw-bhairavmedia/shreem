# Architectural Concepts Brief: Standalone Containerized Hono Backend for Shreem Lifestyle

* **Author:** adityadmore2000
* **Date:** 2026-11-30
* **Status:** Revised Architecture Brief for Final Review

---

## 1. Executive Summary & Core Topology

This document defines the architecture for decoupling the Shreem Lifestyle serverless backend from the current unified repository into an independent, modular monolithic service powered by [Hono](https://hono.dev/).

```
+---------------------------------------------------------------------------------------+
| FRONTEND REPOSITORY (Existing Repo: shreem)                                           |
| Stack: React 19 + TypeScript + Vite Single-Page Application                           |
| Hosting: Vercel CDN                                                                   |
| API Communication: Direct HTTPS via VITE_API_BASE_URL (No Vercel rewrites / proxy)   |
+---------------------------------------------------------------------------------------+
                                           |
                   Direct HTTPS Calls      | Bearer JWT Auth Header
                   (CORS Preflight Enabled)| (No Cookies / No Session Affinity)
                                           v
+---------------------------------------------------------------------------------------+
| BACKEND REPOSITORY (Dedicated New Repo: shreem-backend)                               |
| Stack: Hono (TypeScript, Node.js) in a Modular Monolith Structure                    |
| Packaging: Portable OCI Docker Container (Unprivileged User, Listens on 0.0.0.0:$PORT)|
| Hosting: Provider-Agnostic (Cloud Run, ECS, Fly.io, Render, VPS - Undecided)          |
+---------------------------------------------------------------------------------------+
        |                                       |                             |
        v (Service-Role HTTPS PostgREST)        v (HTTPS REST API)            v (HTTPS Fetch)
+---------------------------+       +-----------------------+     +---------------------+
| DATA TIER (Supabase)      |       | PAYMENTS (Razorpay)   |     | NOTIFICATIONS       |
| Database: Postgres        |       | Orders API, HMAC Auth,|     | Resend API via      |
| Auth & Storage: Supabase  |       | Raw Body Webhooks     |     | Global HTTPS Fetch  |
+---------------------------+       +-----------------------+     +---------------------+
```

---

## 2. Agreed Architectural Decisions (Explicitly Approved)

The following architectural decisions have been explicitly reviewed and approved:

1. **Repository & Hosting Separation:**
   - The frontend remains in its existing Git repository (`shreem`) and continues to be hosted on Vercel as a Vite SPA.
   - The backend logic migrates entirely out of Vercel Functions into a dedicated GitHub repository (`shreem-backend`).
2. **Framework & Architecture:**
   - The backend framework is Hono.
   - The backend architecture is a modular monolith, organizing routes internally into logical modules while initially preserving existing public API paths. Microservices are explicitly excluded.
3. **Containerization & Hosting Portability:**
   - The backend will be packaged into a standalone Dockerized OCI container.
   - The container must be platform-agnostic. No hosting provider (such as Google Cloud Run, AWS ECS/Fargate, Fly.io, Railway, Render, or VPS) is selected or assumed at this stage.
   - GitHub Packages / GitHub Container Registry (GHCR) is the preferred initial registry candidate, but registry selection remains flexible.
4. **Direct HTTPS Communication (No Vercel Proxy):**
   - The frontend will communicate directly with the independently hosted backend over HTTPS.
   - Vercel rewrites and Vercel edge reverse proxies are explicitly rejected to eliminate ongoing coupling to Vercel's edge infrastructure.
5. **Local Development Orchestration (Docker Compose):**
   - Local development will support starting both frontend and backend through a single command: `docker compose up`.
   - The frontend runs the Vite dev server with hot reload.
   - The backend runs the Hono dev server with hot reload.
   - Frontend and backend remain separate repositories; Compose configuration will reside in an external/local workspace referencing both repos, without coupling them in version control.
   - Supabase cloud remains the database; no local database container will be created.
6. **Backend as Single Source of Truth for Pricing:**
   - The backend will be the authoritative engine for all pricing rules, shipping thresholds, and tax rates via a dedicated API endpoint (`GET /api/config/pricing`).
   - The backend independently calculates and validates checkout amounts during `/api/create-order` and `/api/apply-coupon`. Frontend-submitted prices or discounts will never be trusted.
7. **Database Connectivity:**
   - The backend retains the existing `@supabase/supabase-js` client communicating over HTTPS REST (PostgREST). Direct PostgreSQL drivers and connection poolers are excluded from this migration.
8. **Razorpay & Webhook Stream Integrity:**
   - Existing Razorpay payment flows and business logic are preserved.
   - Webhook signature verification must use the exact raw request body. Global JSON body-parsing middleware that consumes the incoming request stream is barred.
9. **CI/CD Promotion Model:**
   - Backend `dev` branch deploys to staging; `main` branch deploys to production.
   - GitHub Actions builds multi-architecture Docker images for `linux/amd64` and `linux/arm64` (required, not optional) with immutable tags based on commit SHA (`sha-<commit>`), promoting the identical tested artifact from staging to production.
   - Frontend Vercel preview/production deployments remain decoupled from backend container releases.
10. **`shared/store.ts` Split:**
   - The backend owns all pricing logic and values (shipping fee and threshold, max quantity, GST rates, coupon discount rules).
   - The frontend keeps the types it needs, non-pricing constants (such as `INDIAN_STATES`), and a small static pricing fallback table used for display only.
   - Runtime pricing reaches the frontend only through `GET /api/config/pricing`.
11. **Handler Migration:**
   - Initially, mount the existing handlers unchanged through a thin Hono adapter that passes `c.req.raw`.
   - Later, refactor individual modules to Hono idioms, each behind contract tests.
   - The later refactoring is tracked as technical debt.
12. **Old Unsubscribe Links:**
   - Previously generated unsubscribe links (pointing at the frontend host) may break at cutover. This is accepted.
   - No temporary Vercel redirect and no frontend compatibility page will be added.
   - Future unsubscribe links must point to the backend.
13. **Tests and Migrations:**
   - Supabase migrations (`supabase/`), frontend tests and migration-SQL tests stay in `shreem`.
   - Backend API-logic tests move to `shreem-backend`. Tests that mix backend and frontend dependencies are split by dependency, preserving coverage across both repositories.
   - Migrations and frontend helpers are not copied into the backend just to satisfy tests.

---

## 3. Technical Constraints (Preserved Invariants & Validated Codebase Rules)

The following requirements and constraints are verified against the existing codebase:

### 3.1 Codebase Reality & Runtime Independence
* **Zero Vercel Dependencies:** Inspection of `package.json` confirms no `@vercel/*` SDKs or packages exist. Handlers in `api/*.ts` use standard Web `Request` and `Response` objects via `api/_lib/http.ts`, making them directly portable to Hono (`c.req.raw`).
* **Node.js Built-in Boundaries:** The backend codebase uses only standard Web APIs (`fetch`, `Headers`, `URL`, `Response`) and `node:crypto` (`createHmac`, `timingSafeEqual` in `api/_lib/razorpay.ts`). No Node filesystem (`fs`) or path operations exist.

### 3.2 Authentication vs. Authorization Boundaries
* **Authentication Mechanism:**
  - Clients send Supabase session access tokens via `Authorization: Bearer <token>` (verified in `src/context/AuthContext.tsx` and `src/admin/adminApi.ts`).
  - **Confirmed by author:** cookies are not used. No cookies or session affinity are used for backend authentication; CORS credentials stay disabled (`credentials: false` or omitted).
  - The backend authenticates callers by passing the token to `adminDb().auth.getUser(token)`.
* **Authorization Invariants:**
  - **Customer Identity:** Authenticated if `user.email` exists and `user.email_confirmed_at` is verified (`api/_lib/auth.ts:requireCustomer`).
  - **Admin Privileges:** Possession of a valid JWT does **not** grant admin access. Admin authorization requires an explicit database lookup in the `admins` table: `adminDb().from('admins').select('user_id').eq('user_id', user.id).maybeSingle()` (`api/_lib/auth.ts:requireAdmin`).
* **Service-Role Key Implications:**
  - The backend connects using `SUPABASE_SERVICE_ROLE_KEY`, which **bypasses PostgreSQL Row Level Security (RLS)**.
  - The backend application code is strictly responsible for enforcing authorization prior to executing mutations (inventory movements, variant creation, stock adjustments, refunds, raw payment finalization). If an authorization check is omitted in code, RLS will not prevent the operation.
* **Public Catalog Separation:**
  - Storefront catalog reads and customer-authenticated profile/order reads continue directly from the browser to Supabase using the Anon key under RLS. They do not proxy through the backend.

### 3.3 Database RPC Contracts
* Codebase audit of `supabase/migrations/` verifies that database RPCs exist and enforce critical state transitions:
  - `mark_order_paid(p_razorpay_order_id, p_payment_id)`: Atomically transitions order from `pending_payment` to `paid`, decrements inventory, assigns an invoice number, and returns `jsonb_build_object('order', to_jsonb(o), 'newly_paid', boolean)`. If the order was already paid, it returns `newly_paid: false`, guaranteeing webhook idempotency.
  - `set_refund_status(p_razorpay_refund_id, p_status)`: Atomically records refund processing state.

### 3.4 Active Frontend API Call Sites
Inspection confirms 11 distinct `/api/*` endpoints called from 6 frontend files (items 1-11 below), plus a 7th file, `src/context/AuthContext.tsx`, which defines the `authPost` helper that `ProductReviews.tsx` uses and contains no endpoint path of its own. All 7 files must be audited and migrated to a centralized client (`src/lib/api.ts`):
1. `src/admin/RefundPanel.tsx` -> `POST /api/admin-refund`
2. `src/admin/adminApi.ts` -> `GET|POST|PATCH|DELETE /api/admin-colors`
3. `src/admin/adminApi.ts` -> `GET|POST|PATCH|DELETE /api/admin-sizes`
4. `src/admin/adminApi.ts` -> `GET|POST|PATCH|DELETE /api/admin-variants`
5. `src/admin/adminApi.ts` -> `GET|PATCH /api/admin-inventory`
6. `src/components/LoginModal.tsx` -> `POST /api/send-otp`
7. `src/components/ProductReviews.tsx` -> `POST /api/submit-review`
8. `src/pages/RestoreCartPage.tsx` -> `GET /api/cart-reminder?action=restore&id=...`
9. `src/pages/CheckoutPage.tsx` -> `POST /api/cart-reminder`
10. `src/pages/CheckoutPage.tsx` -> `POST /api/apply-coupon`
11. `src/pages/CheckoutPage.tsx` -> `POST /api/create-order` & `POST /api/verify-payment`

---

## 4. Implementation Proposals (Subject to Formal Validation)

The following design elements represent concrete technical proposals that require validation during drafting and implementation:

### 4.1 Local Development Workspace (Docker Compose)
* **Workspace Structure:** A lightweight multi-repo root or sibling workspace directory containing `docker-compose.yml`:
  ```
  workspace/
  ├── shreem/          # Frontend repo clone (port 5173)
  ├── shreem-backend/  # Backend repo clone (port 3000)
  └── docker-compose.yml
  ```
* **Networking & Hot Reload:**
  - Frontend service runs `npm run dev` with volume mount to `/app` (excluding `node_modules`), exposing port `5173`.
  - Backend service runs Hono dev server with file watcher (e.g., `tsx watch` or `node --watch`) with volume mount to `/app`, exposing port `3000`.
  - Frontend connects to `http://localhost:3000` via host browser networking (since SPA executes client-side in the browser).
  - Environment variables supplied via local `.env` files in each respective repository.

### 4.2 Dynamic CORS Policy
* **Proposal:** Use Hono's `cors()` middleware with an origin validator function:
  - Allowed Origins:
    1. Production domain: `https://shreemlifestyle.com` (and configured primary custom domains).
    2. Staging domain: configured staging URL.
    3. Project-specific Vercel preview hostnames validated against a strict project regex (e.g., `/^https:\/\/shreem-lifestyle-[a-z0-9-]+-adityas-projects-[a-z0-9]+\.vercel\.app$/`). *Arbitrary `*.vercel.app` wildcards are explicitly rejected.*
    4. Local development: `http://localhost:5173`.
  - Preflight Cache: `Access-Control-Max-Age: 86400` (reduces preflight latency during checkout).
  - Allowed Headers: `Content-Type`, `Authorization`.

### 4.3 Pricing Configuration Contract (`GET /api/config/pricing`)
* **Proposal:** The backend exposes existing rules from `shared/store.ts` without alteration:
  ```json
  {
    "freeShippingAbove": 999,
    "shippingFee": 99,
    "maxQuantityPerItem": 10,
    "gstRates": [
      { "threshold": 2500, "rate": 5 },
      { "threshold": null, "rate": 18 }
    ]
  }
  ```
  *(Cart reminder settings are strictly omitted from this payload).*
* **Frontend Display Fallback Sequence:**
  1. Frontend fetches `GET /api/config/pricing` on boot / cart entry.
  2. Successful response is cached in `sessionStorage`.
  3. If backend is temporarily unreachable, frontend displays cached configuration.
  4. If `sessionStorage` is empty, frontend displays clearly identified static fallback estimates.
  5. The backend independently calculates and enforces totals on order creation.

### 4.4 Webhook Pipeline (Razorpay)
* **Proposal:** Webhooks are mounted to dedicated routes before any body parsing:
  - Route: `POST /api/razorpay-webhook` reads raw body string once via `c.req.text()`.
  - Verify HMAC-SHA256 signature using `crypto.timingSafeEqual`.
  - On valid signature, parse JSON and process event.
  - Return `200 OK` promptly to prevent webhook delivery retries; failure to verify signature returns `400 Bad Request`.
  - Shiprocket is not integrated and is out of scope; no Shiprocket webhook is designed here.

### 4.5 Docker Operational Standards
* **Configuration:** Backend binds to `0.0.0.0` listening on `process.env.PORT || 3000`.
* **Probes Specification:**
  - **Liveness (`GET /healthz`):** Indicates whether the HTTP process is running. If this fails, the container orchestrator restarts the container.
  - **Readiness (`GET /readyz`):** Indicates whether the instance is ready to receive traffic (e.g., verifying basic runtime health). Failure removes the instance from traffic routing but does **not** trigger a restart of a healthy process.
* **Process Lifecycle:** Traps `SIGTERM` and `SIGINT` for graceful socket draining. Utilizes `tini` as PID 1 to ensure standard signal forwarding.
* **Container Hardening:** Multi-stage build (`builder` -> `runner`), unprivileged user (`USER node`, UID 1000), `.dockerignore` excluding `.git`, `node_modules`, and test files. Zero persistent local disk writes (ephemeral container filesystem).

---

## 5. Deferred Scope (Intentionally Excluded from Initial Migration)

The following items are explicitly deferred to subsequent phases to maintain a focused migration boundary:

1. **Cart Reminder Scheduling Migration:**
   - No replacement cron scheduler, external cron service, or background worker container will be implemented during this migration.
   - The scheduling mechanism of `/api/cron-cart-reminders` remains deferred.
   - PostgreSQL advisory locks or new database functions for cron concurrency are excluded from this phase.
   - Unsubscribe URL handling will not be redesigned at this time. Previously generated links may break (see decision 12).
   - **Production Cutover Guard:** During cutover, the cron entry in `vercel.json` (`schedule: "30 4 * * *"`) must be removed or disabled to prevent Vercel Cron from continually calling a deleted endpoint.
2. **Hosting Provider Selection:**
   - Final evaluation and binding to a specific cloud platform (Cloud Run, ECS, Fly, Render, VPS) is deferred. The container must run anywhere Docker runs.
3. **Direct Database Drivers / Connection Pooling:**
   - No direct PostgreSQL drivers (`pg`, `prisma`, `drizzle`) or connection poolers (Supavisor) will be introduced.
4. **API Versioning Prefixing:**
   - Full URL prefix restructuring (e.g., `/api/v1/*`) is deferred to preserve 1:1 parity with existing endpoint paths.

---

## 6. Open Questions (Requiring Future Clarification)

1. **Exact Vercel Preview Hostname Scheme:**
   - The exact regex for project-specific preview URLs must be cross-referenced with the team's active Vercel project configuration (`<project>-git-<branch>-<team>.vercel.app` vs `<project>-<hash>-<team>.vercel.app`).
2. **Production promotion trigger:** merge to main vs manual approval (must promote the tested digest).
3. **Production Domain & Staging DNS:**
   - Target domain names for the backend (e.g., `api.shreemlifestyle.com` and `staging-api.shreemlifestyle.com`) require DNS provisioning and TLS certificate management upon hosting provider selection.

---

## 7. Tests and Migrations: Verified Findings and Open Items

- Decision 13 records the agreed split.
- Verified: 16 test files import from `api/`. 9 of them also depend on `src/`, `shared/` or file reads of `src` and `supabase/migrations`. The other 7 depend only on `api/`. See design_draft.md, Test and Migration Split, for the per-file classification.
- Open: database schema ownership and the migration execution workflow.
