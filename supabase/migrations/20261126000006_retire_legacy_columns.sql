-- ===========================================================================
-- Migration: 20261126000006_retire_legacy_columns.sql
-- Phase 9 — Legacy Column Retirement (TD-15, TD-16, TD-17, TD-19)
-- ===========================================================================
--
-- Objective:
-- Permanently drop obsolete product-level columns:
--   1. public.products.stock  -> Retired in favor of public.variant_inventory.quantity
--   2. public.products.sizes  -> Retired in favor of public.product_variants referencing public.sizes
--   3. public.products.colors -> Retired in favor of public.product_variants referencing public.colors
--
-- Prerequisites Satisfied:
-- - Storefront uses relational variants (TD-12).
-- - Cart uses variant identifiers (TD-13).
-- - Checkout & Order lifecycle use variant identifiers and relational snapshots (TD-14).
-- - Payment (mark_order_paid) and cancellation (cancel_order) operate exclusively against variant_inventory (TD-08, TD-15).
-- - Admin product & inventory management operates exclusively via normalized entities (TD-10, TD-11).
-- - Dashboard reporting derives low stock and totals exclusively from variant_inventory (TD-15).
-- - Database views (public.product_inventory_summaries) aggregate variant inventory directly.
-- - No triggers, views, RLS policies, or constraints reference the retiring columns.
--
-- Explicitly Excluded (TD-16 16.2):
-- - No legacy stock staging, reconciliation, or preservation tables.
-- - No conservation invariant calculations.
-- ===========================================================================

-- 1. Drop obsolete columns from public.products idempotently
alter table public.products
  drop column if exists stock,
  drop column if exists sizes,
  drop column if exists colors;

-- Add comment documenting normalized architecture status
comment on table public.products is 'Normalized product catalogue root table. Variant attributes and inventory are managed in product_variants and variant_inventory.';
