-- ===========================================================================
-- Migration: 20261205000000_harden_privileged_rpcs.sql
-- Security Hardening: Backend-Only Privileged RPC Model & SECURITY DEFINER Audit
-- ===========================================================================
--
-- Objectives:
-- 1. Enforce a backend-only execution model for privileged inventory, variant
--    creation, and payment confirmation RPCs:
--      - public.create_product_variant(uuid, uuid, uuid, boolean, integer)
--      - public.set_variant_inventory(uuid, integer)
--      - public.deduct_variant_inventory(uuid, integer)
--      - public.restore_variant_inventory(uuid, integer)
--      - public.deduct_variants_inventory(jsonb)
--      - public.restore_variants_inventory(jsonb)
--      - public.mark_order_paid(text, text)
-- 2. Revoke EXECUTE from PUBLIC (including implicit defaults), anon, and
--    authenticated across all signatures and any overloads in public schema;
--    grant EXECUTE exclusively to service_role.
-- 3. Harden SECURITY DEFINER functions with `set search_path = ''` and fully
--    qualified schema/catalog object references.
-- 4. Harden related authorization/lifecycle functions (public.is_admin,
--    public.cancel_order) while preserving legitimate admin and customer flows.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. Harden public.is_admin() (preserves anon/authenticated RLS & AdminApp)
-- ---------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.admins
    where user_id = auth.uid()
  );
$$;

-- ---------------------------------------------------------------------------
-- 2. Harden public.create_product_variant() (backend-only)
-- ---------------------------------------------------------------------------
create or replace function public.create_product_variant(
  p_product_id uuid,
  p_color_id uuid,
  p_size_id uuid,
  p_is_active boolean default true,
  p_sort_order integer default 0
)
returns public.product_variants
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_variant public.product_variants;
begin
  insert into public.product_variants (
    product_id,
    color_id,
    size_id,
    is_active,
    sort_order
  )
  values (
    p_product_id,
    p_color_id,
    p_size_id,
    coalesce(p_is_active, true),
    coalesce(p_sort_order, 0)
  )
  returning * into v_variant;

  -- Explicitly guarantee variant_inventory initialization within same transaction
  insert into public.variant_inventory (variant_id, quantity)
  values (v_variant.id, 0)
  on conflict (variant_id) do nothing;

  return v_variant;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Harden public.set_variant_inventory() (backend-only)
-- ---------------------------------------------------------------------------
create or replace function public.set_variant_inventory(
  p_variant_id uuid,
  p_quantity integer
)
returns public.variant_inventory
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.variant_inventory;
begin
  if p_quantity is null or p_quantity < 0 then
    raise exception 'Inventory quantity must be a non-negative integer'
      using errcode = 'check_violation';
  end if;

  if not exists (
    select 1 from public.product_variants where id = p_variant_id
  ) then
    raise exception 'Variant % not found', p_variant_id
      using errcode = 'P0002';
  end if;

  insert into public.variant_inventory (variant_id, quantity, updated_at)
  values (p_variant_id, p_quantity, pg_catalog.now())
  on conflict (variant_id) do update
  set quantity = excluded.quantity,
      updated_at = pg_catalog.now()
  returning * into v_row;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Harden public.deduct_variant_inventory() (backend-only)
-- ---------------------------------------------------------------------------
create or replace function public.deduct_variant_inventory(
  p_variant_id uuid,
  p_quantity integer
)
returns public.variant_inventory
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.variant_inventory;
  v_current integer;
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Deduction quantity must be a positive integer'
      using errcode = 'check_violation';
  end if;

  -- Atomic conditional deduction preventing overselling
  update public.variant_inventory
  set quantity = quantity - p_quantity,
      updated_at = pg_catalog.now()
  where variant_id = p_variant_id
    and quantity >= p_quantity
  returning * into v_row;

  if found then
    return v_row;
  end if;

  -- Determine exact failure reason
  select quantity into v_current
  from public.variant_inventory
  where variant_id = p_variant_id;

  if not found then
    raise exception 'Variant % not found in inventory', p_variant_id
      using errcode = 'P0002';
  end if;

  raise exception 'Insufficient stock for variant %: requested %, available %',
    p_variant_id, p_quantity, v_current
    using errcode = 'check_violation';
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Harden public.restore_variant_inventory() (backend-only)
-- ---------------------------------------------------------------------------
create or replace function public.restore_variant_inventory(
  p_variant_id uuid,
  p_quantity integer
)
returns public.variant_inventory
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.variant_inventory;
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Restoration quantity must be a positive integer'
      using errcode = 'check_violation';
  end if;

  if not exists (
    select 1 from public.product_variants where id = p_variant_id
  ) then
    raise exception 'Variant % not found', p_variant_id
      using errcode = 'P0002';
  end if;

  update public.variant_inventory
  set quantity = quantity + p_quantity,
      updated_at = pg_catalog.now()
  where variant_id = p_variant_id
  returning * into v_row;

  if not found then
    insert into public.variant_inventory (variant_id, quantity, updated_at)
    values (p_variant_id, p_quantity, pg_catalog.now())
    returning * into v_row;
  end if;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Harden public.deduct_variants_inventory() (backend-only)
-- ---------------------------------------------------------------------------
create or replace function public.deduct_variants_inventory(
  p_items jsonb
)
returns setof public.variant_inventory
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item jsonb;
  v_variant_id uuid;
  v_qty integer;
  v_row public.variant_inventory;
begin
  if p_items is null
     or pg_catalog.jsonb_typeof(p_items) <> 'array'
     or pg_catalog.jsonb_array_length(p_items) = 0
  then
    raise exception 'Items array must not be empty'
      using errcode = 'check_violation';
  end if;

  for v_item in select * from pg_catalog.jsonb_array_elements(p_items)
  loop
    v_variant_id := (v_item ->> 'variant_id')::uuid;
    v_qty := (v_item ->> 'quantity')::integer;

    v_row := public.deduct_variant_inventory(v_variant_id, v_qty);
    return next v_row;
  end loop;

  return;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Harden public.restore_variants_inventory() (backend-only)
-- ---------------------------------------------------------------------------
create or replace function public.restore_variants_inventory(
  p_items jsonb
)
returns setof public.variant_inventory
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item jsonb;
  v_variant_id uuid;
  v_qty integer;
  v_row public.variant_inventory;
begin
  if p_items is null
     or pg_catalog.jsonb_typeof(p_items) <> 'array'
     or pg_catalog.jsonb_array_length(p_items) = 0
  then
    raise exception 'Items array must not be empty'
      using errcode = 'check_violation';
  end if;

  for v_item in select * from pg_catalog.jsonb_array_elements(p_items)
  loop
    v_variant_id := (v_item ->> 'variant_id')::uuid;
    v_qty := (v_item ->> 'quantity')::integer;

    v_row := public.restore_variant_inventory(v_variant_id, v_qty);
    return next v_row;
  end loop;

  return;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Harden public.mark_order_paid() (backend-only)
-- ---------------------------------------------------------------------------
create or replace function public.mark_order_paid(
  p_razorpay_order_id text,
  p_payment_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  item jsonb;
  v_variant_id uuid;
  v_quantity integer;
begin
  if p_razorpay_order_id is null or pg_catalog.btrim(p_razorpay_order_id) = '' then
    raise exception 'p_razorpay_order_id is required'
      using errcode = 'check_violation';
  end if;

  if p_payment_id is null or pg_catalog.btrim(p_payment_id) = '' then
    raise exception 'p_payment_id is required'
      using errcode = 'check_violation';
  end if;

  -- Atomically transition order from 'pending_payment' to 'paid' (idempotent first-caller-wins)
  update public.orders
     set status = 'paid',
         paid_at = pg_catalog.now(),
         razorpay_payment_id = p_payment_id,
         invoice_number = 'INV-' || pg_catalog.lpad(pg_catalog.nextval('public.invoice_number_seq')::text, 5, '0')
   where razorpay_order_id = p_razorpay_order_id
     and status = 'pending_payment'
  returning * into o;

  if not found then
    select * into o
    from public.orders
    where razorpay_order_id = p_razorpay_order_id;

    if not found then
      return null;
    end if;

    -- Duplicate callback / already processed: do not deduct stock again
    return pg_catalog.jsonb_build_object('order', pg_catalog.to_jsonb(o), 'newly_paid', false);
  end if;

  -- Deduct variant stock atomically for each line item exclusively from variant_inventory
  for item in select * from pg_catalog.jsonb_array_elements(o.items)
  loop
    v_variant_id := nullif(item ->> 'variant_id', '')::uuid;
    v_quantity := coalesce((item ->> 'quantity')::integer, 1);

    if v_variant_id is not null then
      perform public.deduct_variant_inventory(v_variant_id, v_quantity);
    end if;
  end loop;

  if o.coupon_code is not null then
    update public.coupons
       set used_count = used_count + 1
     where code = o.coupon_code;
  end if;

  return pg_catalog.jsonb_build_object('order', pg_catalog.to_jsonb(o), 'newly_paid', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Harden public.cancel_order() (admin browser RPC + trusted service_role)
-- ---------------------------------------------------------------------------
create or replace function public.cancel_order(p_order_id uuid)
returns public.orders
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  item jsonb;
  v_variant_id uuid;
  v_quantity integer;
begin
  if not public.is_admin()
     and coalesce(pg_catalog.current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     and coalesce(pg_catalog.current_setting('role', true), '') <> 'service_role'
  then
    raise exception 'Only admins can cancel orders'
      using errcode = '42501';
  end if;

  -- Gated transition: only paid or shipped orders can be cancelled (idempotent)
  update public.orders
     set status = 'cancelled'
   where id = p_order_id
     and status in ('paid', 'shipped')
  returning * into o;

  if not found then
    raise exception 'Only paid or shipped orders can be cancelled';
  end if;

  -- Restore variant stock atomically for each line item
  for item in select * from pg_catalog.jsonb_array_elements(o.items)
  loop
    v_variant_id := nullif(item ->> 'variant_id', '')::uuid;
    v_quantity := coalesce((item ->> 'quantity')::integer, 1);

    if v_variant_id is not null then
      perform public.restore_variant_inventory(v_variant_id, v_quantity);
    end if;
  end loop;

  return o;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Explicit Privilege Tightening (Revoke PUBLIC, anon, authenticated;
--     Grant ONLY to service_role for backend-only privileged RPCs)
-- ---------------------------------------------------------------------------
revoke all on function public.create_product_variant(uuid, uuid, uuid, boolean, integer)
  from public, anon, authenticated;
grant execute on function public.create_product_variant(uuid, uuid, uuid, boolean, integer)
  to service_role;

revoke all on function public.set_variant_inventory(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.set_variant_inventory(uuid, integer)
  to service_role;

revoke all on function public.deduct_variant_inventory(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.deduct_variant_inventory(uuid, integer)
  to service_role;

revoke all on function public.restore_variant_inventory(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.restore_variant_inventory(uuid, integer)
  to service_role;

revoke all on function public.deduct_variants_inventory(jsonb)
  from public, anon, authenticated;
grant execute on function public.deduct_variants_inventory(jsonb)
  to service_role;

revoke all on function public.restore_variants_inventory(jsonb)
  from public, anon, authenticated;
grant execute on function public.restore_variants_inventory(jsonb)
  to service_role;

revoke all on function public.mark_order_paid(text, text)
  from public, anon, authenticated;
grant execute on function public.mark_order_paid(text, text)
  to service_role;

-- Related admin-only RPC (enforces public.is_admin() or service_role internally)
revoke all on function public.cancel_order(uuid)
  from public, anon;
grant execute on function public.cancel_order(uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 11. Defensive Overload Sweep: Ensure NO overload of the 7 backend-only
--     functions in public schema remains executable by PUBLIC, anon, or authenticated
-- ---------------------------------------------------------------------------
do $$
declare
  v_proc record;
begin
  for v_proc in
    select p.oid::regprocedure as sig
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = any (array[
        'create_product_variant',
        'set_variant_inventory',
        'deduct_variant_inventory',
        'restore_variant_inventory',
        'deduct_variants_inventory',
        'restore_variants_inventory',
        'mark_order_paid'
      ])
  loop
    execute pg_catalog.format(
      'revoke all on function %s from public, anon, authenticated',
      v_proc.sig
    );
    execute pg_catalog.format(
      'grant execute on function %s to service_role',
      v_proc.sig
    );
  end loop;
end $$;
