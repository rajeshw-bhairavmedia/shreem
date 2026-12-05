-- ===========================================================================
-- Migration: 20261205000003_harden_normalization_table_acls.sql
-- Security Hardening (P3 Follow-Up): Normalization Table ACL Least Privilege
-- & Redundant order_items Policy Cleanup
-- ===========================================================================
--
-- Objectives:
-- 1. Eliminate residual non-DML privileges (TRUNCATE, REFERENCES, TRIGGER,
--    MAINTAIN) and over-broad DML grants on the 4 normalization tables that
--    were outside the 13-table scope of 20261205000002:
--      - public.colors
--      - public.sizes
--      - public.product_variants
--      - public.order_items
-- 2. Apply the approved least-privilege table ACL matrix while preserving
--    strict customer/admin separation within the shared `authenticated` role
--    via existing `public.is_admin()` RLS policies:
--      - `PUBLIC` receives zero privileges on all 4 tables.
--      - `anon` receives SELECT only on colors, sizes, and product_variants,
--        and zero privileges on order_items.
--      - `authenticated` receives SELECT/INSERT/UPDATE/DELETE on colors and
--        sizes, SELECT/UPDATE/DELETE (no INSERT) on product_variants, and
--        zero privileges on order_items.
--      - `service_role` receives SELECT/INSERT/UPDATE/DELETE on colors,
--        sizes, and product_variants, and SELECT-only on order_items.
-- 3. Drop only the redundant RLS policy "Admins can view all order items" on
--    public.order_items (fully superseded by "Admins can manage order items"
--    FOR ALL).
--
-- Out of scope (intentionally untouched):
-- - Table ownership, column-level grants, RLS enablement / FORCE RLS flags.
-- - All other RLS policies on colors, sizes, product_variants, order_items.
-- - All sequences and default privileges (already hardened in 20261205000002).
-- - All trigger functions, RPCs, views, and application code.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. Revoke all existing privileges on the 4 normalization tables
--    (removes TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, and excess DML from
--    PUBLIC, anon, authenticated, and service_role; preserves owner postgres)
-- ---------------------------------------------------------------------------
revoke all on table
  public.colors,
  public.sizes,
  public.product_variants,
  public.order_items
from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Explicit Least-Privilege Table Grants
-- ---------------------------------------------------------------------------

-- 2.1 public.colors
--   anon:          storefront active color reads (RLS: is_active or is_admin())
--   authenticated: storefront reads + /admin Master Data fallback CRUD (writes gated by is_admin() RLS)
--   service_role:  shreem-backend /api/admin-colors CRUD + variant/inventory/cart lookups
grant select on table public.colors to anon;
grant select, insert, update, delete on table public.colors to authenticated, service_role;

-- 2.2 public.sizes
--   anon:          storefront active size reads (RLS: is_active or is_admin())
--   authenticated: storefront reads + /admin Master Data fallback CRUD (writes gated by is_admin() RLS)
--   service_role:  shreem-backend /api/admin-sizes CRUD + variant/inventory/cart lookups
grant select on table public.sizes to anon;
grant select, insert, update, delete on table public.sizes to authenticated, service_role;

-- 2.3 public.product_variants
--   anon:          storefront active variant reads (RLS: active variant of active product)
--   authenticated: storefront & /admin reads + /admin fallback UPDATE/DELETE (gated by is_admin() RLS);
--                  no INSERT because variant creation is strictly backend-only via POST /api/admin-variants
--   service_role:  shreem-backend /api/admin-variants CRUD + inventory/master-data/cart lookups
grant select on table public.product_variants to anon;
grant select, update, delete on table public.product_variants to authenticated;
grant select, insert, update, delete on table public.product_variants to service_role;

-- 2.4 public.order_items
--   anon:          none
--   authenticated: none (zero frontend callers; customers read orders via SECURITY DEFINER customer_orders())
--   service_role:  SELECT only (variant deletion guard in admin-variants.ts; row sync runs via
--                  SECURITY DEFINER trigger sync_order_items() as owner postgres, and cascade deletes
--                  from public.orders execute as table owner postgres)
grant select on table public.order_items to service_role;

-- ---------------------------------------------------------------------------
-- 3. Redundant RLS Policy Cleanup on public.order_items
--    "Admins can manage order items" (FOR ALL) already grants admins SELECT;
--    "Customers can view their own order items" (FOR SELECT) is preserved.
-- ---------------------------------------------------------------------------
drop policy if exists "Admins can view all order items" on public.order_items;
