-- Phase 4: Authoritative Variant Inventory and Atomic Stock Operations
--
-- TD-08: Variant Inventory Architecture
-- TD-09: Transactional Database Operations
-- TD-17: Database Security and Integrity
-- TD-18: Concurrency and Reliability
-- TD-19: Testing and Verification
--
-- Establishes:
-- 1. Complete public.variant_inventory schema alignment (id, variant_id, quantity, created_at, updated_at).
-- 2. Non-negative stock constraint (quantity >= 0) and 1:1 foreign key to product_variants.
-- 3. Transactional zero-inventory initialization on variant creation.
-- 4. Atomic administrative stock updates via public.set_variant_inventory().
-- 5. Concurrency-safe atomic stock deduction with overselling prevention via public.deduct_variant_inventory().
-- 6. Atomic stock restoration via public.restore_variant_inventory().
-- 7. Batch transactional operations: public.deduct_variants_inventory() and public.restore_variants_inventory().

-- ---------------------------------------------------------------------------
-- 1. Schema Alignment on public.variant_inventory
-- ---------------------------------------------------------------------------
alter table public.variant_inventory
  add column if not exists id uuid default gen_random_uuid();

alter table public.variant_inventory
  add column if not exists created_at timestamptz not null default now();

-- Ensure all existing rows have an id
update public.variant_inventory
set id = gen_random_uuid()
where id is null;

alter table public.variant_inventory
  alter column id set not null;

-- Ensure unique constraint on id
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'variant_inventory_id_key' and conrelid = 'public.variant_inventory'::regclass
  ) then
    alter table public.variant_inventory add constraint variant_inventory_id_key unique (id);
  end if;
end $$;

-- Ensure non-negative quantity constraint exists with explicit name
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'variant_inventory_quantity_nonnegative' and conrelid = 'public.variant_inventory'::regclass
  ) then
    alter table public.variant_inventory
      add constraint variant_inventory_quantity_nonnegative check (quantity >= 0);
  end if;
end $$;

comment on table public.variant_inventory is 'Authoritative source of current variant stock. Exactly one record per variant, quantity >= 0.';
comment on column public.variant_inventory.id is 'Unique inventory record identifier.';
comment on column public.variant_inventory.variant_id is 'Foreign key referencing product_variants(id) with 1:1 relationship.';
comment on column public.variant_inventory.quantity is 'Current on-hand available stock. Authoritative and non-negative.';

-- ---------------------------------------------------------------------------
-- 2. Variant Creation Transaction Guarantee (TD-08 8.3 & TD-09 9.2)
-- ---------------------------------------------------------------------------
-- Update create_product_variant to guarantee variant_inventory row initialization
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
set search_path = public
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

  -- Explicitly guarantee variant_inventory initialization within same transaction (TD-08 8.3 & TD-09 9.2)
  insert into public.variant_inventory (variant_id, quantity)
  values (v_variant.id, 0)
  on conflict (variant_id) do nothing;

  return v_variant;
end;
$$;

grant execute on function public.create_product_variant to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Administrative Stock Update RPC (TD-08 8.6 & TD-10 10.6)
-- ---------------------------------------------------------------------------
create or replace function public.set_variant_inventory(
  p_variant_id uuid,
  p_quantity integer
)
returns public.variant_inventory
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.variant_inventory;
begin
  if p_quantity is null or p_quantity < 0 then
    raise exception 'Inventory quantity must be a non-negative integer' using errcode = 'check_violation';
  end if;

  if not exists (select 1 from public.product_variants where id = p_variant_id) then
    raise exception 'Variant % not found', p_variant_id using errcode = 'P0002';
  end if;

  insert into public.variant_inventory (variant_id, quantity, updated_at)
  values (p_variant_id, p_quantity, now())
  on conflict (variant_id) do update
  set quantity = excluded.quantity,
      updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

grant execute on function public.set_variant_inventory to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Atomic Stock Deduction RPC (TD-08 8.7, TD-09 9.4, TD-18 18.3)
-- ---------------------------------------------------------------------------
create or replace function public.deduct_variant_inventory(
  p_variant_id uuid,
  p_quantity integer
)
returns public.variant_inventory
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.variant_inventory;
  v_current integer;
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Deduction quantity must be a positive integer' using errcode = 'check_violation';
  end if;

  -- Atomic conditional deduction preventing overselling
  update public.variant_inventory
  set quantity = quantity - p_quantity,
      updated_at = now()
  where variant_id = p_variant_id
    and quantity >= p_quantity
  returning * into v_row;

  if found then
    return v_row;
  end if;

  -- If update did not find or match: determine exact failure reason
  select quantity into v_current
  from public.variant_inventory
  where variant_id = p_variant_id;

  if not found then
    raise exception 'Variant % not found in inventory', p_variant_id using errcode = 'P0002';
  end if;

  raise exception 'Insufficient stock for variant %: requested %, available %',
    p_variant_id, p_quantity, v_current using errcode = 'check_violation';
end;
$$;

grant execute on function public.deduct_variant_inventory to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Atomic Stock Restoration RPC (TD-08 8.6, TD-09 9.5, TD-18 18.4)
-- ---------------------------------------------------------------------------
create or replace function public.restore_variant_inventory(
  p_variant_id uuid,
  p_quantity integer
)
returns public.variant_inventory
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.variant_inventory;
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Restoration quantity must be a positive integer' using errcode = 'check_violation';
  end if;

  if not exists (select 1 from public.product_variants where id = p_variant_id) then
    raise exception 'Variant % not found', p_variant_id using errcode = 'P0002';
  end if;

  update public.variant_inventory
  set quantity = quantity + p_quantity,
      updated_at = now()
  where variant_id = p_variant_id
  returning * into v_row;

  if not found then
    insert into public.variant_inventory (variant_id, quantity, updated_at)
    values (p_variant_id, p_quantity, now())
    returning * into v_row;
  end if;

  return v_row;
end;
$$;

grant execute on function public.restore_variant_inventory to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Batch Stock Operations (Atomic Checkout & Cancellation)
-- ---------------------------------------------------------------------------
create or replace function public.deduct_variants_inventory(
  p_items jsonb
)
returns setof public.variant_inventory
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_variant_id uuid;
  v_qty integer;
  v_row public.variant_inventory;
begin
  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'Items array must not be empty' using errcode = 'check_violation';
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_variant_id := (v_item->>'variant_id')::uuid;
    v_qty := (v_item->>'quantity')::integer;

    v_row := public.deduct_variant_inventory(v_variant_id, v_qty);
    return next v_row;
  end loop;

  return;
end;
$$;

grant execute on function public.deduct_variants_inventory to authenticated, service_role;

create or replace function public.restore_variants_inventory(
  p_items jsonb
)
returns setof public.variant_inventory
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_variant_id uuid;
  v_qty integer;
  v_row public.variant_inventory;
begin
  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'Items array must not be empty' using errcode = 'check_violation';
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_variant_id := (v_item->>'variant_id')::uuid;
    v_qty := (v_item->>'quantity')::integer;

    v_row := public.restore_variant_inventory(v_variant_id, v_qty);
    return next v_row;
  end loop;

  return;
end;
$$;

grant execute on function public.restore_variants_inventory to authenticated, service_role;
