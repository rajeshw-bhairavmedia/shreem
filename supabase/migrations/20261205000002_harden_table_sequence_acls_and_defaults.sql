-- ===========================================================================
-- Migration: 20261205000002_harden_table_sequence_acls_and_defaults.sql
-- Security Hardening (P3): Table & Sequence ACL Least Privilege + Fail-Closed
-- Default Privileges (Preserving Customer/Admin Separation)
-- ===========================================================================
--
-- Objectives:
-- 1. Eliminate excessive Supabase default privileges (including TRUNCATE,
--    REFERENCES, TRIGGER, MAINTAIN, and unneeded CRUD) on the 13 affected
--    public tables created without explicit table grants:
--      products, product_prices, variant_inventory, orders, refunds, reviews,
--      coupons, abandoned_carts, admins, customer_addresses,
--      customer_profiles, email_optouts, otp_requests.
-- 2. Preserve strict customer/admin separation within the shared PostgreSQL
--    `authenticated` role:
--      - Retain `authenticated` table privileges required by verified customer
--        and `/admin` SPA workflows.
--      - Admin-only writes remain enforced by existing `public.is_admin()` RLS
--        policies (unchanged by this migration).
--      - `anon` receives only public storefront SELECT grants.
--      - `service_role` receives only privileges verified against `shreem-backend`.
--      - `PUBLIC` receives zero privileges on all 13 tables and all 4 sequences.
-- 3. Tighten sequence privileges on order_number_seq, otp_requests_id_seq,
--    product_code_seq, and invoice_number_seq to USAGE-only where verified
--    (no SELECT/UPDATE/setval grants).
-- 4. Make future table and sequence default privileges for role `postgres` in
--    schema `public` (and any existing global defaults for `postgres`)
--    fail-closed for PUBLIC, anon, authenticated, and service_role.
-- 5. Preserve all existing RLS policies and P0-P2 RPC hardening untouched.
--
-- IMPORTANT: Future migrations creating tables or sequences in `public` MUST
-- include explicit least-privilege GRANT statements for the roles that need
-- them.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. Revoke all existing privileges on the 13 affected tables
--    (removes TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, and excessive CRUD
--    from PUBLIC, anon, authenticated, and service_role)
-- ---------------------------------------------------------------------------
revoke all on table
  public.products,
  public.product_prices,
  public.variant_inventory,
  public.orders,
  public.refunds,
  public.reviews,
  public.coupons,
  public.abandoned_carts,
  public.admins,
  public.customer_addresses,
  public.customer_profiles,
  public.email_optouts,
  public.otp_requests
from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Explicit Least-Privilege Table Grants
-- ---------------------------------------------------------------------------

-- 2.1 public.products
--   anon:          storefront catalog reads (active products via RLS)
--   authenticated: storefront reads + /admin product CRUD (writes gated by is_admin() RLS)
--   service_role:  backend catalog/pricing/variant/review lookups (SELECT only)
grant select on table public.products to anon, service_role;
grant select, insert, update, delete on table public.products to authenticated;

-- 2.2 public.product_prices
--   anon:          storefront localized price reads (active products via RLS)
--   authenticated: storefront reads + /admin LocalizedPricesPanel CRUD (writes gated by is_admin() RLS)
--   service_role:  none (backend checkout charges INR from products.price)
grant select on table public.product_prices to anon;
grant select, insert, update, delete on table public.product_prices to authenticated;

-- 2.3 public.variant_inventory
--   anon:          storefront stock availability reads (active products via RLS)
--   authenticated: storefront & /admin dashboard/variant reads (mutations are backend-only via Cloud Run)
--   service_role:  backend stock reads + inventory.ts fallback upsert/insert/update paths
--                  (primary mutations execute through SECURITY DEFINER RPCs)
grant select on table public.variant_inventory to anon, authenticated;
grant select, insert, update on table public.variant_inventory to service_role;

-- 2.4 public.orders
--   anon:          none
--   authenticated: /admin order list/detail/dashboard/invoice reads + status/tracking/notes updates
--                  (gated by is_admin() RLS; customers read via SECURITY DEFINER customer_orders())
--   service_role:  backend order creation, Razorpay ID/refund updates, failed-Razorpay rollback delete,
--                  and review/refund lookups
grant select, update on table public.orders to authenticated;
grant select, insert, update, delete on table public.orders to service_role;

-- 2.5 public.refunds
--   anon:          none
--   authenticated: /admin RefundPanel reads (gated by is_admin() RLS)
--   service_role:  backend refund record creation (status updates via SECURITY DEFINER set_refund_status())
grant select on table public.refunds to authenticated;
grant insert on table public.refunds to service_role;

-- 2.6 public.reviews
--   anon:          storefront approved review reads (RLS)
--   authenticated: approved + own review reads + /admin moderation UPDATE/DELETE (writes gated by is_admin() RLS;
--                  customer review submission goes through backend POST /api/submit-review)
--   service_role:  backend duplicate check + verified-buyer review insert
grant select on table public.reviews to anon;
grant select, update, delete on table public.reviews to authenticated;
grant select, insert on table public.reviews to service_role;

-- 2.7 public.coupons
--   anon:          none (validation goes through backend POST /api/apply-coupon)
--   authenticated: /admin DiscountsPage CRUD (all ops gated by is_admin() RLS)
--   service_role:  backend coupon validation reads (used_count incremented in SECURITY DEFINER mark_order_paid())
grant select, insert, update, delete on table public.coupons to authenticated;
grant select on table public.coupons to service_role;

-- 2.8 public.abandoned_carts
--   anon:          none (save/restore goes through backend /api/cart-reminder)
--   authenticated: /admin AbandonedCartsPage reads (gated by is_admin() RLS)
--   service_role:  backend upsert, restore lookup, cron reminder updates, and post-payment recovery updates
grant select on table public.abandoned_carts to authenticated;
grant select, insert, update on table public.abandoned_carts to service_role;

-- 2.9 public.admins
--   anon:          none (is_admin() is SECURITY DEFINER)
--   authenticated: none (is_admin() is SECURITY DEFINER)
--   service_role:  backend requireAdmin() and send-otp admin check (SELECT only)
grant select on table public.admins to service_role;

-- 2.10 public.customer_addresses
--   anon:          none
--   authenticated: customer address book CRUD (own rows only via user_id = auth.uid() RLS;
--                  BEFORE INSERT trigger limit_customer_addresses() is SECURITY INVOKER and uses caller SELECT)
--   service_role:  none
grant select, insert, update, delete on table public.customer_addresses to authenticated;

-- 2.11 public.customer_profiles
--   anon:          none
--   authenticated: customer profile read & upsert (SELECT, INSERT, UPDATE; own row only via RLS; no DELETE)
--   service_role:  none
grant select, insert, update on table public.customer_profiles to authenticated;

-- 2.12 public.email_optouts
--   anon:          none (unsubscribe goes through backend GET /api/cart-reminder?action=unsubscribe)
--   authenticated: none
--   service_role:  backend cron opt-out check (SELECT) + unsubscribe upsert (INSERT, UPDATE)
grant select, insert, update on table public.email_optouts to service_role;

-- 2.13 public.otp_requests
--   anon:          none
--   authenticated: none
--   service_role:  backend OTP rate-limit checks (SELECT) + request logging (INSERT)
grant select, insert on table public.otp_requests to service_role;

-- ---------------------------------------------------------------------------
-- 3. Sequence Privilege Hardening (USAGE only where verified; no SELECT/UPDATE)
-- ---------------------------------------------------------------------------
revoke all on sequence
  public.order_number_seq,
  public.otp_requests_id_seq,
  public.product_code_seq,
  public.invoice_number_seq
from public, anon, authenticated, service_role;

-- order_number_seq: used by orders.order_number default nextval() on backend service_role inserts
grant usage on sequence public.order_number_seq to service_role;

-- otp_requests_id_seq: identity sequence for backend service_role OTP request inserts
grant usage on sequence public.otp_requests_id_seq to service_role;

-- product_code_seq: used by SECURITY INVOKER BEFORE INSERT trigger set_product_code() on /admin product inserts
-- (service_role has no product-insert path in shreem-backend, so it is not granted USAGE)
grant usage on sequence public.product_code_seq to authenticated;

-- invoice_number_seq: used exclusively inside SECURITY DEFINER public.mark_order_paid()
-- (runs as owner postgres; zero direct application-role grants required)

-- ---------------------------------------------------------------------------
-- 4. Fail-Closed Default Privileges for Role `postgres`
--    Future tables and sequences created by `postgres` in `public` receive
--    zero automatic grants for PUBLIC, anon, authenticated, or service_role.
-- ---------------------------------------------------------------------------
alter default privileges for role postgres in schema public
  revoke all on tables from public, anon, authenticated, service_role;

alter default privileges for role postgres in schema public
  revoke all on sequences from public, anon, authenticated, service_role;

-- Also clear any pre-existing global (schema-less, defaclnamespace = 0) default
-- privilege entries for role `postgres` on tables or sequences if present,
-- without modifying defaults for unrelated owners or schemas.
do $$
begin
  if exists (
    select 1
    from pg_catalog.pg_default_acl d
    cross join lateral pg_catalog.aclexplode(d.defaclacl) a
    where d.defaclrole = 'postgres'::regrole
      and d.defaclnamespace = 0
      and d.defaclobjtype = 'r'
      and (
        a.grantee = 0
        or a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole)
      )
  ) then
    execute 'alter default privileges for role postgres revoke all on tables from public, anon, authenticated, service_role';
  end if;

  if exists (
    select 1
    from pg_catalog.pg_default_acl d
    cross join lateral pg_catalog.aclexplode(d.defaclacl) a
    where d.defaclrole = 'postgres'::regrole
      and d.defaclnamespace = 0
      and d.defaclobjtype = 'S'
      and (
        a.grantee = 0
        or a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole)
      )
  ) then
    execute 'alter default privileges for role postgres revoke all on sequences from public, anon, authenticated, service_role';
  end if;
end $$;
