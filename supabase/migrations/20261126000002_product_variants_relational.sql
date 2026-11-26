-- Phase 3: Relational Product Variants and Authoritative Backend SKU Generation
--
-- TD-06: Product Variant Architecture
-- TD-07: SKU Architecture and Generation
-- TD-09: Transactional Database Operations
-- TD-17: Database Security and Integrity
-- TD-18: Concurrency and Reliability
--
-- Establishes:
-- 1. Relational foreign keys (color_id, size_id) referencing public.colors and public.sizes.
-- 2. Strict unique constraint on (product_id, color_id, size_id) representing explicit combinations.
-- 3. Globally unique, immutable SKUs adhering to format: PRODUCT_CODE-COLOR_CODE-SIZE_CODE.
-- 4. Active status validation for master data on variant insertion.
-- 5. Complete variant identity immutability (id, product_id, color_id, size_id, sku).
-- 6. Referential protection on variant deletion (historical order items & positive inventory guard).
-- 7. Transactional RPC helper public.create_product_variant().

-- ---------------------------------------------------------------------------
-- 1. Relational Columns on public.product_variants
-- ---------------------------------------------------------------------------
alter table public.product_variants
  add column if not exists color_id uuid references public.colors (id) on delete restrict,
  add column if not exists size_id uuid references public.sizes (id) on delete restrict;

-- Backfill existing rows if any exist based on text codes or names
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'product_variants' and column_name = 'color'
  ) then
    update public.product_variants pv
    set color_id = c.id
    from public.colors c
    where pv.color_id is null
      and (c.code = upper(trim(pv.color)) or lower(c.name) = lower(trim(pv.color)));
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'product_variants' and column_name = 'size'
  ) then
    update public.product_variants pv
    set size_id = s.id
    from public.sizes s
    where pv.size_id is null
      and (s.code = upper(trim(pv.size)) or lower(s.name) = lower(trim(pv.size)));
  end if;
end $$;

-- Enforce NOT NULL on relational foreign keys
alter table public.product_variants
  alter column color_id set not null,
  alter column size_id set not null;

-- ---------------------------------------------------------------------------
-- 2. Unique Constraints & Indexes
-- ---------------------------------------------------------------------------
-- Drop legacy unique constraints if present
alter table public.product_variants
  drop constraint if exists product_variants_unique_combination;

drop index if exists public.product_variants_ci_combination_idx;

-- Add exact purchasable combination unique constraint (TD-06 6.3)
alter table public.product_variants
  add constraint product_variants_unique_combination unique (product_id, color_id, size_id);

-- Ensure global SKU uniqueness
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'product_variants_sku_key' and conrelid = 'public.product_variants'::regclass
  ) then
    alter table public.product_variants
      add constraint product_variants_sku_key unique (sku);
  end if;
end $$;

-- Update SKU format check constraint to enforce TD-07 (PRODUCT_CODE-COLOR_CODE-SIZE_CODE)
alter table public.product_variants
  drop constraint if exists product_variants_sku_check;

alter table public.product_variants
  add constraint product_variants_sku_check
  check (sku ~ '^PRD[0-9]{5,}-[A-Z0-9_-]{1,20}-[A-Z0-9_-]{1,20}$');

-- Foreign key indexes
create index if not exists product_variants_product_id_idx on public.product_variants (product_id);
create index if not exists product_variants_color_id_idx on public.product_variants (color_id);
create index if not exists product_variants_size_id_idx on public.product_variants (size_id);

comment on table public.product_variants is 'Individual purchasable product variants (unique combinations of product, color, and size master records).';
comment on column public.product_variants.sku is 'Authoritative, immutable stock-keeping unit in format PRODUCT_CODE-COLOR_CODE-SIZE_CODE generated exclusively on backend.';
comment on column public.product_variants.color_id is 'Foreign key to public.colors master table.';
comment on column public.product_variants.size_id is 'Foreign key to public.sizes master table.';

-- ---------------------------------------------------------------------------
-- 3. Variant Identity Immutability Guard (TD-06 6.5 & TD-17 17.3)
-- ---------------------------------------------------------------------------
create or replace function public.check_variant_identity_immutable()
returns trigger
language plpgsql
security definer
set search_path = public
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

drop trigger if exists product_variants_check_sku_immutable on public.product_variants;
drop trigger if exists product_variants_check_identity_immutable on public.product_variants;

create trigger product_variants_check_identity_immutable
  before update on public.product_variants
  for each row execute function public.check_variant_identity_immutable();

-- ---------------------------------------------------------------------------
-- 4. Master Data Validation & SKU Construction on Insert (TD-07 & TD-09)
-- ---------------------------------------------------------------------------
create or replace function public.check_variant_master_data_on_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_product record;
  v_color record;
  v_size record;
  v_expected_sku text;
begin
  -- 1. Validate product exists and has product_code
  select id, product_code, is_active into v_product
  from public.products
  where id = new.product_id;

  if not found then
    raise exception 'Product % does not exist', new.product_id using errcode = 'foreign_key_violation';
  end if;

  if v_product.product_code is null then
    raise exception 'Product % has no product code assigned', new.product_id using errcode = 'check_violation';
  end if;

  -- 2. Validate color exists and is active for new assignment (TD-07 7.4)
  select id, code, is_active into v_color
  from public.colors
  where id = new.color_id;

  if not found then
    raise exception 'Color % does not exist', new.color_id using errcode = 'foreign_key_violation';
  end if;

  if not v_color.is_active then
    raise exception 'Cannot assign inactive color % to a new variant', v_color.code using errcode = 'check_violation';
  end if;

  -- 3. Validate size exists and is active for new assignment (TD-07 7.4)
  select id, code, is_active into v_size
  from public.sizes
  where id = new.size_id;

  if not found then
    raise exception 'Size % does not exist', new.size_id using errcode = 'foreign_key_violation';
  end if;

  if not v_size.is_active then
    raise exception 'Cannot assign inactive size % to a new variant', v_size.code using errcode = 'check_violation';
  end if;

  -- 4. Derive authoritative SKU
  v_expected_sku := v_product.product_code || '-' || v_color.code || '-' || v_size.code;

  if new.sku is null or length(trim(new.sku)) = 0 then
    new.sku := v_expected_sku;
  elsif new.sku <> v_expected_sku then
    raise exception 'SKU mismatch: client-supplied SKU "%" does not match authoritative SKU "%"',
      new.sku, v_expected_sku using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists product_variants_validate_master_data on public.product_variants;

create trigger product_variants_validate_master_data
  before insert on public.product_variants
  for each row execute function public.check_variant_master_data_on_insert();

-- ---------------------------------------------------------------------------
-- 5. Transactional Variant Creation RPC (TD-09 9.2)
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

  return v_variant;
end;
$$;

grant execute on function public.create_product_variant to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Referential Protection on Variant Deletion (TD-06 6.5)
-- ---------------------------------------------------------------------------
create or replace function public.check_variant_deletion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Guard against deleting variant referenced by order items
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'order_items' and column_name = 'variant_id'
  ) then
    if exists (select 1 from public.order_items where variant_id = old.id) then
      raise exception 'Cannot delete variant with historical order items. Deactivate variant instead.' using errcode = 'check_violation';
    end if;
  end if;

  -- Guard against deleting variant with remaining stock
  if exists (
    select 1 from public.variant_inventory where variant_id = old.id and quantity > 0
  ) then
    raise exception 'Cannot delete variant with positive inventory. Adjust inventory to zero or deactivate variant.' using errcode = 'check_violation';
  end if;

  return old;
end;
$$;

drop trigger if exists product_variants_check_deletion on public.product_variants;

create trigger product_variants_check_deletion
  before delete on public.product_variants
  for each row execute function public.check_variant_deletion();

-- ---------------------------------------------------------------------------
-- 7. Table Grants
-- ---------------------------------------------------------------------------
grant select on public.product_variants to anon, authenticated, service_role;
grant insert, update, delete on public.product_variants to authenticated, service_role;
