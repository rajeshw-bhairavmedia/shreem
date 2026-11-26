-- Normalization Phase 2: Centralized Master Data (Color Master and Size Master)
--
-- Single Source of Truth: docs/Product Normalization & Inventory Architecture/technical-details.md
-- (TD-04, TD-05, TD-17)
--
-- Key Requirements:
-- 1. Centralized public.colors table with UUID pk, name, globally unique code, valid hex_code, is_active, timestamps.
-- 2. Centralized public.sizes table with UUID pk, name, globally unique code, is_active, timestamps.
-- 3. Strict database integrity constraints (non-empty strings, uppercase codes, valid hex format).
-- 4. Code immutability when referenced by variants / SKUs.
-- 5. Physical deletion restrictions when referenced by variants.
-- 6. Canonical size convention seeds (including distinct Free Size [FS] and One Size [OS]).
-- 7. Row Level Security policies: anyone can view active records; admins have full CRUD.

-- ---------------------------------------------------------------------------
-- 1. Color Master Table (public.colors)
-- ---------------------------------------------------------------------------
create table if not exists public.colors (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  code text not null check (length(trim(code)) > 0 and code ~ '^[A-Z0-9_-]{1,20}$' and code = upper(trim(code))),
  hex_code text not null check (hex_code ~ '^#[0-9A-Fa-f]{6}$' and hex_code = upper(hex_code)),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint colors_code_key unique (code)
);

comment on table public.colors is 'Centralized Color Master providing reusable canonical colors across the product catalogue.';
comment on column public.colors.code is 'Globally unique, immutable color code used in SKU generation.';
comment on column public.colors.hex_code is 'Hexadecimal color representation in uppercase #RRGGBB format.';
comment on column public.colors.is_active is 'Controls whether color can be assigned to new product variants.';

create index if not exists colors_name_idx on public.colors (lower(trim(name)));
create index if not exists colors_is_active_idx on public.colors (is_active);

create trigger colors_updated_at
  before update on public.colors
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Color Code Immutability & Deletion Guard
-- ---------------------------------------------------------------------------
create or replace function public.check_color_code_immutable()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- TD-04 4.5: Once a color code has been used in a SKU/variant, it must become immutable.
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

drop trigger if exists colors_check_code_immutable on public.colors;
create trigger colors_check_code_immutable
  before update on public.colors
  for each row execute function public.check_color_code_immutable();

create or replace function public.check_color_deletion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- TD-04 4.6: Referenced colors cannot be physically deleted.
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

drop trigger if exists colors_check_deletion on public.colors;
create trigger colors_check_deletion
  before delete on public.colors
  for each row execute function public.check_color_deletion();

-- ---------------------------------------------------------------------------
-- 3. Size Master Table (public.sizes)
-- ---------------------------------------------------------------------------
create table if not exists public.sizes (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  code text not null check (length(trim(code)) > 0 and code ~ '^[A-Z0-9_-]{1,20}$' and code = upper(trim(code))),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sizes_code_key unique (code)
);

comment on table public.sizes is 'Centralized Size Master providing reusable canonical sizes across the product catalogue.';
comment on column public.sizes.code is 'Globally unique, immutable size code used in SKU generation.';
comment on column public.sizes.is_active is 'Controls whether size can be assigned to new product variants.';

create index if not exists sizes_name_idx on public.sizes (lower(trim(name)));
create index if not exists sizes_is_active_idx on public.sizes (is_active);

create trigger sizes_updated_at
  before update on public.sizes
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Size Code Immutability & Deletion Guard
-- ---------------------------------------------------------------------------
create or replace function public.check_size_code_immutable()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- TD-05 5.5: Once a size code has been used in a SKU/variant, it must become immutable.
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

drop trigger if exists sizes_check_code_immutable on public.sizes;
create trigger sizes_check_code_immutable
  before update on public.sizes
  for each row execute function public.check_size_code_immutable();

create or replace function public.check_size_deletion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- TD-05 5.6: Referenced sizes cannot be physically deleted.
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

drop trigger if exists sizes_check_deletion on public.sizes;
create trigger sizes_check_deletion
  before delete on public.sizes
  for each row execute function public.check_size_deletion();

-- ---------------------------------------------------------------------------
-- 5. Seed Canonical Sizes (TD-05 5.3)
-- ---------------------------------------------------------------------------
insert into public.sizes (name, code, is_active) values
  ('XS', 'XS', true),
  ('S', 'S', true),
  ('M', 'M', true),
  ('L', 'L', true),
  ('XL', 'XL', true),
  ('XXL', 'XXL', true),
  ('3XL', '3XL', true),
  ('Free Size', 'FS', true),
  ('One Size', 'OS', true)
on conflict (code) do nothing;

-- ---------------------------------------------------------------------------
-- 6. Seed Common Color Master Entries (TD-04 4.3)
-- ---------------------------------------------------------------------------
insert into public.colors (name, code, hex_code, is_active) values
  ('Navy Blue', 'NBL', '#000080', true),
  ('Ivory', 'IVO', '#FFFFF0', true),
  ('Royal Blue', 'RBL', '#4169E1', true),
  ('Olive', 'OLV', '#808000', true),
  ('Black', 'BLK', '#000000', true),
  ('White', 'WHT', '#FFFFFF', true),
  ('Red', 'RED', '#FF0000', true),
  ('Maroon', 'MRN', '#800000', true),
  ('Peach', 'PCH', '#FFDAB9', true),
  ('Mint', 'MNT', '#98FF98', true),
  ('Gold', 'GLD', '#FFD700', true),
  ('Yellow', 'YLW', '#FFFF00', true),
  ('Green', 'GRN', '#008000', true),
  ('Pink', 'PNK', '#FFC0CB', true)
on conflict (code) do nothing;

-- ---------------------------------------------------------------------------
-- 7. Row Level Security Policies (TD-17)
-- ---------------------------------------------------------------------------
alter table public.colors enable row level security;

create policy "Anyone can view active colors" on public.colors
  for select to anon, authenticated
  using (is_active or public.is_admin());

create policy "Admins can insert colors" on public.colors
  for insert to authenticated
  with check (public.is_admin());

create policy "Admins can update colors" on public.colors
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy "Admins can delete colors" on public.colors
  for delete to authenticated
  using (public.is_admin());


alter table public.sizes enable row level security;

create policy "Anyone can view active sizes" on public.sizes
  for select to anon, authenticated
  using (is_active or public.is_admin());

create policy "Admins can insert sizes" on public.sizes
  for insert to authenticated
  with check (public.is_admin());

create policy "Admins can update sizes" on public.sizes
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy "Admins can delete sizes" on public.sizes
  for delete to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------------
-- 8. Grants
-- ---------------------------------------------------------------------------
grant select on public.colors to anon, authenticated, service_role;
grant insert, update, delete on public.colors to authenticated, service_role;

grant select on public.sizes to anon, authenticated, service_role;
grant insert, update, delete on public.sizes to authenticated, service_role;
