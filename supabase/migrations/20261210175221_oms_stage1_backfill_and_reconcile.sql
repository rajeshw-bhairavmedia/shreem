-- ===========================================================================
-- Migration: M2 — OMS Stage 1 Historical Classification, Safe Pre-Cast JSONB
--                 Validation & order_items Reconstruction
-- ===========================================================================
--
-- Scope (Stage 1 — M2):
-- 1. Independent, conservative historical classification of public.orders
--    across payment_state, fulfillment_state, inventory_state,
--    provider_order_state, and hold_reconcile_attempts (§3.1).
--    - Zero synthetic rows inserted into public.order_payments.
--    - Zero modifications to legacy orders columns or public.refunds.
--    - Zero dependency on supabase_migrations.schema_migrations.applied_at.
-- 2. Safe pre-cast JSONB validation across ALL public.orders.items rows
--    BEFORE deleting a single public.order_items row (§3.2).
-- 3. Content-level (bidirectional EXCEPT ALL) + positional (order_id,
--    line_index) order_items audit, deterministic rebuild for flagged orders,
--    and mandatory post-rebuild verification gate (§3.3).
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. Independent Historical Classification on public.orders (§3.1)
-- ---------------------------------------------------------------------------
-- Note: orders_sync_items_trigger is attached AFTER INSERT OR UPDATE OF items,
-- so updating these OMS columns does not re-fire sync_order_items().
update public.orders
set
  payment_state = coalesce(
    payment_state,
    case
      when status in ('pending_payment', 'cancelled')
           and razorpay_payment_id is null
           and paid_at is null
        then 'unpaid'
      else 'legacy_unverified'
    end
  ),
  fulfillment_state = coalesce(
    fulfillment_state,
    case status
      when 'pending_payment' then 'pending_payment'
      when 'paid'            then 'awaiting_finalization'
      when 'shipped'         then 'shipped'
      when 'delivered'       then 'delivered'
      when 'cancelled'       then 'cancelled'
      else 'pending_payment'
    end
  ),
  inventory_state = coalesce(
    inventory_state,
    case
      when status = 'pending_payment'
           and razorpay_payment_id is null
           and paid_at is null
        then 'not_deducted'
      else 'legacy_untracked'
    end
  ),
  provider_order_state = coalesce(
    provider_order_state,
    case
      when razorpay_order_id is not null then 'created'
      else 'pending'
    end
  ),
  hold_reconcile_attempts = coalesce(hold_reconcile_attempts, 0)
where payment_state is null
   or fulfillment_state is null
   or inventory_state is null
   or provider_order_state is null
   or hold_reconcile_attempts is null;

-- ---------------------------------------------------------------------------
-- 2. Safe Pre-Cast JSONB Validation Across All orders.items (§3.2)
--    Runs completely before ANY DELETE FROM public.order_items.
-- ---------------------------------------------------------------------------
do $$
declare
  v_order record;
  v_elem record;
  v_idx integer;
  v_type text;
  v_str text;
  v_uuid uuid;
  v_num numeric;
  v_product_name text;
  v_opt_key text;
  c_uuid_regex constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  c_int_regex  constant text := '^[+-]?[0-9]+$';
begin
  for v_order in
    select id, items
    from public.orders
    order by id
  loop
    -- 2.1 Top-level array check
    if v_order.items is null then
      raise exception 'M2 JSONB validation failed: order_id=%, item_index=NULL, field=items, reason=orders.items is NULL',
        v_order.id
        using errcode = 'check_violation';
    end if;

    v_type := pg_catalog.jsonb_typeof(v_order.items);
    if v_type <> 'array' then
      raise exception 'M2 JSONB validation failed: order_id=%, item_index=NULL, field=items, reason=expected JSON array but got %',
        v_order.id, v_type
        using errcode = 'check_violation';
    end if;

    for v_elem in
      select elem.item, elem.ord
      from pg_catalog.jsonb_array_elements(v_order.items) with ordinality as elem(item, ord)
    loop
      v_idx := (v_elem.ord - 1)::integer;

      -- Element must be a JSON object
      v_type := pg_catalog.jsonb_typeof(v_elem.item);
      if v_type <> 'object' then
        raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=item, reason=expected JSON object but got %',
          v_order.id, v_idx, v_type
          using errcode = 'check_violation';
      end if;

      -- 2.2 product_id: required, string, canonical UUID, exists in public.products
      if not (v_elem.item ? 'product_id') then
        raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=product_id, reason=missing required key',
          v_order.id, v_idx
          using errcode = 'check_violation';
      end if;

      v_type := pg_catalog.jsonb_typeof(v_elem.item -> 'product_id');
      if v_type <> 'string' then
        raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=product_id, reason=expected JSON string but got %',
          v_order.id, v_idx, v_type
          using errcode = 'check_violation';
      end if;

      v_str := v_elem.item ->> 'product_id';
      if v_str !~ c_uuid_regex then
        raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=product_id, reason=invalid UUID format "%"',
          v_order.id, v_idx, v_str
          using errcode = 'check_violation';
      end if;

      v_uuid := v_str::uuid;
      if not exists (select 1 from public.products p where p.id = v_uuid) then
        raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=product_id, reason=referenced product % does not exist',
          v_order.id, v_idx, v_uuid
          using errcode = 'foreign_key_violation';
      end if;

      -- 2.3 variant_id: optional; if present and non-null, must be string; if non-blank, valid UUID in public.product_variants
      if (v_elem.item ? 'variant_id') and pg_catalog.jsonb_typeof(v_elem.item -> 'variant_id') <> 'null' then
        v_type := pg_catalog.jsonb_typeof(v_elem.item -> 'variant_id');
        if v_type <> 'string' then
          raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=variant_id, reason=expected JSON string or null but got %',
            v_order.id, v_idx, v_type
            using errcode = 'check_violation';
        end if;

        v_str := pg_catalog.btrim(v_elem.item ->> 'variant_id');
        if v_str <> '' then
          if v_str !~ c_uuid_regex then
            raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=variant_id, reason=invalid UUID format "%"',
              v_order.id, v_idx, v_str
              using errcode = 'check_violation';
          end if;

          v_uuid := v_str::uuid;
          if not exists (select 1 from public.product_variants pv where pv.id = v_uuid) then
            raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=variant_id, reason=referenced product_variant % does not exist',
              v_order.id, v_idx, v_uuid
              using errcode = 'foreign_key_violation';
          end if;
        end if;
      end if;

      -- 2.4 product_name (name / product_name): required non-blank string; never substitute 'Product'
      if (v_elem.item ? 'name') and pg_catalog.jsonb_typeof(v_elem.item -> 'name') <> 'null' then
        v_type := pg_catalog.jsonb_typeof(v_elem.item -> 'name');
        if v_type <> 'string' then
          raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=name, reason=expected JSON string or null but got %',
            v_order.id, v_idx, v_type
            using errcode = 'check_violation';
        end if;
      end if;

      if (v_elem.item ? 'product_name') and pg_catalog.jsonb_typeof(v_elem.item -> 'product_name') <> 'null' then
        v_type := pg_catalog.jsonb_typeof(v_elem.item -> 'product_name');
        if v_type <> 'string' then
          raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=product_name, reason=expected JSON string or null but got %',
            v_order.id, v_idx, v_type
            using errcode = 'check_violation';
        end if;
      end if;

      v_product_name := coalesce(
        nullif(pg_catalog.btrim(v_elem.item ->> 'name'), ''),
        nullif(pg_catalog.btrim(v_elem.item ->> 'product_name'), '')
      );
      if v_product_name is null then
        raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=product_name, reason=missing or blank name/product_name',
          v_order.id, v_idx
          using errcode = 'check_violation';
      end if;

      -- 2.5 quantity: required exact integer in 1..2147483647 (safe pre-cast)
      if not (v_elem.item ? 'quantity') then
        raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=quantity, reason=missing required key',
          v_order.id, v_idx
          using errcode = 'check_violation';
      end if;

      v_type := pg_catalog.jsonb_typeof(v_elem.item -> 'quantity');
      if v_type = 'number' then
        v_num := (v_elem.item ->> 'quantity')::numeric;
        if v_num <> pg_catalog.trunc(v_num) then
          raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=quantity, reason=fractional number % is not allowed',
            v_order.id, v_idx, v_num
            using errcode = 'check_violation';
        end if;
      elsif v_type = 'string' then
        v_str := v_elem.item ->> 'quantity';
        if v_str !~ c_int_regex then
          raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=quantity, reason=malformed integer string "%"',
            v_order.id, v_idx, v_str
            using errcode = 'check_violation';
        end if;
        v_num := v_str::numeric;
      else
        raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=quantity, reason=expected JSON number or integer string but got %',
          v_order.id, v_idx, v_type
          using errcode = 'check_violation';
      end if;

      if v_num < 1 or v_num > 2147483647 then
        raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=quantity, reason=value % out of integer bounds 1..2147483647',
          v_order.id, v_idx, v_num
          using errcode = 'check_violation';
      end if;

      -- 2.6 unit_price (price): required exact integer in 0..2147483647 (safe pre-cast)
      if not (v_elem.item ? 'price') then
        raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=price, reason=missing required key',
          v_order.id, v_idx
          using errcode = 'check_violation';
      end if;

      v_type := pg_catalog.jsonb_typeof(v_elem.item -> 'price');
      if v_type = 'number' then
        v_num := (v_elem.item ->> 'price')::numeric;
        if v_num <> pg_catalog.trunc(v_num) then
          raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=price, reason=fractional number % is not allowed',
            v_order.id, v_idx, v_num
            using errcode = 'check_violation';
        end if;
      elsif v_type = 'string' then
        v_str := v_elem.item ->> 'price';
        if v_str !~ c_int_regex then
          raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=price, reason=malformed integer string "%"',
            v_order.id, v_idx, v_str
            using errcode = 'check_violation';
        end if;
        v_num := v_str::numeric;
      else
        raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=price, reason=expected JSON number or integer string but got %',
          v_order.id, v_idx, v_type
          using errcode = 'check_violation';
      end if;

      if v_num < 0 or v_num > 2147483647 then
        raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=price, reason=value % out of integer bounds 0..2147483647',
          v_order.id, v_idx, v_num
          using errcode = 'check_violation';
      end if;

      -- 2.7 Optional text fields (sku, color, size, hsn, image)
      foreach v_opt_key in array array['sku', 'color', 'size', 'hsn', 'image'] loop
        if v_elem.item ? v_opt_key then
          v_type := pg_catalog.jsonb_typeof(v_elem.item -> v_opt_key);
          if v_type not in ('null', 'string') then
            raise exception 'M2 JSONB validation failed: order_id=%, item_index=%, field=%, reason=expected JSON string or null but got %',
              v_order.id, v_idx, v_opt_key, v_type
              using errcode = 'check_violation';
          end if;
        end if;
      end loop;
    end loop;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Content-Level + Positional order_items Audit, Deterministic Rebuild
--    & Mandatory Post-Rebuild Verification Gate (§3.3)
-- ---------------------------------------------------------------------------
do $$
declare
  v_flagged_order_ids uuid[];
  v_remaining_mismatch_ids uuid[];
begin
  -- 3.1 Identify all orders failing any of the 4 audit conditions
  with expected as (
    select
      o.id as order_id,
      (e.ord - 1)::integer as line_index,
      (e.item ->> 'product_id')::uuid as product_id,
      nullif(pg_catalog.btrim(e.item ->> 'variant_id'), '')::uuid as variant_id,
      e.item ->> 'sku' as sku,
      coalesce(
        nullif(pg_catalog.btrim(e.item ->> 'name'), ''),
        nullif(pg_catalog.btrim(e.item ->> 'product_name'), '')
      ) as product_name,
      e.item ->> 'color' as color_name,
      e.item ->> 'size' as size_name,
      (e.item ->> 'quantity')::numeric::integer as quantity,
      (e.item ->> 'price')::numeric::integer as unit_price,
      e.item ->> 'hsn' as hsn,
      e.item ->> 'image' as image
    from public.orders o
    cross join lateral pg_catalog.jsonb_array_elements(o.items) with ordinality as e(item, ord)
  ),
  actual as (
    select
      oi.order_id,
      oi.line_index,
      oi.product_id,
      oi.variant_id,
      oi.sku,
      oi.product_name,
      oi.color_name,
      oi.size_name,
      oi.quantity,
      oi.unit_price,
      oi.hsn,
      oi.image
    from public.order_items oi
  )
  select array_agg(o.id order by o.id)
  into v_flagged_order_ids
  from public.orders o
  where
    -- Condition 1: NULL / negative line_index or duplicate (order_id, line_index)
    exists (
      select 1
      from actual a
      where a.order_id = o.id
        and (a.line_index is null or a.line_index < 0)
    )
    or exists (
      select 1
      from actual a
      where a.order_id = o.id
      group by a.line_index
      having count(*) > 1
    )
    -- Condition 2: Row count differs from jsonb_array_length(o.items)
    or (select count(*) from actual a where a.order_id = o.id) <> pg_catalog.jsonb_array_length(o.items)
    -- Condition 3: Bidirectional EXCEPT ALL multiset mismatch across all 10 content columns
    or exists (
      select product_id, variant_id, sku, product_name, color_name, size_name, quantity, unit_price, hsn, image
      from expected ex
      where ex.order_id = o.id
      except all
      select product_id, variant_id, sku, product_name, color_name, size_name, quantity, unit_price, hsn, image
      from actual ac
      where ac.order_id = o.id
    )
    or exists (
      select product_id, variant_id, sku, product_name, color_name, size_name, quantity, unit_price, hsn, image
      from actual ac
      where ac.order_id = o.id
      except all
      select product_id, variant_id, sku, product_name, color_name, size_name, quantity, unit_price, hsn, image
      from expected ex
      where ex.order_id = o.id
    )
    -- Condition 4: Positional mismatch on (order_id, line_index) across all 10 content columns
    or exists (
      select 1
      from (select * from expected ex where ex.order_id = o.id) exp
      full outer join (select * from actual ac where ac.order_id = o.id) act
        on act.line_index = exp.line_index
      where exp.line_index is null
         or act.line_index is null
         or exp.product_id is distinct from act.product_id
         or exp.variant_id is distinct from act.variant_id
         or exp.sku is distinct from act.sku
         or exp.product_name is distinct from act.product_name
         or exp.color_name is distinct from act.color_name
         or exp.size_name is distinct from act.size_name
         or exp.quantity is distinct from act.quantity
         or exp.unit_price is distinct from act.unit_price
         or exp.hsn is distinct from act.hsn
         or exp.image is distinct from act.image
    );

  -- 3.2 Deterministic rebuild for flagged orders
  if v_flagged_order_ids is not null and cardinality(v_flagged_order_ids) > 0 then
    delete from public.order_items
    where order_id = any(v_flagged_order_ids);

    insert into public.order_items (
      order_id,
      line_index,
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
    )
    select
      o.id,
      (e.ord - 1)::integer,
      (e.item ->> 'product_id')::uuid,
      nullif(pg_catalog.btrim(e.item ->> 'variant_id'), '')::uuid,
      e.item ->> 'sku',
      coalesce(
        nullif(pg_catalog.btrim(e.item ->> 'name'), ''),
        nullif(pg_catalog.btrim(e.item ->> 'product_name'), '')
      ),
      e.item ->> 'color',
      e.item ->> 'size',
      (e.item ->> 'quantity')::numeric::integer,
      (e.item ->> 'price')::numeric::integer,
      e.item ->> 'hsn',
      e.item ->> 'image'
    from public.orders o
    cross join lateral pg_catalog.jsonb_array_elements(o.items) with ordinality as e(item, ord)
    where o.id = any(v_flagged_order_ids);
  end if;

  -- 3.3 Mandatory post-rebuild verification gate across ALL public.orders
  with expected as (
    select
      o.id as order_id,
      (e.ord - 1)::integer as line_index,
      (e.item ->> 'product_id')::uuid as product_id,
      nullif(pg_catalog.btrim(e.item ->> 'variant_id'), '')::uuid as variant_id,
      e.item ->> 'sku' as sku,
      coalesce(
        nullif(pg_catalog.btrim(e.item ->> 'name'), ''),
        nullif(pg_catalog.btrim(e.item ->> 'product_name'), '')
      ) as product_name,
      e.item ->> 'color' as color_name,
      e.item ->> 'size' as size_name,
      (e.item ->> 'quantity')::numeric::integer as quantity,
      (e.item ->> 'price')::numeric::integer as unit_price,
      e.item ->> 'hsn' as hsn,
      e.item ->> 'image' as image
    from public.orders o
    cross join lateral pg_catalog.jsonb_array_elements(o.items) with ordinality as e(item, ord)
  ),
  actual as (
    select
      oi.order_id,
      oi.line_index,
      oi.product_id,
      oi.variant_id,
      oi.sku,
      oi.product_name,
      oi.color_name,
      oi.size_name,
      oi.quantity,
      oi.unit_price,
      oi.hsn,
      oi.image
    from public.order_items oi
  )
  select array_agg(o.id order by o.id)
  into v_remaining_mismatch_ids
  from public.orders o
  where
    exists (
      select 1
      from actual a
      where a.order_id = o.id
        and (a.line_index is null or a.line_index < 0)
    )
    or exists (
      select 1
      from actual a
      where a.order_id = o.id
      group by a.line_index
      having count(*) > 1
    )
    or (select count(*) from actual a where a.order_id = o.id) <> pg_catalog.jsonb_array_length(o.items)
    or exists (
      select product_id, variant_id, sku, product_name, color_name, size_name, quantity, unit_price, hsn, image
      from expected ex
      where ex.order_id = o.id
      except all
      select product_id, variant_id, sku, product_name, color_name, size_name, quantity, unit_price, hsn, image
      from actual ac
      where ac.order_id = o.id
    )
    or exists (
      select product_id, variant_id, sku, product_name, color_name, size_name, quantity, unit_price, hsn, image
      from actual ac
      where ac.order_id = o.id
      except all
      select product_id, variant_id, sku, product_name, color_name, size_name, quantity, unit_price, hsn, image
      from expected ex
      where ex.order_id = o.id
    )
    or exists (
      select 1
      from (select * from expected ex where ex.order_id = o.id) exp
      full outer join (select * from actual ac where ac.order_id = o.id) act
        on act.line_index = exp.line_index
      where exp.line_index is null
         or act.line_index is null
         or exp.product_id is distinct from act.product_id
         or exp.variant_id is distinct from act.variant_id
         or exp.sku is distinct from act.sku
         or exp.product_name is distinct from act.product_name
         or exp.color_name is distinct from act.color_name
         or exp.size_name is distinct from act.size_name
         or exp.quantity is distinct from act.quantity
         or exp.unit_price is distinct from act.unit_price
         or exp.hsn is distinct from act.hsn
         or exp.image is distinct from act.image
    );

  if v_remaining_mismatch_ids is not null and cardinality(v_remaining_mismatch_ids) > 0 then
    raise exception 'M2 post-rebuild order_items verification gate failed for % order(s): %',
      cardinality(v_remaining_mismatch_ids), v_remaining_mismatch_ids
      using errcode = 'check_violation';
  end if;
end $$;
