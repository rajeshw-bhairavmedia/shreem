-- Migration: 20261126000005_retire_legacy_dependencies.sql
-- Description: Phase 8 — Dashboard and Remaining Application Dependencies
-- Objectives:
-- 1. Remove all legacy products.stock mutations from mark_order_paid() and cancel_order().
-- 2. Ensure order payment confirmation and order cancellation operate exclusively on variant_inventory.
-- 3. Provide public.product_inventory_summaries view deriving stock totals and low-stock alerts from variant_inventory.
-- 4. Eliminate database runtime dependencies on legacy products.stock, products.sizes, products.colors.

-- ---------------------------------------------------------------------------
-- 1. Authoritative mark_order_paid without writing to products.stock (TD-15 15.3, TD-08 8.7)
-- ---------------------------------------------------------------------------
create or replace function public.mark_order_paid(
  p_razorpay_order_id text,
  p_payment_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  item jsonb;
  v_variant_id uuid;
  v_quantity integer;
begin
  -- Atomically transition order from 'pending_payment' to 'paid' (idempotent first-caller-wins)
  update public.orders
     set status = 'paid',
         paid_at = now(),
         razorpay_payment_id = p_payment_id,
         invoice_number = 'INV-' || lpad(nextval('public.invoice_number_seq')::text, 5, '0')
   where razorpay_order_id = p_razorpay_order_id and status = 'pending_payment'
  returning * into o;

  if not found then
    select * into o from public.orders where razorpay_order_id = p_razorpay_order_id;
    if not found then
      return null;
    end if;
    -- Duplicate callback / already processed: do not deduct stock again (TD-14 14.4, TD-18 18.4)
    return jsonb_build_object('order', to_jsonb(o), 'newly_paid', false);
  end if;

  -- Deduct variant stock atomically for each line item exclusively from variant_inventory (TD-08 8.7, TD-15 15.3)
  for item in select * from jsonb_array_elements(o.items) loop
    v_variant_id := nullif(item ->> 'variant_id', '')::uuid;
    v_quantity := coalesce((item ->> 'quantity')::integer, 1);

    if v_variant_id is not null then
      -- Authoritative variant-level deduction; fails and rolls back transaction if insufficient stock
      perform public.deduct_variant_inventory(v_variant_id, v_quantity);
    end if;
    -- Note: No writes to legacy products.stock column (TD-15 15.3)
  end loop;

  if o.coupon_code is not null then
    update public.coupons set used_count = used_count + 1 where code = o.coupon_code;
  end if;

  return jsonb_build_object('order', to_jsonb(o), 'newly_paid', true);
end;
$$;

revoke execute on function public.mark_order_paid(text, text) from public, anon;
grant execute on function public.mark_order_paid(text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Authoritative cancel_order without writing to products.stock (TD-15 15.3, TD-08 8.6)
-- ---------------------------------------------------------------------------
create or replace function public.cancel_order(p_order_id uuid)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  item jsonb;
  v_variant_id uuid;
  v_quantity integer;
begin
  if not public.is_admin() then
    raise exception 'Only admins can cancel orders';
  end if;

  -- Gated transition: only paid or shipped orders can be cancelled (TD-14 14.5)
  -- Already cancelled or pending_payment orders will fail here, preventing repeated restoration
  update public.orders
     set status = 'cancelled'
   where id = p_order_id and status in ('paid', 'shipped')
  returning * into o;

  if not found then
    raise exception 'Only paid or shipped orders can be cancelled';
  end if;

  -- Restore variant stock atomically for each line item exclusively to variant_inventory (TD-09 9.5, TD-18 18.4, TD-15 15.3)
  for item in select * from jsonb_array_elements(o.items) loop
    v_variant_id := nullif(item ->> 'variant_id', '')::uuid;
    v_quantity := coalesce((item ->> 'quantity')::integer, 1);

    if v_variant_id is not null then
      -- Authoritative variant-level restoration
      perform public.restore_variant_inventory(v_variant_id, v_quantity);
    end if;
    -- Note: No writes to legacy products.stock column (TD-15 15.3)
  end loop;

  return o;
end;
$$;

revoke execute on function public.cancel_order(uuid) from public, anon;
grant execute on function public.cancel_order(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Product Inventory Summaries View (TD-15 15.2, TD-08 8.1)
-- ---------------------------------------------------------------------------
create or replace view public.product_inventory_summaries as
select
  p.id as product_id,
  p.product_code,
  p.name as product_name,
  p.is_active as is_product_active,
  coalesce(count(v.id) filter (where v.is_active), 0)::integer as active_variant_count,
  coalesce(sum(vi.quantity) filter (where v.is_active), 0)::integer as total_stock,
  coalesce(count(v.id) filter (where v.is_active and vi.quantity <= 3), 0)::integer as low_stock_variant_count,
  coalesce(bool_or(v.is_active and vi.quantity <= 3), false) as has_low_stock
from public.products p
left join public.product_variants v on v.product_id = p.id
left join public.variant_inventory vi on vi.variant_id = v.id
group by p.id, p.product_code, p.name, p.is_active;

comment on view public.product_inventory_summaries is 'Authoritative product-level inventory summaries aggregated from normalized variants and variant_inventory.';

grant select on public.product_inventory_summaries to anon, authenticated, service_role;
