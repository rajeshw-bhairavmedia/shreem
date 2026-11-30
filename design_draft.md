# Design: Standalone Containerized Hono Backend for Shreem Lifestyle

* **Author:** adityadmore2000
* **Date:** 2026-11-30
* **Status:** Final
* **Source:** [concepts_brief.md](./concepts_brief.md)

Labels: **[Agreed]** explicitly decided. **[Verified]** confirmed by reading the code. **[Proposal]** recommended, not final. **[Open]** decision pending. **[Deferred]** intentionally postponed to a later phase, not rejected.

---

## The Problem

The backend is a set of serverless handlers in `api/*.ts`, deployed with the frontend on Vercel.

1. **One repo, one deploy.** Backend changes ship only through the frontend's Vercel deployment.
2. **No portable artifact.** The handlers use standard Web `Request`/`Response` and `node:crypto`, so the code could run elsewhere. But the deployment, routing and cron entry in `vercel.json` assume Vercel. Nothing exists to run, test or promote outside it.
3. **Pricing rules shared by import.** Shipping threshold, fee, max quantity and GST rates live in `shared/store.ts`, which frontend and backend both import. Nothing makes the backend the authority the frontend reads.
4. **No tested-build promotion.** No way to test one build in staging and ship that same build to production.

## Overview

Move the backend into a new GitHub repo, `shreem-backend`: a [Hono](https://hono.dev/) app in TypeScript, a modular monolith, packaged as a Dockerized, portable OCI container. The frontend stays in `shreem` on Vercel. The two are deployed separately.

The frontend calls the backend directly over HTTPS through `VITE_API_BASE_URL`, with `Authorization: Bearer <Supabase access token>`. There is no Vercel API proxy or rewrite layer.

**In-scope integrations:** Supabase (database, auth, storage, through `@supabase/supabase-js` over HTTPS), Razorpay, Resend.
**Out of scope:** Shiprocket. It is not integrated yet and is excluded from this migration entirely.

Storefront catalog reads and customer profile/order reads stay browser-to-Supabase under RLS. They do not go through the backend.

## Goals

1. **Separate repo and deployment** **[Agreed]**.
2. **Portable container** **[Agreed]**. Requirements: configurable `PORT`, listens on `0.0.0.0`, health and readiness endpoints, graceful shutdown on `SIGTERM`/`SIGINT`, multi-stage build, non-root user, `.dockerignore`, runtime secrets injected at startup and never baked into the image, no persistent container-local storage, portable logging and error handling, and multi-architecture images for both `linux/amd64` and `linux/arm64` (required, not optional). Other specific choices (Node version, base image, `tini`, probe paths) are Proposals.
3. **API compatibility** **[Agreed]**: keep existing in-scope paths, methods, request formats and response shapes. No `/api/v1` prefix in this migration (deferred, see Non-Goals). The Razorpay webhook path stays `/api/razorpay-webhook`.
4. **Backend is the single source of truth for checkout pricing** **[Agreed]**.
5. **Direct calls through one frontend client** **[Agreed]**: `src/lib/api.ts`, base URL from `VITE_API_BASE_URL`, CORS preflight support through dynamic origin validation in Hono. The exact origin rules are Proposals (see CORS and Frontend Client).
6. **Digest-based image promotion** **[Agreed]**.
7. **Local development** **[Agreed]**: `docker compose up` starts the Vite and Hono dev servers, both with hot reload, in separate repos, against cloud Supabase. No local database container. The Compose configuration lives in an external local workspace outside both repositories, not coupled to either in version control **[Agreed]**. Only the exact folder path is Open.

## Non-Goals

1. Replacement scheduler, worker, external scheduler, advisory locks or new database functions for cart reminders **[Agreed]**.
2. Choosing a hosting provider **[Agreed]**.
3. Direct PostgreSQL drivers, ORMs or connection poolers **[Agreed]**.
4. Microservices, Vercel rewrites or proxy **[Agreed]**.
5. Moving catalog or customer reads behind the backend **[Agreed]**.
6. Shiprocket in any form **[Agreed]**.
7. Redesigning unsubscribe URLs **[Agreed]**.
8. Changing existing endpoint behaviour. Audit findings below are recommendations only.
9. `/api/v1` URL prefix restructuring **[Deferred]**: postponed to a later phase to keep 1:1 parity with existing paths. Not rejected.

---

## Existing API Inventory **[Verified]**

`api/` has 13 route files. Only these existing endpoints are in migration scope. The new pricing endpoint is listed separately below.

| File | Methods exported | Called by frontend with | Group |
| --- | --- | --- | --- |
| `admin-colors` | GET, POST, PATCH, DELETE | GET, POST, PATCH, DELETE | Frontend |
| `admin-sizes` | GET, POST, PATCH, DELETE | GET, POST, PATCH, DELETE | Frontend |
| `admin-variants` | GET, POST, PATCH, DELETE | GET, POST, PATCH, DELETE | Frontend |
| `admin-inventory` | GET, PUT, PATCH, POST | GET (`?summary=true`), PATCH | Frontend |
| `admin-refund` | POST | POST | Frontend |
| `send-otp` | POST | POST | Frontend |
| `submit-review` | POST | POST | Frontend |
| `cart-reminder` | GET, POST | GET (`restore`, `unsubscribe` via email link), POST | Frontend |
| `apply-coupon` | POST | POST | Frontend |
| `create-order` | POST | POST | Frontend |
| `verify-payment` | POST | POST | Frontend |
| `razorpay-webhook` | POST | Razorpay servers | Webhook |
| `cron-cart-reminders` | GET (`Bearer CRON_SECRET`) | Vercel Cron | Scheduled |

The 11 frontend endpoints are not the whole API: the webhook and cron endpoints are consumed by other systems.

**[Open, implementation task]** Request and response shapes have not been captured per endpoint. Before migration, the backend repo records path, method, request body or query, and response shape for all 13 files. That table is the compatibility contract.

### PUT/PATCH discrepancy **[Verified]**

1. **Frontend** (`src/admin/adminApi.ts`): colors, sizes, variants and inventory updates all send `PATCH`. No call uses `PUT`.
2. **Backend**: colors, sizes and variants export `PATCH` only. `admin-inventory` exports both `PUT` and `PATCH`, mapped to the same handler (`handleUpdateInventory`).
3. **Contracts:** the exact request and response bodies are still to be captured (see the task above).
4. **Cause:** there is no mismatch between frontend and backend. `PUT` on inventory is an unused alias.
5. **Recommendation [Proposal]:** keep `PATCH` for colors, sizes, variants and inventory, because these are partial updates by id. Keep the inventory `PUT` alias as is in this migration, since removing it changes a contract. Decide on its removal separately after confirming no other client uses it. No standardizing to PUT.

### New endpoint: `GET /api/config/pricing` **[Agreed]**, values **[Verified]**, exact payload shape **[Proposal]**

New, not part of the existing inventory. Values come from `shared/store.ts`. The endpoint, its path and its source of values are agreed. The exact JSON shape of the payload, in particular `gstRates`, is a Proposal. The brief proposes an array of `{ threshold, rate }` entries (`2500` -> 5, `null` -> 18). The table below lists the values, not the final shape:

| Field | Current value | Source |
| --- | --- | --- |
| `freeShippingAbove` | 999 | `FREE_SHIPPING_ABOVE`; shipping is 0 when the post-discount subtotal is 0 or at least this |
| `shippingFee` | 99 | `SHIPPING_FEE` |
| `maxQuantityPerItem` | 10 | `MAX_QUANTITY_PER_ITEM` |
| `gstRates` | 5% for unit price up to 2500, 18% above | `gstRateFor(unitPrice)`; the rate depends on price per piece and is used for the invoice, since site prices include GST |

Cart-reminder settings are not included. The code marks the shipping fee and GST rates "TODO: confirm" (with the business and the accountant). These are existing values, not newly invented ones, but the business has not confirmed them.

---

## Pricing Authority **[Agreed]**

* The backend reads product and variant prices from the database (today `priceCart` in `api/_lib/cart.ts`). It ignores any price, discount or total from the frontend.
* The backend calculates subtotal, coupon discount, shipping and final amount in `create-order` and `apply-coupon`. GST rates feed the invoice and are exposed through the config endpoint.
* **Frontend display fallback:** (1) fetch from the backend, (2) cache the last success in `sessionStorage`, (3) use the cache if the backend is unavailable, (4) with no cache, use clearly labelled fallback values for display only, (5) frontend values never become checkout authority.

## Authentication, Authorization and Ownership Audit

Identity comes from `auth.getUser(token)` on the Bearer token. `adminDb()` (service role, bypasses RLS) is used by every handler. So each handler's own checks are the only protection.

| Endpoint | Auth | Role check | Ownership check | Observed behaviour |
| --- | --- | --- | --- | --- |
| `admin-*` (5 files) | Required | `requireAdmin`: row in `admins` (schema: `user_id uuid pk -> auth.users`, `created_at`; RLS on, no policies) | n/a | **[Verified]** applied to reads and writes. `admin-refund` also checks refundable balance and reserves the amount atomically |
| `create-order` | `requireCustomer` (confirmed email) | Customer | Order is created for the token's `user_id`; email taken from the token, not the body | **[Verified]** |
| `submit-review` | `requireCustomer` | Customer | Needs a paid order for the product, matched by `user_id` or verified email | **[Verified]** |
| `verify-payment` | **None** | None | **None** | See below |
| `apply-coupon` | None | None | n/a | **[Verified]** public; recomputes from the database |
| `send-otp` | None | None | n/a | **[Verified]** public; rate limits per email and per IP |
| `cart-reminder` POST/GET | None | None | Knowledge of the cart UUID acts as the key | **[Verified]** public |
| `razorpay-webhook` | HMAC signature on the raw body | n/a | n/a | **[Verified]** invalid signature returns 400; event handling goes through the idempotent `mark_order_paid` RPC |
| `cron-cart-reminders` | `Bearer CRON_SECRET` | n/a | n/a | **[Verified]** |

### `verify-payment`

* **Existing behaviour [Verified]:** requires `razorpay_order_id`, `razorpay_payment_id` and `razorpay_signature`. It validates the HMAC-SHA256 of `order_id|payment_id` with `RAZORPAY_KEY_SECRET` (constant-time compare). It then calls `finalizePayment`, which is idempotent through `mark_order_paid`. It does not call `requireCustomer`. It does not check that the order belongs to the caller. It returns `orderNumber`, `total` and the order's `customer_email`.
* **Potential vulnerability:** anyone holding a valid signed triple can read the order's email and total. A valid triple is only produced by Razorpay Checkout for the payer, so the attack surface is small (a leaked or logged triple). The webhook already finalizes the same payments, so there is no extra risk of marking an order paid.
* **Recommendation [Proposal], not applied:** require `requireCustomer` and confirm `order.user_id` equals the caller. `create-order` already requires a signed-in customer, so this does not break guest checkout. This changes behaviour and needs a decision before it is made.

### Other findings, recommendations only

1. **Public endpoints use the service role.** `send-otp`, `apply-coupon` and `cart-reminder` need only narrow database access. Recommend a later audit of which calls could use a restricted role. Not part of this migration.
2. **Client IP for `send-otp` rate limits** comes from `x-forwarded-for` / `x-real-ip`. Behind an unspecified host, this header may be spoofable or absent. Verify trusted-proxy behaviour once a host is chosen.
3. **`cart-reminder?action=unsubscribe`** changes state on a GET link. This is intentional for email links, and the design preserves it. Mail scanners may trigger it. The unsubscribe URL is not being redesigned.

---

## Cart Reminders **[Agreed]**

| Endpoint | Purpose | Migration |
| --- | --- | --- |
| `POST /api/cart-reminder` | Save the cart | Migrates with parity |
| `GET /api/cart-reminder?action=restore&id=` | Restore the saved cart | Migrates with parity |
| `GET /api/cart-reminder?action=unsubscribe&id=` | Add the email to `email_optouts` | Migrates with parity |
| `GET /api/cron-cart-reminders` | Scheduled sender of reminder emails | Scheduling **deferred** |

* At production cutover, remove or disable the Vercel cron entry (`30 4 * * *`) in `vercel.json`.
* Automated reminder emails are paused from cutover until scheduling is migrated in a later phase.
* **[Open]** Keep the `cron-cart-reminders` handler as unscheduled code, or leave it behind.

## Razorpay Webhook **[Agreed]**

Preserve the path `/api/razorpay-webhook`, raw-body reading once (no body-parsing middleware before it), HMAC-SHA256 verification with `timingSafeEqual`, and idempotent event handling through `mark_order_paid` and `set_refund_status`. **[Verified]** The current code already works this way.

## CI/CD: Digest-Based Promotion **[Agreed]**

1. A push to backend `dev` triggers build and test.
2. Build the Docker image once.
3. Push to GHCR with an immutable `sha-<commit>` tag.
4. Record the image digest.
5. Deploy that digest to staging.
6. Test the staging deployment.
7. After production approval, promote the same digest to production.
8. Never rebuild for production, and never identify the artifact by a mutable tag alone.

`dev` maps to staging and `main` to production. Frontend Vercel deployments stay independent. **[Open]** Production trigger: merge to `main` or manual approval. Either must promote the tested digest, not run a new build. GHCR is preferred but not final **[Open]**.

## CORS and Frontend Client

* **[Agreed]** Direct HTTPS calls from the browser, with CORS preflight support through dynamic origin validation in Hono. No arbitrary `*.vercel.app` wildcard. Bearer tokens carry Supabase access tokens.
* **[Proposal]** Exact origin rules: the production frontend domain, the approved staging domain, the project's real Vercel preview hostname pattern and `http://localhost:5173`. Allowed headers `Content-Type` and `Authorization`.
* **[Verified]** The backend auth code reads only the `Authorization` header.
* **[Agreed]** Confirmed by the author: the frontend does not use cookies. No cookies or session affinity are used for backend authentication. CORS credentials stay disabled (`credentials: false` or omitted).
* **[Open]** Vercel preview hostname regex, to be taken from the real project settings.

## Proposals

* Node.js version and Docker base image, chosen after checking the version used today.
* `tini` as PID 1.
* Multi-architecture builds are **[Agreed]** as a requirement, not a proposal: CI builds both `linux/amd64` and `linux/arm64`. Neither is optional, whatever the deployment host.
* Probe paths (`/healthz`, `/readyz` are placeholders) and what readiness checks.
* `Access-Control-Max-Age: 86400`.
* Exact CORS origin rules and the `gstRates` payload shape (see CORS and Frontend Client, and the pricing endpoint section).

## Open Decisions

1. Hosting provider.
2. Backend domains and DNS.
3. Final container registry.
4. Production promotion trigger.
5. Keep the cron handler as unscheduled code.
6. Exact folder path of the external Compose workspace. That Compose lives outside both repositories is Agreed.
7. Runtime image and health/readiness details.
8. Vercel preview regex.
9. Per-endpoint request/response contract table.
10. Whether to apply the `verify-payment` ownership recommendation.
11. Length of the stable period after cutover, before `api/` is deleted from the frontend repo.
12. Unsubscribe compliance sign-off: confirm with whoever owns compliance before cutover that the broken old links are acceptable.
13. Database schema and migration ownership: who owns the schema and who runs migrations.
14. Whether invoices store the GST rate per order (today, changing a rate changes how old invoices render).
15. Business and accountant confirmation of the shipping fee and GST rates, which the code marks "TODO: confirm".

---

## Technical Plan

### Decisions taken (author)

| Decision | Choice |
| --- | --- |
| `shared/store.ts` after the split | **Split by purpose [Agreed].** The frontend keeps only types and non-pricing constants (`INDIAN_STATES`) in its own copy. All pricing logic and values (`shippingFor`, `gstRateFor`, thresholds, max quantity) move to the backend and reach the frontend through `GET /api/config/pricing`. The frontend keeps a small static fallback table for display only. |
| Porting the handlers | **Mount as-is, refactor per module later [Agreed].** Phase A ports every handler unchanged behind an adapter, and cutover follows Phase B. Later, after the initial adapter-based migration, each module is moved to Hono idioms in its own change, behind contract tests. |
| Unsubscribe links in emails already sent | **Accept breakage [Agreed].** Old links point at the frontend host (`SITE_URL/api/cart-reminder?action=unsubscribe`) and return 404 after cutover. See the risk below. |

**Risks accepted with these decisions**

* **Type drift.** Frontend and backend type copies can diverge, and nothing checks them against each other. Mitigation: the contract table (response shapes for all 13 files) is the reference both sides are checked against.
* **Client-side pricing rewrite.** The frontend calls `shippingFor` and `gstRateFor` directly today. Cart display must be rewritten to use the config values and the fallback table. A stale fallback can make the displayed estimate differ from the backend's total.
* **Two code styles.** Until the per-module refactor is done, adapter-mounted handlers and Hono-style handlers coexist. **[Agreed]** The later refactor is tracked as technical debt, to be addressed after the initial adapter-based migration.
* **Unsubscribe.** Recipients of reminder emails sent before cutover cannot use the link. Reminders are paused after cutover, so the affected set is fixed: emails sent before cutover. Marketing-email rules may require an opt-out that works. **[Open]** Confirm with whoever owns compliance before cutover.

### Components

```
Browser (Vite SPA, Vercel)
  |-- Supabase anon key, RLS: catalog, own profile, own orders
  |-- /api/* + Bearer JWT, including GET /api/config/pricing (new)
          |
          v
  shreem-backend (Hono, Docker)
     |-- CORS middleware (origin check function)
     |-- probes (placeholder names /healthz, /readyz)
     |-- adapter: mounts each api/*.ts export on its route
     |-- POST /api/razorpay-webhook (raw body, before any parsing)
     |-- modules (folders): admin, checkout, reviews, cart, auth, config
     |-- Supabase (service role, HTTPS PostgREST + auth.getUser)
     |-- Razorpay API, Resend API

Razorpay servers --- webhook ---> /api/razorpay-webhook
```

**Backend repo layout [Proposal]**

* `src/server.ts`: starts the HTTP server, reads `PORT`, handles `SIGTERM`/`SIGINT`.
* `src/app.ts`: builds the Hono app: CORS, probes, module routes, adapter.
* `src/adapter.ts`: turns a module that exports `GET`/`POST`/`PATCH`/`PUT`/`DELETE` Web handlers into Hono routes, passing `c.req.raw`.
* `src/modules/<name>/`: the existing `api/*.ts` files and the `_lib` helpers each uses, grouped by module. Paths served stay exactly the old paths.
* `src/modules/config/` and `src/config/pricing.ts`: pricing values and `GET /api/config/pricing`.
* `tests/`: existing tests that cover API behaviour move with the code, plus the contract tests.
* `Dockerfile`, `.dockerignore`, `.env.example`, `.github/workflows/`.

### Changes to existing behaviour (the only ones)

1. **Base URL for the unsubscribe link in emails.** The unsubscribe link must point at the backend, not `SITE_URL`. Add a new variable (for example `API_PUBLIC_URL`) used only for that link. `SITE_URL` stays for the restore link and images, which point at the frontend. This applies to `cron-cart-reminders` when it is run again.
2. **Frontend calls.** `fetch('/api/...')` and the `authPost`/`postJson` helpers move to `src/lib/api.ts`, which prefixes `VITE_API_BASE_URL`. Request bodies do not change.
3. **CORS.** New: preflight handling, which the same-origin setup did not need.
4. **Config endpoint.** New: `GET /api/config/pricing`.

All other behaviour, including the audit findings, stays unchanged in this phase.

### Data flows

**Checkout**

1. Browser fetches `/api/config/pricing` (cached in `sessionStorage`) for display.
2. `POST /api/apply-coupon` recomputes totals from database prices.
3. `POST /api/create-order` with Bearer token: `requireCustomer`, prices from the database, creates the Razorpay order, returns the amount.
4. Razorpay Checkout runs in the browser.
5. `POST /api/verify-payment`: signature check, then `mark_order_paid`.
6. Separately, the Razorpay webhook calls `mark_order_paid`. It is idempotent, so the order is finalized once.

**Cutover [Proposal]**

1. Deploy the backend to staging. Run the contract tests against it.
2. Point a frontend preview at the staging backend and run a test payment in Razorpay test mode.
3. Deploy the backend to production. Set `VITE_API_BASE_URL` in Vercel production. Update the Razorpay webhook URL to the backend (path unchanged).
4. Deploy the frontend, and disable the `crons` entry in the same release.
5. After a stable period, delete `api/` from the frontend repo. Until then, rollback means redeploying the previous frontend with its Vercel functions. **[Open]** Length of the stable period.

### Environment variables

* **Backend:** `PORT`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_API_BASE` (optional), `RESEND_API_KEY`, `ORDER_EMAIL_FROM`, `ORDER_NOTIFY_EMAIL`, `SITE_URL`, `CRON_SECRET`, plus the new `API_PUBLIC_URL` and an allowed-origins list. **[Verified]** against `.env.example`, except the two new ones. Secrets are injected at runtime.
* **Frontend:** new `VITE_API_BASE_URL`, existing `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_FORMSPREE_ID`. The service-role and Razorpay secrets are removed from Vercel after cutover.

---

## Alternatives Considered

Rationales come from the concepts brief and the author's decisions during drafting. Where the brief states no reason, the reason below is the one given in the review sessions.

| # | Alternative | Outcome | Reason |
| --- | --- | --- | --- |
| 1 | Vercel rewrites or a reverse proxy in front of the backend | Rejected by author | Keeps the backend tied to Vercel's edge, which this migration is meant to remove. Browsers call the backend directly over HTTPS. This requires CORS and a central API client. |
| 2 | Microservices instead of a modular monolith | Rejected by author | One small deployable matches the current code size. Splitting adds network calls, deployment units and failure modes. Modules inside one app keep the option open. |
| 3 | Direct Postgres drivers, ORMs or connection poolers (`pg`, `prisma`, `drizzle`, Supavisor) | Rejected by author | The code already uses `@supabase/supabase-js` over HTTPS. Handlers and the `mark_order_paid` and `set_refund_status` RPCs work as they are. A new driver changes the data layer and adds connection management to a stateless container, with no goal that needs it. |
| 4 | A local database container in Docker Compose | Rejected by author | Supabase cloud stays the database. A local copy would need the schema, migrations, auth and storage replicated, and it would behave differently from production. |
| 5 | Rewrite handlers into Hono idioms (middleware, validation) during the migration | Rejected by author | Highest regression risk on payment, refund and inventory paths. It can change contracts and conflicts with the API compatibility goal. Done later, per module, behind contract tests. |
| 6a | A private shared npm package for `shared/store.ts` | Rejected by author | Needs a publish pipeline, registry tokens in Vercel and Docker builds, and version upgrades in both repos. A version mismatch between deployed frontend and backend would still be possible. |
| 6b | Two full copies of `shared/store.ts`, including pricing logic | Rejected by author | Pricing rules would exist in two places and drift. The backend must be the only pricing authority. |
| 7a | Temporary Vercel redirect from `/api/cart-reminder` to the backend, to keep old unsubscribe links working | Rejected by author | Keeps a Vercel config dependency and needs the backend URL fixed in `vercel.json`, before the hosting provider is chosen. The cost is that old unsubscribe links break (accepted risk, see Technical Plan). |
| 7b | A frontend unsubscribe page | Rejected by author | Does not fix old links without a redirect. More work with the same result for already-sent emails. |
| 8 | A replacement scheduler, worker or advisory locks for cart reminders | Deferred by author | Out of scope for this phase, to keep the migration boundary small. Automated reminders pause from cutover. Not a rejection of the idea. |
| 9 | Rebuild the image for production | Rejected by author | The tested artifact must be the one deployed. Production promotes the staging image digest without rebuilding. |
| 10 | Allow any `*.vercel.app` origin in CORS | Rejected by author | Any Vercel user could call the backend from a browser. Only the project's own preview hostnames (pattern still open), the staging and production domains and `localhost:5173` are allowed. |

---

## Test and Migration Split

### Decisions **[Agreed]**

* `supabase/` (migrations) stays in the `shreem` frontend repo for now.
* Backend API-logic tests move to `shreem-backend`. Frontend tests and migration-SQL tests stay in `shreem`.
* No migration SQL or frontend helper is copied into the backend repo to make a test pass.
* **[Open]** Who owns the database schema and who runs migrations. This design does not decide it.

### Investigation of the 16 test files that import from `api/` **[Verified by reading imports and file reads]**

Correction: the earlier gate said 11 of the 16 also depend on `supabase/migrations`, `src/` or `shared/`. Reading the files shows **9**. Seven import the frontend mapper `src/lib/supabase.ts` (and some `src/lib/cart-migration.ts`, `src/types.ts`), one imports only a type from `shared/store.ts`, and one reads source and SQL files from disk. Nine of 16 still need separation work. The other 7 have no such dependency.

| Test file | What it validates | Non-`api/` dependency | Disposition |
| --- | --- | --- | --- |
| `admin-inventory-api` | Inventory handlers | none | **Move whole** to backend |
| `admin-variants` | Variant create handler | none | **Move whole** |
| `master-data-validation` | Colors and sizes validation helpers | none | **Move whole** |
| `phase10-concurrency-and-race-conditions` | `finalizePayment`, `cancelOrder` under races | none | **Move whole** |
| `sku-normalization` | SKU helpers | none | **Move whole** |
| `sku` | SKU helpers | none | **Move whole** |
| `variant-inventory-service` | Inventory service | none | **Move whole** |
| `checkout-order-lifecycle-phase7` | Order create, pay, cancel; variant delete | Type-only import of `Order` from `shared/store` | **Move whole.** The backend's own type copy (see Technical Plan) replaces the import |
| `master-data-api` | Colors/sizes API handlers, plus the `toColor`/`toSize` frontend mapping test (lines ~377-407) | `src/lib/supabase` | **Split.** Handler tests to backend. The `toColor`/`toSize` test to frontend |
| `relational-variants-api` | Variants API handlers, plus the `toVariant` mapping test (lines ~555-593) | `src/lib/supabase` | **Split** the same way |
| `product-code` | `formatProductCode` backend helper, plus `toProduct` mapping (lines ~149-207) | `src/lib/supabase` | **Split.** Helper tests to backend. `toProduct` tests to frontend |
| `storefront-cart-migration-phase6` | Three groups: `toProduct` and variant selection (frontend), `migrateCartLines` (frontend), `parseItems`/`priceCart` (backend) | `src/lib/supabase`, `src/lib/cart-migration`, `src/types` | **Split in three groups.** The "Backend Cart Validation" group (line ~385 on) goes to backend. The rest to frontend |
| `retire-legacy-columns-phase9` | `toProduct` mapping (frontend), `priceCart` (backend), and a scan of `src`, `api` and `supabase/migrations` for writes to `products.stock` | `src/lib/supabase`, file scan | **Split.** Mapping tests to frontend. `priceCart` tests to backend. The scan is **not cleanly separable**, see below |
| `phase10-e2e-lifecycle` | Full lifecycle using backend helpers, with one `toProduct` call (line ~301) | `src/lib/supabase`, type from `shared/store` | **Mostly backend.** Move it. Take the single `toProduct` assertion out to frontend. If later steps use the `toProduct` result, replace it in the backend with a local fixture instead of importing frontend code |
| `phase10-acceptance-criteria` | Checks over all migration SQL, over admin page source (`src/admin/ProductsPage.tsx`, `ProductFormPage.tsx`), plus `formatProductCode`, `constructSku` and `toProduct` | Reads `supabase/migrations`, `src/admin/*`; `src/lib/supabase` | **Split.** SQL and page-source checks and `toProduct` to frontend. `formatProductCode`/`constructSku` checks to backend |
| `dashboard-dependencies-phase8` | `handleGetInventory`, plus checks on `ProductFormPage` source, a migration file and `adminApi.ts` source | Reads `src/admin/*`, `src/admin/adminApi.ts`, `supabase/migrations` | **Split.** `handleGetInventory` tests to backend. The three file-content checks to frontend |

### Tests that cannot be cleanly separated

1. **`retire-legacy-columns-phase9`, products.stock scan.** One test walks `src`, `api` and `supabase/migrations` to prove nothing writes `products.stock`. After the split, no single repo contains all three trees. Recommendation: run the scan twice, in the frontend over `src` and `supabase/migrations`, and in the backend over its own `src`. The combined guarantee holds, but no single test enforces it, so a future new repo would need its own scan. Recorded as a known weakening.
2. **Source-text assertions** in `dashboard-dependencies-phase8` and `phase10-acceptance-criteria` check frontend source files by reading text. They stay in the frontend by nature. They never validated backend behaviour.
3. **`phase10-e2e-lifecycle`** may chain frontend mapper output into later steps (to confirm by reading lines 290-330 at implementation time). If so, the backend copy uses a fixture, and the cross-boundary check (database row to UI model) lives only in the frontend mapper test.

### Preserving equivalent coverage

* **Before moving anything**, record the test count and test names per file for all 16 files (`node --test` list output). After the split, the union of names across both repos must equal the recorded list, plus any newly added tests. This check is manual and written down in the migration PR, because the two repos cannot run the same suite.
* **Migration SQL tests** (`*-migration.test.ts`, `phase10-database-integrity`) are not among the 16. They read only SQL and stay in `shreem` unchanged.
* **Test infrastructure.** `tests/register.mjs` and `tests/loader.mjs` (maps `.js` imports to `.ts`) are copied to the backend repo. The test command is the same `node --test` invocation.
* **Cutover gate.** The old `api/` directory and its tests stay in the frontend repo until the stable period ends. Both copies must pass during that period. Delete the old tests with `api/`.

---

## Detailed Implementation

No code is written in this document. Work happens in three repos or folders: `shreem-backend` (new), `shreem` (existing frontend), and a local workspace folder holding the Compose file. Phases run in order. Phase C only starts after the stable period (Open) that follows cutover.

**Defaults chosen so the plan is actionable. All are Proposals, confirm during Phase A:**

* Node.js 24 (local development uses v24.18.1), pinned in `.node-version` and the Docker base image.
* HTTP server: `@hono/node-server`. Development: `tsx watch`. Production: `tsc` to `dist/`, run with `node`.
* Image: `node:24-slim` pinned by digest, `tini` installed from the distribution package, `USER node`, `NODE_ENV=production`.
* Probes: `GET /healthz` (always 200 while the process runs) and `GET /readyz` (200 normally, 503 after `SIGTERM` starts draining). Neither calls Supabase.
* Platforms **[Agreed]**: `linux/amd64` and `linux/arm64` both build in CI. Both are required.

### Phase A: Build `shreem-backend`

All files below are **new** in the `shreem-backend` repo.

**Tooling and container**

| File | What and why |
| --- | --- |
| `package.json` | Dependencies `hono`, `@hono/node-server`, `@supabase/supabase-js`; dev dependencies `typescript`, `tsx`, `@types/node`. Scripts `dev`, `build`, `start`, `test` (same `node --test` command as today). |
| `package-lock.json` | Lock for reproducible installs in CI and Docker. |
| `tsconfig.json` | Strict, ES2022, NodeNext modules, `outDir: dist`. Source keeps the existing `.js` import suffixes. |
| `.node-version` | Pins Node 24 for local and CI. |
| `.gitignore` | `node_modules`, `dist`, `.env*` except `.env.example`. |
| `.dockerignore` | Excludes `.git`, `node_modules`, `dist`, `tests`, `.env*`, `docs`, `.github`. |
| `Dockerfile` | Multi-stage: `deps`, `builder` (build), `runner` (production dependencies and `dist` only), plus a `dev` target used by Compose. Runs `tini` then `node dist/server.js` as `node`. Takes no secrets at build time. |
| `.env.example` | Every backend variable from "Environment variables" above, with `ALLOWED_ORIGINS` and `ALLOWED_ORIGIN_REGEX`. |
| `README.md` | How to run, test, build, and the variable list. |
| `AGENTS.md` | Agent context: the Agreed decisions, the labels, "do not change endpoint contracts", and the audit findings that must not be silently changed. |

**Application code**

| File | What and why |
| --- | --- |
| `src/server.ts` | Reads `PORT` (default 3000), binds `0.0.0.0`, handles `SIGTERM`/`SIGINT`: flips readiness to 503, stops accepting connections, waits for in-flight requests up to a timeout, then exits. |
| `src/app.ts` | Builds the Hono app and registers, in order: the webhook route (before any body-reading middleware), CORS, probes, module routes, a JSON 404 and the error handler. |
| `src/cors.ts` | CORS middleware with an origin check function. Allows origins listed in `ALLOWED_ORIGINS`, matches `ALLOWED_ORIGIN_REGEX`, and allows `http://localhost:5173` only when not in production. Allowed headers `Content-Type`, `Authorization`; `Max-Age` 86400; no credentials. Never `*`. |
| `src/health.ts` | `/healthz` and `/readyz`, plus the draining flag used by `server.ts`. |
| `src/adapter.ts` | Takes a module's exported `GET`/`POST`/`PATCH`/`PUT`/`DELETE` functions and registers each as a Hono route, passing `c.req.raw` and returning the `Response` unchanged. Unsupported methods return 405 like today's local dev plugin. |
| `src/routes.ts` | One table: path to module file, for all 13 files. Paths exactly equal the existing `/api/<name>` paths. |
| `src/modules/admin/` | Moved from `api/`: `admin-colors.ts`, `admin-sizes.ts`, `admin-variants.ts`, `admin-inventory.ts`, `admin-refund.ts`, plus helpers `master-data.ts`, `inventory.ts`, `product-code.ts`, `sku.ts`. |
| `src/modules/checkout/` | `create-order.ts`, `apply-coupon.ts`, `verify-payment.ts`, `razorpay-webhook.ts`, plus helpers `cart.ts`, `orders.ts`, `razorpay.ts`. |
| `src/modules/reviews/submit-review.ts` | Moved unchanged. |
| `src/modules/auth/send-otp.ts` | Moved unchanged. |
| `src/modules/cart/` | `cart-reminder.ts` (migrates), `cron-cart-reminders.ts` (kept unscheduled or dropped, per the Open question). The unsubscribe link base uses the new `API_PUBLIC_URL`. |
| `src/lib/http.ts`, `src/lib/supabase.ts`, `src/lib/auth.ts`, `src/lib/email.ts` | Moved unchanged from `api/_lib/`. Shared by several modules. |
| `src/shared/types.ts` | The types the backend needs, copied from `shared/store.ts` (`Order`, `OrderItem`, `Address`, `Coupon`, `AbandonedCart`, `SavedCartItem`, `ProductRow` and what they reference). Types only. |
| `src/config/pricing.ts` | `FREE_SHIPPING_ABOVE`, `SHIPPING_FEE`, `MAX_QUANTITY_PER_ITEM`, `shippingFor`, `discountFor`, `gstRateFor`, and the cart-reminder constants, moved from `shared/store.ts`. Values unchanged. |
| `src/modules/config/pricing.ts` | `GET /api/config/pricing`. Builds the payload from `src/config/pricing.ts`. Public, no auth. Sends a short `Cache-Control`. |

**Tests and docs in the backend repo**

| File | What and why |
| --- | --- |
| `tests/register.mjs`, `tests/loader.mjs` | Copied from `shreem`, so the existing `.js` to `.ts` import mapping and test command work. |
| The 8 whole-move tests and the backend parts of the 8 split tests | See "Test and Migration Split". Imports change from `../api/...` to `../src/...`. |
| `tests/cors.test.ts` | Allowed and rejected origins, preflight response, no wildcard for `*.vercel.app`. |
| `tests/adapter.test.ts` | Methods map to routes, 405 on unsupported methods, query strings and bodies reach handlers intact. |
| `tests/webhook-raw-body.test.ts` | Valid signature accepted, tampered body rejected with 400, and the body is read once even with CORS registered. |
| `tests/pricing-config.test.ts` | Payload equals the current constants. Breaks if someone edits a value without noticing. |
| `tests/health.test.ts` | `/healthz` and `/readyz`, and 503 on `/readyz` while draining. |
| `tests/contract.test.ts` | One case per row of `docs/api-contract.md`. Checks status, field names and types for each endpoint, with the database and Razorpay faked. |
| `docs/api-contract.md` | **Parity contract.** For each of the 13 files: path, methods, auth, request body or query, response shape, error codes. Written by reading the handlers and the frontend call sites, then reviewed. |

**CI**

| File | What and why |
| --- | --- |
| `.github/workflows/ci.yml` | On push to `dev`: install, test, build the multi-architecture image once, with both `linux/amd64` and `linux/arm64` required, push to GHCR as `sha-<commit>`, record the digest as a job output and as a file artifact, then call the staging deploy step. |
| `.github/workflows/promote.yml` | Takes a digest as input (from a `main` merge or a manual approval, per the Open trigger decision). Requires a protected GitHub Environment named `production` with approvers. Deploys that digest and never runs `docker build`. Fails if the digest does not exist in GHCR or was not deployed to staging. |

The deploy step in both workflows is a placeholder until a host is chosen **[Open]**. They deploy by digest (`ghcr.io/<owner>/shreem-backend@sha256:...`), never by tag.

### Phase B: Change `shreem` (frontend), keep `api/` in place

`api/` and `shared/store.ts` stay unchanged in this phase, so the old Vercel functions can serve as the rollback path.

| File | Change and why |
| --- | --- |
| `src/lib/api.ts` | **New.** Central client. Reads `VITE_API_BASE_URL`, exposes `apiGet`, `apiPost`, `apiPatch`, `apiDelete`, with optional Bearer token. Keeps the current error handling: reads `error` from the JSON body, falls back to the generic message. |
| `src/lib/pricing.ts` | **New.** Fetches `/api/config/pricing`, writes the last success to `sessionStorage`, returns the cache if the fetch fails, and returns the static fallback table (clearly marked `estimated`) if no cache exists. Exposes `usePricing()` and non-hook `shippingFor`/`gstRateFor` that take the config. |
| `src/vite-env.d.ts` | Add `readonly VITE_API_BASE_URL?: string`. |
| `src/context/AuthContext.tsx` | `authPost` uses `src/lib/api.ts` instead of a relative `fetch`. Still attaches the Supabase access token. |
| `src/pages/CheckoutPage.tsx` | Replace local `postJson` with the central client. Replace `shippingFor` import with the pricing config. Display uses the config; checkout amounts always come from the backend responses. |
| `src/components/CartDrawer.tsx` | `MAX_QUANTITY_PER_ITEM` and `shippingFor` come from the pricing config. |
| `src/pages/ProductPage.tsx` | `MAX_QUANTITY_PER_ITEM` comes from the pricing config. |
| `src/config/site.ts` | `freeShippingAbove` stops importing `FREE_SHIPPING_ABOVE`. Reads from the pricing config or the fallback table. |
| `src/admin/InvoicePage.tsx` | `gstRateFor` comes from the config. An invoice is a document, not a display estimate, so when there is neither a live nor a cached config it shows an error and no invoice. **[Open]** Whether invoices should store the GST rate per order. This design keeps today's behaviour, where changing a rate changes how old invoices render. |
| `src/admin/adminApi.ts` | All `fetch('/api/admin-*')` calls go through the central client. Methods unchanged (PATCH stays PATCH). |
| `src/admin/RefundPanel.tsx` | `POST /api/admin-refund` through the central client. |
| `src/components/LoginModal.tsx` | `POST /api/send-otp` through the central client. |
| `src/components/ProductReviews.tsx` | Uses `authPost` (already central after the `AuthContext` change). Verify only. |
| `src/pages/RestoreCartPage.tsx` | `GET /api/cart-reminder?action=restore&id=` through the central client. |
| `.env.example` | Add `VITE_API_BASE_URL`. Server-only secrets stay until Phase C. |
| `vercel.json` | At cutover: remove the `crons` entry. Keep the SPA rewrite that excludes `/api/`, so old `/api/*` links return 404 instead of the SPA page. |
| New frontend tests: `tests/supabase-mappers.test.ts` (the `toProduct`, `toColor`, `toSize`, `toVariant` mapping tests taken from the split files), `tests/cart-migration.test.ts` (the `migrateCartLines` and variant-selection groups), `tests/api-client.test.ts`, `tests/pricing-fallback.test.ts` | Receive the frontend halves of the split tests, plus tests for the new client and the fallback order (live, cache, static). |
| `tests/dashboard-dependencies-phase8.test.ts`, `tests/phase10-acceptance-criteria.test.ts`, `tests/retire-legacy-columns-phase9.test.ts`, `tests/storefront-cart-migration-phase6.test.ts`, `tests/product-code.test.ts`, `tests/master-data-api.test.ts`, `tests/relational-variants-api.test.ts`, `tests/phase10-e2e-lifecycle.test.ts` | Edited in Phase C, not B, to remove their `api/` imports once `api/` is deleted. Until then they keep passing as they are. |
| `README.md`, `AI_CONTEXT_HANDOFF.md`, `CLAUDE.md` | Update the architecture description, the run instructions (frontend only plus a backend URL) and remove claims that the API lives in this repo. |

### Phase C: Cleanup in `shreem` after the stable period

| File | Change and why |
| --- | --- |
| `api/` (all 13 route files and `_lib/`) | **Delete.** The backend repo owns them now. |
| `vite.config.ts` | Remove the `localApi` plugin and the `loadEnv` assignment into `process.env` that only fed `api/`. |
| `shared/store.ts` | Remove `SHIPPING_FEE`, `FREE_SHIPPING_ABOVE`, `MAX_QUANTITY_PER_ITEM`, `shippingFor`, `discountFor`, `gstRateFor`, `CART_REMINDER_*`. Keep types and `INDIAN_STATES`. |
| `tsconfig.json` | Drop `"api"` from `include`. |
| The 16 test files listed above | Delete the 8 whole-move files. Rewrite the 8 split files to keep only their frontend halves, then delete leftover `api/` imports. |
| `tests/register.mjs`, `tests/loader.mjs` | Keep, the remaining tests use them. |
| `.env.example` | Remove `SUPABASE_SERVICE_ROLE_KEY`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RESEND_API_KEY`, `ORDER_EMAIL_FROM`, `ORDER_NOTIFY_EMAIL`, `SITE_URL`, `CRON_SECRET`. |
| `package.json` | Update `test` globs if needed. No dependency removal required (`@supabase/supabase-js` is still used by the browser client). |
| `docs/docker/technical-details.md`, `docs/docker/implementation-prompt.md` | Remove the Shiprocket mentions (6 lines). Note: `.gitignore` excludes `docs`, so these changes are not tracked in git. |
| Vercel project settings (not a file) | Remove server-only secrets and the cron job from the Vercel dashboard. |
| `supabase/` (all files) | **No change.** Stays in `shreem` per the agreed decision. |

### Local workspace (Compose) **[Agreed]** outside both repos, **[Open]** exact folder path

Placed outside both repositories, in a folder next to both clones (default from the brief). Neither repo depends on it in version control. Only the exact folder path is Open.

| File | What and why |
| --- | --- |
| `workspace/docker-compose.yml` | Two services. `frontend`: Vite dev server on 5173, `shreem` mounted at `/app`, `node_modules` as a separate volume, `VITE_API_BASE_URL=http://localhost:3000`. `backend`: the `dev` target of the backend Dockerfile, `tsx watch`, `shreem-backend` mounted at `/app`, port 3000, `env_file` pointing at the backend's `.env`. No database service. |
| `workspace/Dockerfile.frontend-dev` | `shreem` has no Dockerfile today. A small dev-only image (Node 24, `npm ci`, `npm run dev -- --host 0.0.0.0`). Lives here so the frontend repo gets no Docker files. |
| `workspace/README.md` | One-command start (`docker compose up`), how to supply the two `.env` files, and the clone layout. |

### Verification before each phase ends

* **Phase A:** `npm test`, `npm run build`, build the image, run it locally with a fake `.env`, check `/healthz`, `/readyz`, send `SIGTERM` and confirm a clean exit, and a CORS preflight from `http://localhost:5173`.
* **Phase B:** build the frontend with `VITE_API_BASE_URL` set, run the full checkout in Razorpay test mode against the staging backend, check the pricing fallback by stopping the backend, and verify the admin pages (colors, sizes, variants, inventory, refund).
* **Cutover:** the webhook path receives a Razorpay test event, and one real order flows end to end.
* **Phase C:** both repos' test suites pass, and the recorded test-name list matches (see "Preserving equivalent coverage").
