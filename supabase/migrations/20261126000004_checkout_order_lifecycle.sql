-- Phase 7: Checkout and Order Lifecycle Migration
--
-- TD-14: Checkout and Order Lifecycle
-- TD-08: Variant Inventory Architecture
-- TD-09: Transactional Database Operations
-- TD-18: Concurrency and Reliability
-- TD-19: Testing and Verification
--
-- Establishes:
-- 1. Relational public.order_items table referencing product_variants with snapshot preservation.
-- 2. Automatic synchronization from public.orders(items) to public.order_items via trigger.
-- 3. Migration of existing orders into public.order_items.
-- 4. Authoritative variant stock deduction in mark_order_paid() with duplicate webhook idempotency.
-- 5. Authoritative variant stock restoration in cancel_order() with idempotent status gating.

-- ---------------------------------------------------------------------------
-- 1. Relational public.order_items Table (TD-14 14.2)
-- ---------------------------------------------------------------------------
create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid not null references public.products(id),
  variant_id uuid references public.product_variants(id),
  sku text,
  product_name text not null,
  color_name text,
  size_name text,
  quantity integer not null check (quantity > 0),
  unit_price integer not null check (unit_price >= 0),
  hsn text,
  image text,
  created_at timestamptz not null default now()
);

create index if not exists order_items_order_id_idx on public.order_items(order_id);
create index if not exists order_items_variant_id_idx on public.order_items(variant_id);
create index if not exists order_items_product_id_idx on public.order_items(product_id);

alter table public.order_items enable row level security;

-- Admin policies
create policy "Admins can view all order items" on public.order_items
  for select to authenticated using (public.is_admin());

create policy "Admins can manage order items" on public.order_items
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Customer policy
create policy "Customers can view their own order items" on public.order_items
  for select to authenticated using (
    exists (
      select 1 from public.orders o
      where o.id = order_items.order_id
        and o.user_id = auth.uid()
    )
  );

grant select, insert, update, delete on public.order_items to authenticated, service_role;

comment on table public.order_items is 'Relational line items for customer orders referencing product_variants with immutable snapshot details.';
comment on column public.order_items.variant_id is 'Reference to configured product variant. Nullable only for legacy historical records.';
comment on column public.order_items.sku is 'SKU snapshot at the time of purchase.';
comment on column public.order_items.product_name is 'Product title snapshot at time of purchase.';
comment on column public.order_items.unit_price is 'Unit price charged in INR, resolved from server catalog.';

-- ---------------------------------------------------------------------------
-- 2. Trigger to Synchronize Orders Items to public.order_items
-- ---------------------------------------------------------------------------
create or replace function public.sync_order_items()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  item jsonb;
begin
  if tg_op = 'UPDATE' then
    delete from public.order_items where order_id = new.id;
  end if;

  if new.items is not null and jsonb_typeof(new.items) = 'array' then
    for item in select * from jsonb_array_elements(new.items) loop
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

drop trigger if exists orders_sync_items_trigger on public.orders;
create trigger orders_sync_items_trigger
  after insert or update of items on public.orders
  for each row execute function public.sync_order_items();

-- Backfill existing orders if any
do $$
declare
  ord record;
  item jsonb;
begin
  for ord in select id, items from public.orders where items is not null and jsonb_typeof(items) = 'array' loop
    if not exists (select 1 from public.order_items where order_id = ord.id) then
      for item in select * from jsonb_array_elements(ord.items) loop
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
          ord.id,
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
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Authoritative Stock Deduction on Payment Confirmation (TD-14 14.4 & TD-08 8.7)
-- ---------------------------------------------------------------------------
create or replace function public.mark_order_paid(p_razorpay_order_id text, p_payment_id text)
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
  -- Idempotent transition: only update if pending_payment
  update public.orders
     set status = 'paid',
         razorpay_payment_id = p_payment_id,
         paid_at = now(),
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

  -- Deduct variant stock atomically for each line item
  for item in select * from jsonb_array_elements(o.items) loop
    v_variant_id := nullif(item ->> 'variant_id', '')::uuid;
    v_quantity := coalesce((item ->> 'quantity')::integer, 1);

    if v_variant_id is not null then
      -- Authoritative variant-level deduction (TD-08 8.7, TD-09 9.4)
      perform public.deduct_variant_inventory(v_variant_id, v_quantity);
    end if;

    -- Legacy fallback if stock column exists on products table
    if (item ? 'size') and exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'products' and column_name = 'stock'
    ) then
      update public.products
         set stock = jsonb_set(
               stock,
               array[item ->> 'size'],
               to_jsonb(greatest((stock ->> (item ->> 'size'))::int - v_quantity, 0))
             )
       where id = (item ->> 'product_id')::uuid
         and stock ? (item ->> 'size');
    end if;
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
-- 4. Authoritative Stock Restoration on Cancellation (TD-14 14.5 & TD-08 8.6)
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

  -- Restore variant stock atomically for each line item (TD-09 9.5, TD-18 18.4)
  for item in select * from jsonb_array_elements(o.items) loop
    v_variant_id := nullif(item ->> 'variant_id', '')::uuid;
    v_quantity := coalesce((item ->> 'quantity')::integer, 1);

    if v_variant_id is not null then
      -- Authoritative variant-level restoration
      perform public.restore_variant_inventory(v_variant_id, v_quantity);
    end if;

    -- Legacy fallback if stock column exists on products table
    if (item ? 'size') and exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'products' and column_name = 'stock'
    ) then
      update public.products
         set stock = jsonb_set(
               stock,
               array[item ->> 'size'],
               to_jsonb((stock ->> (item ->> 'size'))::int + v_quantity)
             )
       where id = (item ->> 'product_id')::uuid
         and stock ? (item ->> 'size');
    end if;
  end loop;

  return o;
end;
$$;

revoke execute on function public.cancel_order(uuid) from public, anon;
grant execute on function public.cancel_order(uuid) to authenticated, service_role;
