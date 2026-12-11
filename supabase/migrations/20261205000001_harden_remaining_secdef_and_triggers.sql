-- ===========================================================================
-- Migration: 20261205000001_harden_remaining_secdef_and_triggers.sql
-- Security Hardening (P1 & P2): Remaining SECURITY DEFINER RPCs, ACLs & Triggers
-- ===========================================================================
--
-- Objectives:
-- 1. P1 — RPC & ACL hardening:
--    - Harden public.set_refund_status(text, text) with `set search_path = ''`,
--      revoke PUBLIC/anon/authenticated, and explicitly grant EXECUTE to
--      service_role (fixes Staging pg_default_acl regression).
--    - Harden public.current_customer_email() with `set search_path = ''` and
--      restrict EXECUTE to service_role (called internally by SECURITY DEFINER
--      public.customer_orders() as owner postgres; zero direct client callers).
--    - Harden public.customer_orders() with `set search_path = ''` while
--      preserving authenticated and service_role access.
--    - Clean up public.is_admin() ACL by revoking PUBLIC and explicitly
--      granting EXECUTE to anon, authenticated, and service_role.
-- 2. P2 — Trigger hardening:
--    - Drop orphaned SECURITY DEFINER function public.check_variant_sku_immutable().
--    - Convert pure trigger functions (check_product_code_immutable,
--      check_variant_identity_immutable, set_product_code) to SECURITY INVOKER
--      with `set search_path = ''`.
--    - Harden the remaining 8 SECURITY DEFINER trigger functions with
--      `set search_path = ''` and fully qualified object/catalog references,
--      and revoke unneeded PUBLIC/anon/authenticated EXECUTE grants.
-- 3. Preserve Supabase-managed functions (e.g. public.rls_auto_enable()) and
--    do not alter views or unrelated schema objects.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. P1: Harden public.set_refund_status(text, text) (service_role only)
-- ---------------------------------------------------------------------------
create or replace function public.set_refund_status(
  p_razorpay_refund_id text,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.refunds;
begin
  update public.refunds
     set status = p_status
   where razorpay_refund_id = p_razorpay_refund_id
     and status = 'pending'
  returning * into r;

  if found and p_status = 'failed' then
    update public.orders
       set refunded_amount = greatest(refunded_amount - r.amount, 0)
     where id = r.order_id;
  end if;
end;
$$;

revoke all on function public.set_refund_status(text, text)
  from public, anon, authenticated;
grant execute on function public.set_refund_status(text, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 2. P1: Harden public.current_customer_email() (internal helper / service_role)
-- ---------------------------------------------------------------------------
create or replace function public.current_customer_email()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.lower(email)
  from auth.users
  where id = auth.uid()
    and email_confirmed_at is not null;
$$;

revoke all on function public.current_customer_email()
  from public, anon, authenticated;
grant execute on function public.current_customer_email()
  to service_role;

-- ---------------------------------------------------------------------------
-- 3. P1: Harden public.customer_orders() (authenticated + service_role)
-- ---------------------------------------------------------------------------
create or replace function public.customer_orders()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(o order by o.created_at desc), '[]'::jsonb)
  from (
    select id, order_number, status, customer_name, customer_email, customer_phone, address, items,
           subtotal, discount, coupon_code, shipping, total, refunded_amount, invoice_number, tracking,
           created_at, paid_at, shipped_at
      from public.orders
     where status <> 'pending_payment'
       and auth.uid() is not null
       and (user_id = auth.uid() or pg_catalog.lower(customer_email) = public.current_customer_email())
  ) o;
$$;

revoke all on function public.customer_orders()
  from public, anon;
grant execute on function public.customer_orders()
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. P1: Clean up public.is_admin() ACL (revoke PUBLIC; explicit role grants)
-- ---------------------------------------------------------------------------
revoke all on function public.is_admin()
  from public;
grant execute on function public.is_admin()
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. P2: Drop orphaned SECURITY DEFINER trigger function
-- ---------------------------------------------------------------------------
drop function if exists public.check_variant_sku_immutable();

-- ---------------------------------------------------------------------------
-- 6. P2: Convert genuinely pure trigger functions to SECURITY INVOKER
-- ---------------------------------------------------------------------------
create or replace function public.check_product_code_immutable()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.product_code is distinct from old.product_code then
    raise exception 'product_code is immutable and cannot be modified after product creation'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create or replace function public.check_variant_identity_immutable()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'Variant ID is immutable' using errcode = 'check_violation';
  end if;
  if new.sku is distinct from old.sku then
    raise exception 'SKU is immutable and cannot be modified after variant creation' using errcode = 'check_violation';
  end if;
  if new.product_id is distinct from old.product_id then
    raise exception 'Product reference is immutable on variants' using errcode = 'check_violation';
  end if;
  if new.color_id is distinct from old.color_id then
    raise exception 'Color reference is immutable on variants' using errcode = 'check_violation';
  end if;
  if new.size_id is distinct from old.size_id then
    raise exception 'Size reference is immutable on variants' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create or replace function public.set_product_code()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  seq_val bigint;
begin
  if new.product_code is not null then
    raise exception 'Manual specification of product_code is not permitted. Product Code is backend-generated.'
      using errcode = 'check_violation';
  end if;

  seq_val := pg_catalog.nextval('public.product_code_seq');
  new.product_code := 'PRD' || pg_catalog.lpad(seq_val::text, greatest(5, pg_catalog.length(seq_val::text)), '0');
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. P2: Harden remaining SECURITY DEFINER trigger functions (search_path = '')
-- ---------------------------------------------------------------------------
create or replace function public.check_color_code_immutable()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.code is distinct from old.code then
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'product_variants' and column_name = 'color_id'
    ) then
      if exists (select 1 from public.product_variants where color_id = old.id) then
        raise exception 'Color code is immutable once used in a variant/SKU' using errcode = 'check_violation';
      end if;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.check_color_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'product_variants' and column_name = 'color_id'
  ) then
    if exists (select 1 from public.product_variants where color_id = old.id) then
      raise exception 'Referenced colors cannot be physically deleted' using errcode = 'foreign_key_violation';
    end if;
  end if;
  return old;
end;
$$;

create or replace function public.check_size_code_immutable()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.code is distinct from old.code then
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'product_variants' and column_name = 'size_id'
    ) then
      if exists (select 1 from public.product_variants where size_id = old.id) then
        raise exception 'Size code is immutable once used in a variant/SKU' using errcode = 'check_violation';
      end if;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.check_size_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'product_variants' and column_name = 'size_id'
  ) then
    if exists (select 1 from public.product_variants where size_id = old.id) then
      raise exception 'Referenced sizes cannot be physically deleted' using errcode = 'foreign_key_violation';
    end if;
  end if;
  return old;
end;
$$;

create or replace function public.check_variant_master_data_on_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product record;
  v_color record;
  v_size record;
  v_expected_sku text;
begin
  select id, product_code, is_active into v_product
  from public.products
  where id = new.product_id;

  if not found then
    raise exception 'Product % does not exist', new.product_id using errcode = 'foreign_key_violation';
  end if;

  if v_product.product_code is null then
    raise exception 'Product % has no product code assigned', new.product_id using errcode = 'check_violation';
  end if;

  select id, code, is_active into v_color
  from public.colors
  where id = new.color_id;

  if not found then
    raise exception 'Color % does not exist', new.color_id using errcode = 'foreign_key_violation';
  end if;

  if not v_color.is_active then
    raise exception 'Cannot assign inactive color % to a new variant', v_color.code using errcode = 'check_violation';
  end if;

  select id, code, is_active into v_size
  from public.sizes
  where id = new.size_id;

  if not found then
    raise exception 'Size % does not exist', new.size_id using errcode = 'foreign_key_violation';
  end if;

  if not v_size.is_active then
    raise exception 'Cannot assign inactive size % to a new variant', v_size.code using errcode = 'check_violation';
  end if;

  v_expected_sku := v_product.product_code || '-' || v_color.code || '-' || v_size.code;

  if new.sku is null or pg_catalog.length(pg_catalog.btrim(new.sku)) = 0 then
    new.sku := v_expected_sku;
  elsif new.sku <> v_expected_sku then
    raise exception 'SKU mismatch: client-supplied SKU "%" does not match authoritative SKU "%"',
      new.sku, v_expected_sku using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create or replace function public.check_variant_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'order_items' and column_name = 'variant_id'
  ) then
    if exists (select 1 from public.order_items where variant_id = old.id) then
      raise exception 'Cannot delete variant with historical order items. Deactivate variant instead.' using errcode = 'check_violation';
    end if;
  end if;

  if exists (
    select 1 from public.variant_inventory where variant_id = old.id and quantity > 0
  ) then
    raise exception 'Cannot delete variant with positive inventory. Adjust inventory to zero or deactivate variant.' using errcode = 'check_violation';
  end if;

  return old;
end;
$$;

create or replace function public.init_variant_inventory()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.variant_inventory (variant_id, quantity)
  values (new.id, 0)
  on conflict (variant_id) do nothing;
  return new;
end;
$$;

create or replace function public.sync_order_items()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  item jsonb;
begin
  if tg_op = 'UPDATE' then
    delete from public.order_items where order_id = new.id;
  end if;

  if new.items is not null and pg_catalog.jsonb_typeof(new.items) = 'array' then
    for item in select * from pg_catalog.jsonb_array_elements(new.items) loop
      insert into public.order_items (
        order_id,
        product_id,
        variant_id,
        sku,
        product_name,
        color_name,
        size_name,
        quantity,
        unit_price,
        hsn,
        image
      ) values (
        new.id,
        (item->>'product_id')::uuid,
        nullif(item->>'variant_id', '')::uuid,
        item->>'sku',
        coalesce(item->>'name', item->>'product_name', 'Product'),
        item->>'color',
        item->>'size',
        coalesce((item->>'quantity')::integer, 1),
        coalesce((item->>'price')::integer, 0),
        item->>'hsn',
        item->>'image'
      );
    end loop;
  end if;

  return new;
end;
$$;

-- Revoke unneeded PUBLIC/anon/authenticated EXECUTE on trigger functions
revoke all on function public.check_product_code_immutable() from public, anon, authenticated;
revoke all on function public.check_variant_identity_immutable() from public, anon, authenticated;
revoke all on function public.set_product_code() from public, anon, authenticated;
revoke all on function public.check_color_code_immutable() from public, anon, authenticated;
revoke all on function public.check_color_deletion() from public, anon, authenticated;
revoke all on function public.check_size_code_immutable() from public, anon, authenticated;
revoke all on function public.check_size_deletion() from public, anon, authenticated;
revoke all on function public.check_variant_master_data_on_insert() from public, anon, authenticated;
revoke all on function public.check_variant_deletion() from public, anon, authenticated;
revoke all on function public.init_variant_inventory() from public, anon, authenticated;
revoke all on function public.sync_order_items() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. Defensive Overload Sweep for P1 backend-only functions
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
        'set_refund_status',
        'current_customer_email'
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
