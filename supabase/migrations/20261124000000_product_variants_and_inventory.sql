-- Normalization Phase 2: Additive schema for product variants and current inventory.
--
-- This migration is strictly ADDITIVE:
-- 1. All existing columns on public.products (sizes, colors, stock, price, etc.) are retained untouched.
-- 2. No existing application queries, storefront flows, or checkout operations are altered.
-- 3. Creates public.product_variants (exact purchasable combinations with slug-derived backend SKU).
-- 4. Creates public.variant_inventory (current stock per variant, quantity >= 0).
-- 5. Enforces strict immutability of variant SKUs after creation.
-- 6. Automatically initializes variant inventory to zero on variant creation.

-- ---------------------------------------------------------------------------
-- 1. Product Variants
-- ---------------------------------------------------------------------------
create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products (id) on delete cascade,
  sku text not null unique check (sku ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$' and length(sku) between 3 and 50),
  size text check (size is null or length(trim(size)) > 0),
  color text check (color is null or length(trim(color)) > 0),
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint product_variants_unique_combination unique nulls not distinct (product_id, size, color)
);

comment on table public.product_variants is 'Individual purchasable product variants (unique combinations of product, size, and color).';
comment on column public.product_variants.sku is 'Authoritative, immutable stock-keeping unit generated on the backend.';

create index product_variants_product_id_idx on public.product_variants (product_id);

-- Case-insensitive trimmed uniqueness index across size and color attributes
create unique index product_variants_ci_combination_idx on public.product_variants (
  product_id,
  coalesce(lower(trim(size)), ''),
  coalesce(lower(trim(color)), '')
);

create trigger product_variants_updated_at before update on public.product_variants
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. SKU Immutability Trigger (Backend generates SKU; DB enforces immutability)
-- ---------------------------------------------------------------------------
-- Guard: Enforce SKU immutability on UPDATE
create or replace function public.check_variant_sku_immutable()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.sku is distinct from old.sku then
    raise exception 'SKU is immutable and cannot be modified after variant creation' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger product_variants_check_sku_immutable
  before update on public.product_variants
  for each row execute function public.check_variant_sku_immutable();

-- ---------------------------------------------------------------------------
-- 3. Variant Inventory
-- ---------------------------------------------------------------------------
create table public.variant_inventory (
  variant_id uuid primary key references public.product_variants (id) on delete cascade,
  quantity integer not null default 0 check (quantity >= 0),
  updated_at timestamptz not null default now()
);

comment on table public.variant_inventory is 'Current available inventory quantity per variant. Never negative.';

create trigger variant_inventory_updated_at before update on public.variant_inventory
  for each row execute function public.set_updated_at();

-- Automatically initialize inventory record for newly inserted variants
create or replace function public.init_variant_inventory()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.variant_inventory (variant_id, quantity)
  values (new.id, 0)
  on conflict (variant_id) do nothing;
  return new;
end;
$$;

create trigger product_variants_init_inventory
  after insert on public.product_variants
  for each row execute function public.init_variant_inventory();

-- ---------------------------------------------------------------------------
-- 4. Row Level Security Policies
-- ---------------------------------------------------------------------------
alter table public.product_variants enable row level security;

create policy "Anyone can view active variants" on public.product_variants
  for select to anon, authenticated
  using (
    public.is_admin()
    or (is_active and exists (select 1 from public.products p where p.id = product_id and p.is_active))
  );

create policy "Admins can insert variants" on public.product_variants
  for insert to authenticated with check (public.is_admin());

create policy "Admins can update variants" on public.product_variants
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "Admins can delete variants" on public.product_variants
  for delete to authenticated using (public.is_admin());


alter table public.variant_inventory enable row level security;

create policy "Anyone can view inventory of active products" on public.variant_inventory
  for select to anon, authenticated
  using (
    public.is_admin()
    or exists (
      select 1 from public.product_variants v
      join public.products p on p.id = v.product_id
      where v.id = variant_id and v.is_active and p.is_active
    )
  );

create policy "Admins can insert variant inventory" on public.variant_inventory
  for insert to authenticated with check (public.is_admin());

create policy "Admins can update variant inventory" on public.variant_inventory
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "Admins can delete variant inventory" on public.variant_inventory
  for delete to authenticated using (public.is_admin());
