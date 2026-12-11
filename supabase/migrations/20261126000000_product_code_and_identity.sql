-- Normalization Phase 1: Foundational Database Architecture and Product Identity
--
-- Single Source of Truth: docs/Product Normalization & Inventory Architecture/technical-details.md (TD-01, TD-02, TD-03)
--
-- Key Requirements:
-- 1. Dedicated, backend-owned, globally unique Product Code (format: PRD00001).
-- 2. Concurrency-safe generation via PostgreSQL sequence (public.product_code_seq).
-- 3. Strict database-enforced immutability on UPDATE.
-- 4. Prohibition of client/administrator manual specification or override on INSERT.
-- 5. Safe backfill for any existing product rows.
-- 6. Additive and backward compatible with existing product catalog behavior.

-- ---------------------------------------------------------------------------
-- 1. Product Code Sequence
-- ---------------------------------------------------------------------------
create sequence if not exists public.product_code_seq
  as bigint
  start with 1
  increment by 1
  no minvalue
  no maxvalue
  cache 1;

grant usage, select on sequence public.product_code_seq to authenticated, anon, service_role;

-- ---------------------------------------------------------------------------
-- 2. Add product_code Column to public.products
-- ---------------------------------------------------------------------------
alter table public.products
  add column if not exists product_code text;

-- ---------------------------------------------------------------------------
-- 3. Backfill Existing Products (Chronological by created_at, id)
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
  seq_val bigint;
begin
  for r in select id from public.products where product_code is null order by created_at asc, id asc loop
    seq_val := nextval('public.product_code_seq');
    update public.products
    set product_code = 'PRD' || lpad(seq_val::text, greatest(5, length(seq_val::text)), '0')
    where id = r.id;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Column Constraints (NOT NULL, UNIQUE, FORMAT CHECK)
-- ---------------------------------------------------------------------------
alter table public.products
  alter column product_code set not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'products_product_code_key'
      and conrelid = 'public.products'::regclass
  ) then
    alter table public.products add constraint products_product_code_key unique (product_code);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'products_product_code_format'
      and conrelid = 'public.products'::regclass
  ) then
    alter table public.products add constraint products_product_code_format check (product_code ~ '^PRD[0-9]{5,}$');
  end if;
end;
$$;

comment on column public.products.product_code is 'Authoritative, immutable product identifier generated exclusively by backend sequence (format: PRD00001).';

-- ---------------------------------------------------------------------------
-- 5. Backend-Owned Product Code Generation on INSERT (No Manual Override)
-- ---------------------------------------------------------------------------
create or replace function public.set_product_code()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  seq_val bigint;
begin
  -- TD-03 3.2 & TD-09 9.3:
  -- Product Code is generated exclusively by the backend sequence.
  -- Client/admin manual specification or override is strictly forbidden.
  if new.product_code is not null then
    raise exception 'Manual specification of product_code is not permitted. Product Code is backend-generated.'
      using errcode = 'check_violation';
  end if;

  seq_val := nextval('public.product_code_seq');
  new.product_code := 'PRD' || lpad(seq_val::text, greatest(5, length(seq_val::text)), '0');
  return new;
end;
$$;

drop trigger if exists products_set_product_code on public.products;
create trigger products_set_product_code
  before insert on public.products
  for each row execute function public.set_product_code();

-- ---------------------------------------------------------------------------
-- 6. Product Code Immutability Enforcement on UPDATE
-- ---------------------------------------------------------------------------
create or replace function public.check_product_code_immutable()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- TD-03 3.4:
  -- Once assigned, a Product Code must not change under any circumstances.
  if new.product_code is distinct from old.product_code then
    raise exception 'product_code is immutable and cannot be modified after product creation'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists products_check_product_code_immutable on public.products;
create trigger products_check_product_code_immutable
  before update on public.products
  for each row execute function public.check_product_code_immutable();
