# AI_CONTEXT_HANDOFF: Shreem Lifestyle

> **Architecture Update (Phase B — Standalone Backend Migration):**
> The backend API has moved to the sibling `shreem-backend` repository (standalone containerized Hono + Node 24 service). This `shreem` repository is now the frontend SPA + `supabase/migrations/`.
> - Browser API calls go directly over HTTPS through `src/lib/api.ts` using `VITE_API_BASE_URL` and `Authorization: Bearer <Supabase JWT>` (no Vercel API proxy/rewrites, no cookies).
> - Authoritative checkout pricing (`freeShippingAbove`, `shippingFee`, `maxQuantityPerItem`, `gstRates`) lives in `shreem-backend` (`GET /api/config/pricing`) and is consumed via `src/lib/pricing.ts` (`live` → `sessionStorage` cache → `estimated` display-only fallback; invoices require live or cached config).
> - Local full-stack development runs via `docker compose up` in the external `../shreem-workspace` folder.
> - Legacy `api/` and pricing constants in `shared/store.ts` remain in place during Phase B solely as the Vercel rollback path and will be removed in Phase C after the post-cutover stable period.

Technical handoff for AI coding assistants. Everything below was read from the repository as of the inspection (git HEAD `f69fc33`, working tree had only `.gitignore` modified and `CLAUDE.md` untracked). Line references are `file:line` and approximate to the nearest few lines where marked `~`.

**Status legend:** ✅ implemented and traced in code · 🟡 partial / has caveats · ❌ not implemented · ❓ cannot be verified from the repo (needs runtime or external config).

> No code was executed, no tests were run, and no live Supabase / Razorpay / Resend / Vercel environment was reachable. "Works" below means "the code path exists and reads as correct", not "was observed running".

---

## 1. Project overview and technology stack

Single-brand Indian ethnic-wear ecommerce site ("Shreem Lifestyle"): public storefront, Razorpay checkout (INR only), and a private `/admin` panel. One repo, one Vite SPA plus Vercel-style serverless functions plus a Supabase Postgres schema.

| Layer | Tech | Evidence |
|---|---|---|
| Frontend | React 19, React Router 7 (`BrowserRouter`), TypeScript (strict), Tailwind 3, GSAP (animations), lucide-react icons | `package.json`, `src/main.tsx`, `tailwind.config.js` |
| Build | Vite 8, `npm run build` = `tsc --noEmit && vite build` | `package.json:6-9` |
| Backend | Web-standard `export const GET/POST = handle(async (req: Request) => Response)` functions in `api/` (Vercel Functions style) | `api/*.ts`, `api/_lib/http.ts:14` |
| Database/Auth/Storage | Supabase (Postgres 17 locally, Auth email+password for admins, Storage bucket `product-images`) | `supabase/migrations/*`, `supabase/config.toml` |
| Payments | Razorpay (Orders API, Checkout JS, refunds API, webhooks) via raw `fetch`, no SDK | `api/_lib/razorpay.ts` |
| Email | Resend REST API via raw `fetch` | `api/_lib/email.ts:55` |
| Forms | Formspree (contact form + newsletter), optional | `src/lib/utils.ts:26-38` |
| Hosting (documented) | Vercel (site + functions + cron) | `README.md`, `vercel.json` |
| Hosting (also configured) | Apache `.htaccess` (Hostinger) and Netlify-style `_redirects` | `public/.htaccess`, `public/_redirects`, commit `f69fc33` ❓ see §14 |

No UI library, no state library (React Context only), no ORM, no test framework, no linter config, no CI.

---

## 2. Architecture and directory structure

```mermaid
flowchart LR
  subgraph Browser
    SPA["React SPA (src/)"]
    Admin["/admin (lazy chunk, src/admin)"]
  end
  subgraph Vercel
    API["api/*.ts serverless"]
    Cron["Vercel Cron 04:30 UTC daily"]
  end
  subgraph Supabase
    DB[(Postgres + RLS)]
    Auth[Auth]
    Store[(Storage: product-images)]
  end
  RZP[Razorpay]
  RES[Resend]
  FS[Formspree]
  SPA -- "anon key, RLS: read active products, approved reviews" --> DB
  SPA -- "POST /api/*" --> API
  Admin -- "user JWT, RLS via is_admin()" --> DB
  Admin --> Auth
  Admin -- "upload" --> Store
  Admin -- "Bearer JWT: /api/admin-refund" --> API
  API -- "service role (bypasses RLS)" --> DB
  API --> RZP
  API --> RES
  RZP -- "webhook" --> API
  Cron --> API
  SPA --> FS
```

Key architectural fact: **two data-access paths**. (a) The browser talks to Supabase directly with the anon key, or with the admin's session JWT (admin CRUD is done client-side under RLS). (b) Anything touching money, stock, coupons, order creation, emails, or public writes goes through `api/*` using the **service-role** client (`api/_lib/supabase.ts:5`).

```
api/                 Serverless endpoints (one file per route; HTTP verb = exported const)
  _lib/              auth.ts (requireAdmin), cart.ts (parse/price/coupon), email.ts, http.ts, orders.ts (finalizePayment), razorpay.ts, supabase.ts
shared/store.ts      Pricing/shipping/GST rules + domain types, imported by BOTH src/ and api/
src/
  main.tsx, App.tsx  Router: /admin/* (lazy AdminApp) vs everything else (Store shell)
  admin/             Admin pages (see §9)
  components/        Navbar, Footer, CartDrawer, SearchOverlay, ProductCard, ProductReviews, LookSections, WhatsAppButton, ...
  context/           CartContext.tsx, CatalogContext.tsx
  pages/             Home, Collections, Product, Checkout, OrderConfirmed, RestoreCart, Lookbook, About, Contact, NotFound
  lib/               supabase.ts (client + ProductRow + toProduct), razorpay.ts (checkout.js loader), utils.ts
  config/site.ts     Business details (many placeholders)
  data/              products.ts (local fallback catalog), categories.ts, lookbook.ts
supabase/            config.toml (local dev), migrations/ (4 files), seed.sql
public/              images, favicon, `_redirects`, `.htaccess`
vercel.json          SPA rewrite + cron
vite.config.ts       Dev-only plugin that serves api/ inside `vite` dev server
graphify-out/        Generated knowledge graph (git-ignored per .gitignore; CLAUDE.md/user rules say to run `graphify update .` after code edits)
```

Top-level route split: `src/App.tsx:59-75`. `/admin/*` renders lazy `AdminApp` outside `CatalogProvider`/`CartProvider`; everything else renders `Store` (`App.tsx:25-57`) wrapped by `CatalogProvider` > `CartProvider`.

Storefront routes (`App.tsx:37-46`): `/`, `/collections`, `/product/:id` (id is the slug), `/checkout`, `/cart/restore`, `/order-confirmed`, `/lookbook`, `/about`, `/contact`, `*` → NotFound.

---

## 3. Implemented features

| Feature | Status | Where |
|---|---|---|
| Product catalog from Supabase; fallback to 7 built-in products when Supabase env missing | ✅ | `CatalogContext.tsx:15-24`, `src/data/products.ts` |
| Collections page: category (men/women/occasion), style (casual/formal/traditional), filter (new/bestseller/sale), sort, query `?q=`; URL is source of truth | ✅ | `CollectionsPage.tsx:28-80` |
| Product page: size/colour/qty, per-size stock limits, "low stock ≤3" hint, reviews, share, WhatsApp sizing help | ✅ | `ProductPage.tsx:55-80` |
| Legacy numeric product URLs (`/product/3`) redirect to slug | ✅ | `CatalogContext.tsx:26-27`, `data/products.ts:113-121`, `ProductPage.tsx:55` |
| Search overlay (client-side, every word must match name/description/category/colours) | ✅ | `SearchOverlay.tsx`, `lib/utils.ts:12-19` |
| Cart drawer, localStorage persistence | ✅ | `CartContext.tsx`, `CartDrawer.tsx` |
| Checkout form → Razorpay → confirmation | ✅ | `CheckoutPage.tsx`, §8 |
| Coupons (percent/flat, min subtotal, max uses, start/end, active flag) | ✅ (race caveats §12) | `api/apply-coupon.ts`, `api/_lib/cart.ts:87-103`, `DiscountsPage.tsx` |
| Free shipping ≥ ₹999 (after discount), else ₹99 flat | ✅ | `shared/store.ts:5-14` |
| Order confirmation email to customer + notify email to owner | ✅ if Resend env set | `api/_lib/email.ts:34-50` |
| Abandoned-cart capture, one reminder email, restore link, unsubscribe | ✅ if Resend env set | §10 |
| Verified-buyer reviews with admin moderation | ✅ | `api/submit-review.ts`, `ProductReviews.tsx`, `ReviewsPage.tsx` |
| Admin: dashboard, orders, order detail, refunds, GST invoice, products, customers, discounts, abandoned carts, reviews | ✅ | §9 |
| Contact form (Formspree, else opens WhatsApp) and newsletter (Formspree, else `mailto:`) | ✅ | `ContactPage.tsx:60-75`, `HomePage.tsx:195-212` |
| Lookbook page (static) | ✅ | `LookbookPage.tsx`, `data/lookbook.ts` |
| About / Contact pages | 🟡 contain TODO placeholder stats, timeline, FAQ/policies | `AboutPage.tsx:16,26`, `ContactPage.tsx:20` |
| Customer accounts / login / order history / order tracking page | ❌ | none; customers are guest-only |
| Shipped / delivered / refund emails to customer | ❌ | only 3 email types exist (order confirm, owner notify, cart reminder). `OrderConfirmedPage.tsx:20` promises "we'll let you know as soon as it ships" but nothing sends it |
| Payment-failed handling server-side | ❌ | webhook ignores `payment.failed` |
| Product variants beyond size/colour, multi-currency, multi-image per colour | ❌ | |
| Wishlist, pagination, SEO/meta/SSR, sitemap | ❌ | none found |
| Shopify | ❌ removed (comment in `data/products.ts:3` is stale) | commit `46bf4ba` |

---

## 4. Frontend architecture and state management

**Providers** (`App.tsx:30-31`): `CatalogProvider` → `CartProvider`. Admin has no providers; it uses local `useState` + direct Supabase calls per page.

**CatalogContext** (`src/context/CatalogContext.tsx`)
- `supabaseEnabled = Boolean(VITE_SUPABASE_URL && VITE_SUPABASE_ANON_KEY)` (`lib/supabase.ts:4-8`). If false, `products = localProducts` and checkout/admin/reviews are disabled with messages.
- Loads all active products once (`fetchProducts`, `lib/supabase.ts:56-65`: `is_active=true`, order `sort_order`, then `created_at desc`). No refetch/realtime; stock shown is whatever was loaded at page load.
- `toProduct()` (`lib/supabase.ts:34-54`) maps DB row → UI `Product`. **Product `id` in the UI is the DB `slug`**, not the UUID. `available` = no sizes or any size with `(stock[s] ?? 1) > 0`. Sale flag only if `original_price > price`.

**CartContext** (`src/context/CartContext.tsx`)
- State: `lines: CartLine[]` persisted to `localStorage['shreem-cart']` on every change (`:63-69`). Line key `${productId}|${size}|${color}`.
- `productId` in a cart line = product **slug**; sent to the API as `slug`.
- Cart id for reminder tracking: `localStorage['shreem-cart-id']` (random UUID), cleared on `clear()` (after successful payment) and restored from reminder links (`setCartId`).
- Cart stores a price snapshot; the server always re-prices (§5), so stale prices only affect display.
- No client-side enforcement of `MAX_QUANTITY_PER_ITEM` inside `addLine` (quantity can accumulate past 10 by repeated adds); the server rejects >10 per line (`api/_lib/cart.ts:14-25`) with a 400 only at coupon/checkout time.

**Other client state:** Checkout details cached in `localStorage['shreem-checkout-details']` (name, email, phone, address; PII in localStorage). Search overlay open state is in `Store()` (`App.tsx:26`).

**Styling/animation:** Tailwind with `shreem-*` palette (`tailwind.config.js`), custom classes (`btn-primary`, `btn-gold`, `section-heading`) in `src/index.css`. GSAP + ScrollTrigger used on Home, About, Contact, Product, Collections, Lookbook, `LookSections`.

**Shared code:** `shared/store.ts` is imported by `src/` (via `../../shared/store`) and `api/` (via `../shared/store.js`). Change pricing rules here only; both sides pick them up.

---

## 5. Backend architecture and API endpoints

All handlers are wrapped by `handle()` (`api/_lib/http.ts:14-24`): `HttpError` → `{error}` with its status; anything else → logged, generic 500. There is **no rate limiting, no CORS config, no request-size limit, no schema validation library** (manual checks only). JSON bodies parsed with `req.json().catch(() => null)`.

Shared helpers:
- `adminDb()` service-role client (`_lib/supabase.ts:5`), URL from `SUPABASE_URL` or `VITE_SUPABASE_URL`.
- `requireAdmin(req)` (`_lib/auth.ts:5-14`): Bearer JWT → `auth.getUser(token)` → row exists in `admins` → else 401/403. **Used only by `admin-refund`.**
- `parseItems` (`_lib/cart.ts:14-25`): 1–30 lines, integer qty 1–10, strings trimmed/truncated.
- `priceCart` (`_lib/cart.ts:41-82`): loads products by slug (`is_active` required), validates size/colour membership if the product defines them, sums requested qty per `product|size` against `stock[size]` (missing key = unlimited), builds `OrderItem` lines with DB price.
- `applyCoupon` (`_lib/cart.ts:87-103`): uppercases code, checks exists/active/start/end/`used_count < max_uses`/min subtotal, returns `{code, discount}` using `discountFor`.
- `finalizePayment` (`_lib/orders.ts:9-26`): RPC `mark_order_paid`; if `newly_paid`, marks the buyer's `abandoned_carts` as recovered (by email) and sends order emails.

| Endpoint | Verb | Auth | Purpose |
|---|---|---|---|
| `/api/apply-coupon` | POST `{code, items}` | none | Prices cart, validates coupon, returns `{code, discount, subtotal, shipping, total}` (`api/apply-coupon.ts`) |
| `/api/create-order` | POST `{items, customer, couponCode}` | none | Validate customer (`:7-27`), price from DB, apply coupon, insert `orders` row (`pending_payment`), create Razorpay order, store `razorpay_order_id`; returns `{orderNumber, razorpayOrderId, amount(paise), currency, keyId}` (`api/create-order.ts`). If Razorpay order creation fails, the pending row is deleted (`:61-67`) |
| `/api/verify-payment` | POST `{razorpay_order_id, razorpay_payment_id, razorpay_signature}` | HMAC signature | Verifies `HMAC_SHA256(secret, orderId|paymentId)` (timing-safe), then `finalizePayment`; returns `{orderNumber,total,email}` |
| `/api/razorpay-webhook` | POST | `X-Razorpay-Signature` HMAC over raw body with `RAZORPAY_WEBHOOK_SECRET` | `payment.captured`/`order.paid` → `finalizePayment`; `refund.processed`/`refund.failed` → RPC `set_refund_status` (`api/razorpay-webhook.ts:17-40`) |
| `/api/admin-refund` | POST `{orderId, amount, reason}` | **Admin JWT** (`requireAdmin`) | Full/partial refund through Razorpay (`api/admin-refund.ts`) |
| `/api/cart-reminder` | POST `{id, email, name, items}` | none | Upserts `abandoned_carts` row (re-priced from DB) (`:9-35`) |
| `/api/cart-reminder?action=restore&id=` | GET | UUID knowledge | Returns saved items JSON (`:49-52`) |
| `/api/cart-reminder?action=unsubscribe&id=` | GET | UUID knowledge | Inserts email into `email_optouts`, returns HTML page (`:54-64`). State change on GET |
| `/api/cron-cart-reminders` | GET | `Authorization: Bearer $CRON_SECRET` | Sends reminders (§10) |
| `/api/submit-review` | POST | order number + email | Creates `pending` review for a paid order containing the product (`api/submit-review.ts`) |

Dev serving: `vite.config.ts:8-39` plugin maps `/api/<name>` (regex `[a-z-]+`) to `api/<name>.ts` via `ssrLoadModule`, converting Node req/res to Web Request/Response, and copies all `.env` values into `process.env` (`:45`). Dev-only; production relies on the platform's function runtime.

**Supabase direct calls from browser (not via `api/`):** storefront reads `products` and approved `reviews` (join `products!inner(slug)`, `ProductReviews.tsx:12-19`). Admin pages do all CRUD (products, coupons, reviews moderation, order updates, tracking, notes) and call RPCs `is_admin`, `cancel_order` directly.

---

## 6. Database schema

Migrations (apply in order; README says run each in SQL Editor): `20261005000000_store.sql`, `20261006000000_admin_tools.sql`, `20261006000001_trending.sql`, `20261007000000_refunds_carts_reviews.sql`. `supabase/seed.sql` inserts the 7 starter products (placeholder stock of 10 per size) `on conflict (slug) do nothing`. `config.toml` is local-dev config (project_id `shreem_lifestyle`, ports 55321-55323, global `[auth] enable_signup=false` at `:177`, `[auth.email] enable_signup=true` at `:222`, `jwt_expiry=3600`, `minimum_password_length=6`).

```mermaid
erDiagram
  auth_users ||--o| admins : "user_id (cascade)"
  products ||--o{ reviews : "product_id (cascade)"
  orders ||--o{ reviews : "order_id (set null)"
  orders ||--o{ refunds : "order_id (cascade)"
  auth_users ||--o{ refunds : "created_by"
  products {
    uuid id PK
    text slug UK
    text name
    int price "rupees"
    int original_price
    text category "men|women|occasion"
    text style "casual|formal|traditional|null"
    text_arr images
    text_arr sizes
    text_arr colors
    jsonb stock "size->qty"
    text hsn
    bool is_new
    bool is_bestseller
    bool is_trending
    bool is_active
    int sort_order
  }
  orders {
    uuid id PK
    text order_number UK "SL + seq from 1001"
    text status "pending_payment|paid|shipped|delivered|cancelled"
    text customer_name
    text customer_email
    text customer_phone
    jsonb address
    jsonb items "snapshot lines, NOT a FK"
    int subtotal
    int discount
    text coupon_code "NOT a FK"
    int shipping
    int total
    int refunded_amount
    text invoice_number UK "INV-00001..."
    text razorpay_order_id UK
    text razorpay_payment_id
    text tracking
    text admin_notes
    timestamptz paid_at
    timestamptz shipped_at
  }
  coupons {
    uuid id PK
    text code UK "A-Z0-9_- 3..30"
    text type "percent|flat"
    int value "percent<=90"
    int min_subtotal
    int max_uses
    int used_count
    timestamptz starts_at
    timestamptz ends_at
    bool is_active
  }
  refunds {
    uuid id PK
    uuid order_id FK
    text razorpay_refund_id UK
    int amount
    text status "pending|processed|failed"
    text reason
  }
  abandoned_carts {
    uuid id PK "browser-generated"
    text email
    text name
    jsonb items
    int subtotal
    timestamptz updated_at
    timestamptz reminder_sent_at
    timestamptz recovered_at
  }
  email_optouts {
    text email PK
  }
  reviews {
    uuid id PK
    uuid product_id FK
    uuid order_id FK
    text name
    int rating "1..5"
    text title
    text body
    text status "pending|approved|rejected"
  }
  admins {
    uuid user_id PK
  }
```

`coupons` ↔ `orders` link is only by `coupon_code` text; `abandoned_carts` ↔ orders is only by email (`finalizePayment`).

### Functions, triggers, sequences

| Object | Behaviour | Location |
|---|---|---|
| `is_admin()` | `security definer` `exists(admins where user_id = auth.uid())`; used by every admin RLS policy and called from the browser (`AdminApp.tsx:29`) | `store.sql:15` |
| `set_updated_at()` + triggers on `products`, `orders` | bumps `updated_at` | `store.sql:25,59,107` |
| `order_number_seq` (start 1001) | `order_number = 'SL' || nextval` default | `store.sql:80-84` |
| `invoice_number_seq` (start 1) | assigned **only at payment**, `'INV-' || lpad(…,5,'0')` | `admin_tools.sql:35,43-86` |
| `mark_order_paid(p_razorpay_order_id, p_payment_id)` → jsonb `{order, newly_paid}` | `security definer`. Single `UPDATE … WHERE status='pending_payment'` makes it idempotent (first caller wins). On first success: sets `paid`, `paid_at`, payment id, invoice number; decrements `products.stock[size]` per item, clamped at 0, only if the size key exists; increments `coupons.used_count`. If order already processed returns `newly_paid:false`; unknown order → `null`. **EXECUTE revoked from public/anon/authenticated** (service role only) | latest version `admin_tools.sql:43-88` (replaces `store.sql:120`) |
| `cancel_order(uuid)` → orders | `security definer`; requires `is_admin()`; allowed only from `paid`/`shipped`; sets `cancelled`; adds quantities back to stock (no clamp, no coupon reversal, no refund). EXECUTE revoked from public/anon (authenticated keeps it, guarded inside) | `admin_tools.sql:93-131` |
| `set_refund_status(refund_id, status)` | service-role only. Updates only rows currently `pending`; if the new status is `failed`, subtracts the refund amount from `orders.refunded_amount` | `refunds_carts_reviews.sql:87-107` |

### RLS summary (all tables have RLS enabled)

| Table | anon | authenticated non-admin | admin (`is_admin()`) |
|---|---|---|---|
| products | SELECT where `is_active` | same | SELECT all, INSERT/UPDATE/DELETE |
| orders | none | none | SELECT, UPDATE (any column), no INSERT/DELETE policy |
| coupons | none | none | ALL |
| refunds | none | none | SELECT only |
| abandoned_carts | none | none | SELECT only |
| email_optouts | none, no policies at all | none | none (service role only) |
| reviews | SELECT where `approved` | same | SELECT all, UPDATE, DELETE (no INSERT policy; inserts go through service role) |
| admins | none (no policies) | none | none; managed via SQL editor/service role |
| storage `product-images` (public bucket) | public read (bucket public) | none | INSERT/UPDATE/DELETE on that bucket |

Indexes: `orders(status, created_at desc)`, partial `abandoned_carts(updated_at) where reminder_sent_at is null and recovered_at is null`, partial `reviews(product_id, created_at desc) where status='approved'`. Unique `reviews(order_id, product_id)`.

---

## 7. Authentication and authorization

- **Customers:** no authentication at all. Orders are guest orders keyed by email/phone typed in the form.
- **Admins:** Supabase Auth email+password (`LoginPage.tsx:14`, `signInWithPassword`). Authorization = presence in `public.admins`. Public sign-up is meant to be disabled in the hosted Supabase dashboard (README step; `config.toml` disables it locally) ❓ not verifiable for production.
- **Client gate:** `useAdminAuth` (`AdminApp.tsx:20-41`) → states `loading | signed-out | not-admin | admin` using `getSession` + `onAuthStateChange` + RPC `is_admin`. This is only UX; the real enforcement is RLS on every table plus `requireAdmin` in `api/admin-refund.ts`.
- **API-level auth:** only `admin-refund` (JWT + admins row) and `cron-cart-reminders` (shared bearer secret). `verify-payment` and `razorpay-webhook` rely on HMAC signatures. Everything else is public by design.
- **Adding an admin:** SQL in README/`store.sql:4-6`. No in-app admin management, no roles (admin = all powers), no audit log (except `refunds.created_by`).
- Session lifetime: Supabase default JWT 1h (config `jwt_expiry=3600`), supabase-js auto-refresh.

---

## 8. Payment processing lifecycle (Razorpay, INR)

```mermaid
sequenceDiagram
  participant B as Browser (CheckoutPage)
  participant A as api/create-order
  participant D as Postgres
  participant R as Razorpay
  participant V as api/verify-payment
  participant W as api/razorpay-webhook
  B->>A: items + customer + couponCode
  A->>D: read products (price, stock, active)
  A->>D: coupon lookup/validation
  A->>D: INSERT orders (pending_payment, SL####)
  A->>R: POST /v1/orders (amount = total*100)
  A->>D: UPDATE orders.razorpay_order_id
  A-->>B: razorpayOrderId, keyId, amount
  B->>R: Razorpay Checkout modal (checkout.js)
  R-->>B: handler(order_id, payment_id, signature)
  B->>V: signature payload
  V->>V: HMAC verify (key secret)
  V->>D: rpc mark_order_paid
  D-->>V: order, newly_paid
  V-->>B: orderNumber -> navigate /order-confirmed
  R->>W: payment.captured / order.paid (backup)
  W->>W: HMAC verify raw body (webhook secret)
  W->>D: rpc mark_order_paid (idempotent)
  Note over V,W: First caller wins. Only that call sends emails, marks cart recovered
```

Details and rules:
1. Client sends `slug,size,color,quantity` only; **price, stock, coupon, shipping, total are all recomputed server-side** (`create-order.ts:36-41`). Total = `subtotal − discount + shipping`; shipping computed on the discounted amount (`shared/store.ts:13`).
2. `discountFor` (`shared/store.ts:31-36`): 0 if below `min_subtotal`; percent uses `floor`; always leaves at least ₹1 payable (`min(off, subtotal-1)`).
3. Amount sent to Razorpay = `total * 100` paise. Receipt = order number.
4. Customer validation (`create-order.ts:7-27`): name ≥2 chars, email regex, Indian mobile `^[6-9]\d{9}$` after stripping `+91/91/0` prefix, line1+city required, state must be in `INDIAN_STATES`, 6-digit pincode.
5. Stock is **not reserved** at order creation; it is checked at create time and decremented only at payment (§12).
6. Client UX (`CheckoutPage.tsx:103-161`): load checkout.js dynamically (`lib/razorpay.ts`), create order, open modal; on success POST to verify-payment, `clear()` cart, navigate to `/order-confirmed?order=…` with email in router state; on dismiss/failure show message. If verify fails after payment, user sees error plus order number; webhook can still finalize.
7. Coupon `used_count` increments only on successful payment (inside `mark_order_paid`).
8. Invoice number is assigned at payment (gapless by design, but see §12 on cancellations).
9. **Refunds** (`api/admin-refund.ts`): admin only; order must have a payment id and not be `pending_payment`; amount integer ≥1 and ≤ `total − refunded_amount`; optimistic reservation `UPDATE orders SET refunded_amount = old+amount WHERE refunded_amount = old` (409 on race); then Razorpay refund (`speed:'normal'`); insert `refunds` row; on Razorpay failure the reservation is rolled back by writing the old value back. Webhook `refund.processed/failed` updates status via `set_refund_status`; a `failed` refund frees its amount. UI "also cancel order" after a full refund calls `cancel_order` as a **separate, non-atomic** step from the browser (`RefundPanel.tsx:64-67`).
10. Local/test: `RAZORPAY_API_BASE` and `RESEND_API_BASE` env overrides exist (`razorpay.ts:3`, `email.ts:56`), not documented in `.env.example`.

---

## 9. Admin dashboard

Entry: `src/admin/AdminApp.tsx` (lazy chunk). Sidebar groups: Store (Dashboard, Orders [badge = paid orders to ship], Products, Customers) and Marketing (Discounts, Abandoned carts, Reviews [badge = pending reviews]) (`:94-126`). Badges refetch on each route change. Print styles hide chrome for invoices.

| Route | Component | What it does (data path) |
|---|---|---|
| `/admin` | `DashboardPage` | Fetches paid/shipped/delivered orders from last 30 days (`paid_at`), computes revenue today/7d/30d, order count, AOV, daily bar chart, top 5 products by units, to-ship count, low-stock list (stock ≤3 per size) , all client-side. Revenue = sum of `total` (**does not subtract refunds or exclude cancelled**: cancelled orders are not in the status filter, but refunded-amount is ignored) |
| `/admin/orders` | `OrdersPage` | Tabs by status (default `paid`), search across order#/invoice#/name/email/phone via `.or(ilike)` with filter-syntax chars stripped (`:59-66`), limit 1000, CSV export (`:19-39`) |
| `/admin/orders/:id` | `OrderDetailPage` | View order; save tracking/notes; mark shipped (sets `shipped_at`+tracking) / delivered via direct `orders.update` (status transitions are UI-enforced only, DB allows any status); cancel via RPC `cancel_order`; WhatsApp deep-link; links to invoice; embeds `RefundPanel` |
| `/admin/orders/:id/invoice` | `InvoicePage` | Browser-rendered GST invoice, print/save as PDF. See §11 |
| `/admin/products`, `/new`, `/:id` | `ProductsPage`, `ProductFormPage` | List with one-click toggles for `is_active/is_new/is_bestseller/is_trending` (optimistic, revert on error); form with slug auto-generation, price/original price validation, size rows with per-size stock (blank qty = untracked/unlimited), colours (comma list), HSN, flags, sort order, image upload to Storage (client check ≤5 MB, `image/*`) with reorder; delete hard-deletes the product (`ProductFormPage.tsx:193-200`) |
| `/admin/customers` | `CustomersPage` | Derived from paid/shipped/delivered orders (limit 5000), grouped by email: count, total spent, last order, search; no separate customers table; spent ignores refunds |
| `/admin/discounts` | `DiscountsPage` | Create (client + DB validation), toggle active, delete coupons; status labels Off/Expired/Scheduled/Used up/Active |
| `/admin/carts` | `AbandonedCartsPage` | Lists `abandoned_carts` with status (Recovered / Reminder sent / waiting) and "recovered after reminder" count |
| `/admin/reviews` | `ReviewsPage` | Approve/reject/delete reviews (direct `reviews` updates) |

Cancelled/Delivered/Awaiting-payment tabs exist; there is no bulk action, no pagination (hard limits 1000/5000 rows), no email to customer on status change.

---

## 10. External integrations and automated workflows

| Service | Used for | Env vars | Failure behaviour |
|---|---|---|---|
| Supabase | DB, Auth, Storage | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (+ optional `SUPABASE_URL`) | Missing public keys → site falls back to local catalog, checkout/admin disabled |
| Razorpay | orders, checkout.js, refunds, webhooks | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (+ `RAZORPAY_API_BASE`) | `env()` throws → 500 |
| Resend | order emails, reminders | `RESEND_API_KEY`, `ORDER_EMAIL_FROM`, `ORDER_NOTIFY_EMAIL` (+ `RESEND_API_BASE`) | `sendOrderEmails` never throws (`Promise.allSettled`, logged); disabled silently if key/from missing |
| Formspree | contact form, newsletter | `VITE_FORMSPREE_ID` | Without it: contact → WhatsApp deep link, newsletter → `mailto:` |
| WhatsApp (`wa.me`) | click-to-chat buttons, admin→customer link | `site.whatsappNumber` placeholder `919876543210` | N/A |
| Google Maps embed | contact page | `site.mapEmbedUrl` | N/A |
| Vercel Cron | daily reminder job | `CRON_SECRET`, `SITE_URL` | 401 if secret missing/mismatch |

### Emails
1. **Order confirmation** (customer) and **new-order alert** (`ORDER_NOTIFY_EMAIL`, optional): sent once, from `finalizePayment` when `newly_paid`. HTML-escaped (`email.ts:3-4`). Subject "Your Shreem Lifestyle order SL#### is confirmed". Template label says "Total paid" and shows no invoice link.
2. **Cart reminder** (`cartReminderHtml`, `email.ts:65-86`): items, "Complete your order" button to `${SITE_URL}/cart/restore?id=…`, unsubscribe link `${SITE_URL}/api/cart-reminder?action=unsubscribe&id=…`.

### Abandoned-cart workflow
```mermaid
flowchart TD
  A["Checkout: valid email typed, debounce 1.5s"] --> B["POST /api/cart-reminder (re-priced, upsert by browser cart id)"]
  B --> C[(abandoned_carts)]
  C --> D{"Daily cron 04:30 UTC (10:00 IST)"}
  D -->|"reminder_sent_at null AND recovered_at null AND updated 3h..7d ago, limit 200"| E{"email in optouts OR reminded in last 7d?"}
  E -->|no| F["Resend email, set reminder_sent_at"]
  E -->|yes| G[skip]
  F --> H["Customer clicks link -> /cart/restore -> GET restore -> cart refilled -> /checkout"]
  I["Payment succeeds"] --> J["finalizePayment marks ALL carts with that email recovered_at"]
```
Constants `CART_REMINDER_AFTER_HOURS=3`, `CART_REMINDER_MAX_DAYS=7` (`shared/store.ts:145-147`); cron schedule in `vercel.json`. At most one email per address per run; the 7-day per-address check is separate. Cart emails require Resend env; without it cron returns `{sent:0, skipped}` (`cron-cart-reminders.ts:13`).

### Other automated behaviours
- Razorpay webhook as payment safety net (§8).
- Stock decrement on pay / increment on cancel in SQL (§6).
- Dev API emulation in Vite (§5).

---

## 11. Important business logic and rules

- Currency: whole rupees stored as integers; paise only at Razorpay boundary (`×100`). Prices include GST.
- **Shipping:** `subtotal_after_discount === 0 || ≥ ₹999` → free, else ₹99 (`FREE_SHIPPING_ABOVE`, `SHIPPING_FEE`; both marked TODO in code). Same function on client and server. `CartDrawer.tsx:23-24` shows shipping on the pre-coupon subtotal; checkout page uses discounted subtotal.
- **Max quantity per line:** 10 (`MAX_QUANTITY_PER_ITEM`); max 30 lines.
- **Stock semantics:** `stock` is `{size: qty}`; a size missing from the map means unlimited/untracked on both UI (`ProductPage.tsx:59`, `toProduct`) and server (`cart.ts:~60`). Products with no sizes have no stock tracking at all (the SQL decrement keys on `item.size`, which is `''`).
- **Coupons:** code `^[A-Z0-9_-]{3,30}$`; percent ≤ 90 (DB check); never makes an order free; valid within window; `used_count` counts paid orders only.
- **Order lifecycle:** `pending_payment → paid → shipped → delivered`; `cancelled` only from paid/shipped via `cancel_order`. `pending_payment` rows are never expired or cleaned (visible in the "Awaiting payment" tab).
- **GST invoices** (`InvoicePage.tsx:25-57`, `shared/store.ts:41`): per-unit rate 5% if unit price (after proportional discount share) ≤ ₹2,500 else 18% (**marked TODO: confirm with CA**). Discount spread proportionally, remainder on last line. Shipping taxed at the highest item rate. Intra-state (customer state `=== site.business.state` 'Maharashtra') → CGST+SGST, otherwise IGST. HSN from `OrderItem.hsn` (copied from product at order time). Invoices are computed in the browser each view, **not stored**; `GSTIN` defaults to empty and the page shows "Not set" with a warning (`InvoicePage.tsx:93,105`). Rates/config changes retroactively alter old invoices. No credit note for refunds.
- **Reviews:** eligibility = paid/shipped/delivered order matching `(order_number, email)` that contains the product (`submit-review.ts:23-38`); name ≥2, body ≥10, rating 1–5; one review per order+product (DB unique → 409); starts `pending`; public only when `approved`.
- **Search & catalog ordering:** DB `sort_order` then newest; home "Trending" = `is_trending` first 8, "New" = `is_new` first 6 (`HomePage.tsx:44-45`). Bestseller and Trending are separate flags (migration `trending.sql`).
- **Category rules:** style applies only to men/women; `occasion` has no style (`data/categories.ts:16`, `lib/supabase.ts:43`, `ProductFormPage.tsx:167`).

---

## 12. Security mechanisms and potential vulnerabilities

### Mechanisms in place ✅
- Server-side re-pricing and stock check; client totals are display only.
- HMAC verification (timing-safe) for checkout response and webhooks (`razorpay.ts:~36-48`).
- Service-role key only in `api/` (never `VITE_`-prefixed); `.gitignore` excludes `.env*` except `.env.example`.
- RLS on all tables; sensitive SQL functions have EXECUTE revoked from anon/authenticated; `security definer` functions pin `search_path = public`.
- Admin endpoint verifies JWT and admins membership.
- Idempotent payment finalisation (single conditional UPDATE) and optimistic lock on refund amounts.
- HTML-escaping in emails; React escapes UI output; input lengths truncated via `str()`.
- Cron endpoint guarded by secret; missing secret ⇒ locked (401).

### Risks and weaknesses (found by reading; not exploited)
1. **No rate limiting anywhere** (`create-order`, `apply-coupon`, `submit-review`, `cart-reminder`, `verify-payment`). Consequences: coupon-code brute forcing; flooding `orders` with `pending_payment` rows and burning order numbers/Razorpay orders; spam review rows; DB growth.
2. **Reminder-email abuse:** `POST /api/cart-reminder` accepts any email with no ownership proof (needs only a valid cart of real products). A third party can cause the daily job to email arbitrary addresses (limited to one per address per 7 days, honours opt-outs).
3. **Cart-id overwrite:** upsert on client-supplied UUID (`cart-reminder.ts:29-32`) lets anyone who knows a cart id replace its email/items. `GET restore` returns saved items (names/prices only) to anyone with the id; ids are random UUIDs (emailed to the customer).
4. **Unsubscribe is a GET with side effects** (mail scanners/prefetch can unsubscribe users); it is keyed by cart id, so it works only if the cart row still exists.
5. **Coupon limit race / no reservation:** `max_uses` checked at order creation, `used_count` incremented only at payment; concurrent checkouts can exceed the limit. Same coupon can be applied to many pending orders.
6. **Overselling:** stock is not reserved; `mark_order_paid` clamps stock at 0 (`greatest(...,0)`) and still marks paid. If two shoppers pay for the last unit, both orders are `paid` with no automatic refund/alert.
7. **Payment amount is not cross-checked** against webhook/verify payloads; correctness relies on the Razorpay order being created with the right amount and the signature binding payment to that order. Webhook `payment.captured` for any payment on a known `razorpay_order_id` finalises the order.
8. **Admin trust model:** RLS grants admins `UPDATE` on any `orders` column; the UI is the only guard on status transitions, `refunded_amount`, totals etc. Compromised admin session = full data control. No MFA, no roles, no audit log, no login throttling beyond Supabase defaults, `minimum_password_length=6` in local config.
9. **PII exposure surface:** checkout details cached in localStorage; order data (name, phone, full address) is readable by any admin; CSV export includes it. Public `products` rows expose `stock` and `hsn`.
10. **Order confirmation page is unauthenticated** and trusts `?order=` query text (`OrderConfirmedPage.tsx:9`), cosmetic only.
11. **Review eligibility** depends on guessable sequential order numbers (`SL1001…`) plus the buyer's email; email is the secret factor.
12. **Image URL in emails:** product image string is HTML-escaped but is whatever is in `products.images` (admin-controlled).
13. **Admin-only API check is duplicated by convention**: new endpoints do not get auth automatically; each handler must call `requireAdmin` explicitly.
14. **Deployment-target ambiguity** (see §14): if hosted on plain Apache, `/api/*` does not exist.
15. `supabase.auth` public sign-up must be disabled manually in hosted dashboard (otherwise anyone could register, though they would still not be in `admins`).

---

## 13. Known bugs, limitations and technical debt

Placeholders/TODOs (grep `TODO`): `src/config/site.ts` (WhatsApp number, phone, email, address, social links, **GSTIN empty**, business legal address), `shared/store.ts:7` (shipping fee), `shared/store.ts:39` (GST rates), `AboutPage.tsx:16,26` (timeline/stats), `ContactPage.tsx:20` (policies/FAQ). The site ships with fake contact data until edited.

Functional gaps and inconsistencies:
- No shipped/delivered/cancelled/refund customer emails (see §3). "We'll let you know when it ships" is currently a manual promise.
- `cancel_order` does not refund, does not reverse coupon usage, and does not void the invoice number; UI text tells the admin to refund in Razorpay (`OrderDetailPage.tsx:44,51`). Cancelling a *shipped* order puts stock back anyway.
- Refund + cancel from `RefundPanel` is two independent calls; a failure of the second leaves a refunded-but-not-cancelled order (the UI reports the error text).
- Refunds initiated directly in the Razorpay dashboard are **not** reconciled: `set_refund_status` only updates existing `refunds` rows. Possible race: webhook `refund.processed` arriving before the `refunds` insert (`admin-refund.ts:43-50`) leaves that row `pending` permanently.
- If the `refunds` insert fails after Razorpay succeeds, only `console.error` is emitted (`admin-refund.ts:51`); `refunded_amount` stays incremented.
- Dashboard/customer totals ignore refunds and use `total` as revenue.
- `pending_payment` orders accumulate forever; no expiry job. Order numbers are consumed even for abandoned attempts.
- Editing a product's `slug` breaks existing carts, saved abandoned carts, and `legacyProductIds` mapping assumptions (cart `productId` is the slug). Deleting a product deletes its reviews (`on delete cascade`) while orders keep JSON snapshots.
- `Add to cart` does not cap quantity per line at 10 across repeated adds (server rejects later).
- Catalog is loaded once per page load; stock/price changes are not reflected until reload.
- `CartDrawer` shipping preview ignores coupons (coupon is only applied at checkout).
- Admin lists are capped (orders 1000, customers 5000) with no pagination; dashboard aggregation is client-side.
- Stale docs: README says without Supabase "takes orders on WhatsApp" but `CheckoutPage.tsx:67-77` shows "Online payments are being set up" and commit `1cbaf28` removed WhatsApp ordering. `data/products.ts:3` comment mentions Shopify. README says "3 payment functions in `api/`" but there are 8 endpoints.
- `README.md` mentions Vercel; `public/.htaccess` and `_redirects` suggest other hosts were tried (commit `f69fc33`).
- `.env.example` omits `SUPABASE_URL`, `RAZORPAY_API_BASE`, `RESEND_API_BASE`.
- `config.toml` references `env(OPENAI_API_KEY)` for Studio only (local).
- Dependency versions are very new (TypeScript ^7, Vite ^8, Tailwind 3 w/ PostCSS); `package-lock.json` present. Not verified that `npm run build` passes today.
- No type-safe DB layer: `ProductRow`, `Order` etc. are hand-written (`lib/supabase.ts:12`, `shared/store.ts`) and can drift from SQL.
- Duplicate helpers: `rupees()` defined in `api/_lib/cart.ts:84` and `api/_lib/email.ts:6`; `formatPrice` in utils.

---

## 14. Build, deployment, environment

**Commands:** `npm install`; `npm run dev` (Vite + embedded API on :5173); `npm run build` (`tsc --noEmit && vite build`, type-checks `src`, `api`, `shared`, `vite.config.ts` per `tsconfig.json:15`; `noUnusedLocals/Parameters` are errors); `npm run preview`. Local DB: `npx supabase start` (needs Docker), `npx supabase db reset` re-applies migrations + `seed.sql`.

**Vercel (`vercel.json`):**
```json
{"rewrites":[{"source":"/((?!api/).*)","destination":"/index.html"}],
 "crons":[{"path":"/api/cron-cart-reminders","schedule":"30 4 * * *"}]}
```
SPA fallback excluding `/api/`; cron daily at 04:30 UTC. Vercel automatically sends `Authorization: Bearer $CRON_SECRET` if the var is set. Functions import with `.js` suffix and reach `../shared/store.js` outside `api/`.

**Other hosting files:** `public/_redirects` (`/* /index.html 200`, Netlify/Cloudflare style) and `public/.htaccess` (Apache SPA rewrite). ❓ The last commit targets "Hostinger Apache/LiteSpeed". A static Apache host cannot run `api/*` (checkout, refunds, reviews, cron), so the actual production target and where `/api` lives cannot be verified from the repo.

**Environment variables (names only; values never committed):**

| Var | Scope | Required for |
|---|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | browser (build-time) | storefront data, admin, checkout enablement |
| `SUPABASE_SERVICE_ROLE_KEY` | server secret | all `api/*` |
| `SUPABASE_URL` | server, optional | overrides URL for API |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | server (`KEY_ID` is returned to browser by create-order) | orders, verify, refunds |
| `RAZORPAY_WEBHOOK_SECRET` | server | webhook |
| `RESEND_API_KEY`, `ORDER_EMAIL_FROM` | server | any email |
| `ORDER_NOTIFY_EMAIL` | server, optional | owner alert |
| `SITE_URL` | server | links in reminder emails (falls back to request origin) |
| `CRON_SECRET` | server | cron auth |
| `VITE_FORMSPREE_ID` | browser, optional | contact/newsletter |
| `RAZORPAY_API_BASE`, `RESEND_API_BASE` | server, optional | mocking/testing |

`VITE_*` values are baked into the bundle at build time; changing them requires a rebuild.

**Setup sequence (from README):** run migrations in order → optional seed → disable public signups → create admin user and insert into `admins` → deploy with env → add Razorpay webhook (events used: `payment.captured`/`order.paid`, `refund.processed`, `refund.failed`) → fill `site.ts` and `business` GST details.

---

## 15. Testing infrastructure and coverage

- **No automated tests exist.** No `*.test.*`/`*.spec.*` files, no Vitest/Jest/Playwright/Cypress dependency, no `test` script, no `.github/` workflows, no ESLint/Prettier config.
- Only validation mechanisms: TypeScript strict type-check in `npm run build`; manual runtime validation in handlers; DB constraints (checks, uniques, FKs).
- Manual test path documented in README: Razorpay test mode with UPI id `success@razorpay`; local Supabase via Docker.
- Highest-value untested logic to cover first if tests are added: `discountFor`/`shippingFor` (`shared/store.ts`), `priceCart`/`applyCoupon` (`api/_lib/cart.ts`), `mark_order_paid` idempotency and stock clamp, `cancel_order`, refund reservation logic, webhook signature handling, invoice GST maths (`InvoicePage.buildInvoice`), cart reminder selection query.

---

## 16. Working notes for the next AI assistant

- **Reuse before creating:** pricing/shipping/GST/types live in `shared/store.ts`; request parsing/pricing/coupons in `api/_lib/cart.ts`; paid-order side effects in `api/_lib/orders.ts#finalizePayment`; email in `api/_lib/email.ts`; admin styling helpers (`card`, `input`, `StatusBadge`, `formatDate`) in `src/admin/shared.tsx`; price formatting in `src/lib/utils.ts#formatPrice`.
- New money/stock/public-write behaviour belongs in `api/` + SQL RPC (service role), not in browser Supabase calls. New admin CRUD follows the existing pattern: direct Supabase call + an RLS policy gated on `public.is_admin()`. If adding an admin-only API route, call `requireAdmin` explicitly.
- New schema changes: add a new timestamped file under `supabase/migrations/` (never edit applied ones); remember the `revoke execute` pattern for service-role-only functions, and update `src/lib/supabase.ts#ProductRow` / `shared/store.ts` types by hand.
- Route/slug identity: UI `Product.id === slug`. Cart, API and abandoned carts all key on slug; UUID is internal (`OrderItem.product_id`).
- Keep `CRLF`-line-ending files in mind (several files, e.g. migrations, `seed.sql`, many `src/` files use `\r\n`; `.gitattributes` exists). Avoid whole-file reformatting.
- After modifying code, user rules require `graphify update .`.
- Things *not* to build twice: coupons, refunds, GST invoice, cart reminders, verified reviews, CSV export, WhatsApp links, Formspree fallback; all already exist (see §3).
- Unverified items to ask the owner: production host and where `/api` runs; whether Supabase public signup is off; webhook configured in Razorpay with which events; Resend domain verification; real GST rates/GSTIN/HSN; whether migrations were applied in order in production.
