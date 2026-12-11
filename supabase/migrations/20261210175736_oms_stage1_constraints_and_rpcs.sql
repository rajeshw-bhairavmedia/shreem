-- ===========================================================================
-- Migration: M3 — OMS Stage 1 Post-Backfill Constraints, Partial Indexes &
--                 Foundational RPCs
-- ===========================================================================
--
-- Scope (Stage 1 — M3):
-- 1. Re-assert M2 invariants (zero NULLs in tightened orders columns; zero
--    order_items 4-condition audit mismatches) before applying constraints.
-- 2. Apply NOT NULL, DEFAULT, CHECK, cross-column invariants, UNIQUE, and
--    partial indexes on public.orders and public.order_items (§4.1).
--    (Existing orders.status CHECK constraint remains untouched.)
-- 3. Create the 3 Stage 1 foundational SECURITY DEFINER RPCs (SET search_path
--    = '', fully qualified references) implementing the cross-stage locking
--    contract (§4.2–§4.5):
--      - public.create_order_and_hold_inventory(...)
--      - public.restore_order_inventory(uuid, text, text)
--      - public.claim_expired_inventory_holds(integer, integer)
-- 4. Enforce service_role-only EXECUTE grants and run a defensive pg_proc
--    sweep strictly restricted to those 3 functions (§4.6).
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. Pre-Constraint Invariant Re-Assertion (§3.3 & §4.1)
-- ---------------------------------------------------------------------------
do $$
declare
  v_null_orders_count integer;
  v_mismatch_ids uuid[];
begin
  select count(*)
  into v_null_orders_count
  from public.orders
  where payment_state is null
     or fulfillment_state is null
     or inventory_state is null
     or provider_order_state is null
     or hold_reconcile_attempts is null;

  if v_null_orders_count > 0 then
    raise exception 'M3 pre-constraint check failed: % order(s) still have NULL OMS state columns',
      v_null_orders_count
      using errcode = 'check_violation';
  end if;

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
  into v_mismatch_ids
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

  if v_mismatch_ids is not null and cardinality(v_mismatch_ids) > 0 then
    raise exception 'M3 pre-constraint order_items audit failed for % order(s): %',
      cardinality(v_mismatch_ids), v_mismatch_ids
      using errcode = 'check_violation';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Post-Backfill Constraints & Partial Indexes (§4.1)
-- ---------------------------------------------------------------------------
alter table public.orders
  alter column payment_state set default 'unpaid',
  alter column payment_state set not null,
  alter column fulfillment_state set default 'pending_payment',
  alter column fulfillment_state set not null,
  alter column inventory_state set default 'not_deducted',
  alter column inventory_state set not null,
  alter column provider_order_state set default 'pending',
  alter column provider_order_state set not null,
  alter column hold_reconcile_attempts set default 0,
  alter column hold_reconcile_attempts set not null,
  add constraint orders_payment_state_check check (
    payment_state in ('unpaid', 'captured', 'partially_refunded', 'refunded', 'legacy_unverified')
  ),
  add constraint orders_fulfillment_state_check check (
    fulfillment_state in (
      'pending_payment',
      'awaiting_finalization',
      'allocated',
      'shipped',
      'delivered',
      'blocked_oos',
      'cancelled'
    )
  ),
  add constraint orders_inventory_state_check check (
    inventory_state in (
      'not_deducted',
      'held',
      'committed',
      'restored',
      'reallocation_failed_oos',
      'legacy_untracked'
    )
  ),
  add constraint orders_provider_order_state_check check (
    provider_order_state in ('pending', 'created', 'failed', 'unknown')
  ),
  add constraint orders_hold_reconcile_attempts_check check (
    hold_reconcile_attempts >= 0
  ),
  add constraint orders_idempotency_key_check check (
    idempotency_key is null
    or (
      user_id is not null
      and pg_catalog.length(pg_catalog.btrim(idempotency_key)) between 1 and 128
    )
  ),
  add constraint orders_inventory_held_timestamps_check check (
    inventory_state <> 'held'
    or (inventory_deducted_at is not null and inventory_hold_expires_at is not null)
  ),
  add constraint orders_inventory_restored_timestamp_check check (
    inventory_state <> 'restored'
    or inventory_restored_at is not null
  );

create unique index orders_user_idempotency_key_uidx
  on public.orders (user_id, idempotency_key)
  where idempotency_key is not null;

create index orders_expired_holds_claim_idx
  on public.orders (inventory_hold_expires_at, hold_reconcile_locked_until)
  where inventory_state = 'held' and inventory_hold_expires_at is not null;

create index orders_provider_order_unknown_idx
  on public.orders (provider_order_attempted_at)
  where provider_order_state = 'unknown';

alter table public.order_items
  alter column line_index set not null,
  add constraint order_items_line_index_non_negative check (line_index >= 0),
  add constraint order_items_order_id_line_index_key unique (order_id, line_index);

-- ---------------------------------------------------------------------------
-- 3. Foundational RPC 1: public.create_order_and_hold_inventory(...) (§4.3)
-- ---------------------------------------------------------------------------
create or replace function public.create_order_and_hold_inventory(
  p_user_id uuid,
  p_idempotency_key text,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_address jsonb,
  p_items jsonb,
  p_subtotal integer,
  p_discount integer,
  p_coupon_code text,
  p_shipping integer,
  p_total integer,
  p_hold_minutes integer default 10
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_idempotency_key text;
  v_now timestamptz;
  v_expires_at timestamptz;
  v_order public.orders;
  v_elem record;
  v_idx integer;
  v_type text;
  v_str text;
  v_num numeric;
  v_req record;
  v_current_qty integer;
  c_uuid_regex constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  c_int_regex  constant text := '^[+-]?[0-9]+$';
begin
  -- 3.1 Input validation
  if p_user_id is null then
    raise exception 'p_user_id is required'
      using errcode = 'check_violation';
  end if;

  v_idempotency_key := pg_catalog.btrim(p_idempotency_key);
  if v_idempotency_key is null or pg_catalog.length(v_idempotency_key) not between 1 and 128 then
    raise exception 'p_idempotency_key must be a non-empty string between 1 and 128 characters'
      using errcode = 'check_violation';
  end if;

  if p_hold_minutes is null or p_hold_minutes < 1 then
    raise exception 'p_hold_minutes must be a positive integer'
      using errcode = 'check_violation';
  end if;

  if p_items is null
     or pg_catalog.jsonb_typeof(p_items) <> 'array'
     or pg_catalog.jsonb_array_length(p_items) = 0 then
    raise exception 'p_items must be a non-empty JSON array'
      using errcode = 'check_violation';
  end if;

  for v_elem in
    select elem.item, elem.ord
    from pg_catalog.jsonb_array_elements(p_items) with ordinality as elem(item, ord)
  loop
    v_idx := (v_elem.ord - 1)::integer;

    if pg_catalog.jsonb_typeof(v_elem.item) <> 'object' then
      raise exception 'p_items[%] must be a JSON object', v_idx
        using errcode = 'check_violation';
    end if;

    -- Validate variant_id (required valid UUID)
    if not (v_elem.item ? 'variant_id') or pg_catalog.jsonb_typeof(v_elem.item -> 'variant_id') <> 'string' then
      raise exception 'p_items[%].variant_id must be a valid UUID string', v_idx
        using errcode = 'check_violation';
    end if;

    v_str := pg_catalog.btrim(v_elem.item ->> 'variant_id');
    if v_str !~ c_uuid_regex then
      raise exception 'p_items[%].variant_id is not a valid UUID: "%"', v_idx, v_str
        using errcode = 'check_violation';
    end if;

    -- Validate product_id (required valid UUID)
    if not (v_elem.item ? 'product_id') or pg_catalog.jsonb_typeof(v_elem.item -> 'product_id') <> 'string' then
      raise exception 'p_items[%].product_id must be a valid UUID string', v_idx
        using errcode = 'check_violation';
    end if;

    v_str := pg_catalog.btrim(v_elem.item ->> 'product_id');
    if v_str !~ c_uuid_regex then
      raise exception 'p_items[%].product_id is not a valid UUID: "%"', v_idx, v_str
        using errcode = 'check_violation';
    end if;

    -- Validate quantity (positive integer 1..2147483647)
    if not (v_elem.item ? 'quantity') then
      raise exception 'p_items[%].quantity is required', v_idx
        using errcode = 'check_violation';
    end if;

    v_type := pg_catalog.jsonb_typeof(v_elem.item -> 'quantity');
    if v_type = 'number' then
      v_num := (v_elem.item ->> 'quantity')::numeric;
      if v_num <> pg_catalog.trunc(v_num) then
        raise exception 'p_items[%].quantity must be an integer', v_idx
          using errcode = 'check_violation';
      end if;
    elsif v_type = 'string' then
      v_str := v_elem.item ->> 'quantity';
      if v_str !~ c_int_regex then
        raise exception 'p_items[%].quantity must be an integer', v_idx
          using errcode = 'check_violation';
      end if;
      v_num := v_str::numeric;
    else
      raise exception 'p_items[%].quantity must be a positive integer', v_idx
        using errcode = 'check_violation';
    end if;

    if v_num < 1 or v_num > 2147483647 then
      raise exception 'p_items[%].quantity out of bounds (1..2147483647): %', v_idx, v_num
        using errcode = 'check_violation';
    end if;
  end loop;

  -- 3.2 Fast-path SELECT for sequential idempotent retries
  select *
  into v_order
  from public.orders
  where user_id = p_user_id
    and idempotency_key = v_idempotency_key;

  if found then
    return pg_catalog.jsonb_build_object(
      'order', pg_catalog.to_jsonb(v_order),
      'idempotent_replay', true
    );
  end if;

  -- 3.3 Insert-first idempotency claim
  v_now := pg_catalog.now();
  v_expires_at := v_now + pg_catalog.make_interval(mins => p_hold_minutes);

  insert into public.orders (
    user_id,
    idempotency_key,
    status,
    payment_state,
    fulfillment_state,
    inventory_state,
    provider_order_state,
    inventory_deducted_at,
    inventory_hold_expires_at,
    hold_reconcile_attempts,
    customer_name,
    customer_email,
    customer_phone,
    address,
    items,
    subtotal,
    discount,
    coupon_code,
    shipping,
    total
  ) values (
    p_user_id,
    v_idempotency_key,
    'pending_payment',
    'unpaid',
    'pending_payment',
    'held',
    'pending',
    v_now,
    v_expires_at,
    0,
    p_customer_name,
    p_customer_email,
    p_customer_phone,
    p_address,
    p_items,
    p_subtotal,
    coalesce(p_discount, 0),
    p_coupon_code,
    p_shipping,
    p_total
  )
  on conflict (user_id, idempotency_key) where idempotency_key is not null
  do nothing
  returning * into v_order;

  -- Concurrent loser path: winner committed; return original order untouched
  if not found then
    select *
    into v_order
    from public.orders
    where user_id = p_user_id
      and idempotency_key = v_idempotency_key;

    if not found then
      raise exception 'Concurrent idempotent order could not be retrieved for user_id=% idempotency_key=%',
        p_user_id, v_idempotency_key
        using errcode = 'serialization_failure';
    end if;

    return pg_catalog.jsonb_build_object(
      'order', pg_catalog.to_jsonb(v_order),
      'idempotent_replay', true
    );
  end if;

  -- 3.4 Winner path: aggregate by variant_id, lock in ASC order, verify & deduct atomically
  for v_req in
    select
      (pg_catalog.btrim(elem ->> 'variant_id'))::uuid as variant_id,
      sum((elem ->> 'quantity')::numeric::integer)::integer as total_qty
    from pg_catalog.jsonb_array_elements(p_items) as elem
    group by (pg_catalog.btrim(elem ->> 'variant_id'))::uuid
    order by (pg_catalog.btrim(elem ->> 'variant_id'))::uuid asc
  loop
    select vi.quantity
    into v_current_qty
    from public.variant_inventory vi
    where vi.variant_id = v_req.variant_id
    for update;

    if not found then
      raise exception 'Variant inventory not found for variant_id=%', v_req.variant_id
        using errcode = 'check_violation';
    end if;

    if v_current_qty < v_req.total_qty then
      raise exception 'Insufficient stock for variant_id=%: requested %, available %',
        v_req.variant_id, v_req.total_qty, v_current_qty
        using errcode = 'check_violation';
    end if;

    update public.variant_inventory
    set quantity = quantity - v_req.total_qty
    where variant_id = v_req.variant_id;
  end loop;

  return pg_catalog.jsonb_build_object(
    'order', pg_catalog.to_jsonb(v_order),
    'idempotent_replay', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Foundational RPC 2: public.restore_order_inventory(...) (§4.4)
-- ---------------------------------------------------------------------------
create or replace function public.restore_order_inventory(
  p_order_id uuid,
  p_reason text,
  p_operation_type text default 'hold_release'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_reason text;
  v_item_count integer;
  v_req record;
  v_current_qty integer;
  v_restored_items jsonb := '[]'::jsonb;
begin
  -- 4.1 Input validation
  if p_order_id is null then
    raise exception 'p_order_id is required'
      using errcode = 'check_violation';
  end if;

  v_reason := pg_catalog.btrim(p_reason);
  if v_reason is null or pg_catalog.length(v_reason) = 0 then
    raise exception 'p_reason is required'
      using errcode = 'check_violation';
  end if;

  if p_operation_type is null
     or p_operation_type not in ('hold_release', 'pre_shipment_cancellation') then
    raise exception 'Unsupported p_operation_type: "%"', coalesce(p_operation_type, '<NULL>')
      using errcode = 'check_violation';
  end if;

  -- 4.2 Cross-stage locking contract (§4.2): lock public.orders FOR UPDATE first
  select *
  into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Order % not found', p_order_id
      using errcode = 'no_data_found';
  end if;

  -- 4.3 Idempotent return when already restored
  if v_order.inventory_state = 'restored' then
    return pg_catalog.jsonb_build_object(
      'order_id', v_order.id,
      'restored', false,
      'already_restored', true,
      'inventory_state', 'restored',
      'restored_items', '[]'::jsonb
    );
  end if;

  -- 4.4 Self-enforcing operation / state matrix & internal safeguards
  if p_operation_type = 'hold_release' then
    if v_order.inventory_state <> 'held' then
      raise exception 'Operation hold_release requires inventory_state=held, found %', v_order.inventory_state
        using errcode = 'check_violation';
    end if;

    if v_order.payment_state <> 'unpaid' then
      raise exception 'Cannot release hold for order %: payment_state is %', p_order_id, v_order.payment_state
        using errcode = 'check_violation';
    end if;

    if v_order.razorpay_payment_id is not null then
      raise exception 'Cannot release hold for order %: razorpay_payment_id is present', p_order_id
        using errcode = 'check_violation';
    end if;

    if exists (select 1 from public.order_payments op where op.order_id = p_order_id) then
      raise exception 'Cannot release hold for order %: order_payments record exists', p_order_id
        using errcode = 'check_violation';
    end if;

    if exists (
      select 1
      from public.payment_attempts pa
      where pa.order_id = p_order_id
        and pa.status in ('authorized', 'captured')
    ) then
      raise exception 'Cannot release hold for order %: authorized or captured payment_attempt exists', p_order_id
        using errcode = 'check_violation';
    end if;

  elsif p_operation_type = 'pre_shipment_cancellation' then
    if v_order.inventory_state <> 'committed' then
      raise exception 'Operation pre_shipment_cancellation requires inventory_state=committed, found %', v_order.inventory_state
        using errcode = 'check_violation';
    end if;

    if v_order.status in ('shipped', 'delivered') then
      raise exception 'Cannot restore inventory for order %: order status is %', p_order_id, v_order.status
        using errcode = 'check_violation';
    end if;

    if v_order.shipped_at is not null then
      raise exception 'Cannot restore inventory for order %: shipped_at is set', p_order_id
        using errcode = 'check_violation';
    end if;

    if v_order.fulfillment_state in ('shipped', 'delivered', 'blocked_oos') then
      raise exception 'Cannot restore inventory for order %: fulfillment_state is %', p_order_id, v_order.fulfillment_state
        using errcode = 'check_violation';
    end if;
  end if;

  -- 4.5 All-or-nothing order_items validation before any stock mutation
  if v_order.items is null or pg_catalog.jsonb_typeof(v_order.items) <> 'array' then
    raise exception 'Cannot restore inventory for order %: orders.items is not a JSON array', p_order_id
      using errcode = 'check_violation';
  end if;

  select count(*)
  into v_item_count
  from public.order_items oi
  where oi.order_id = p_order_id;

  if v_item_count = 0 or v_item_count <> pg_catalog.jsonb_array_length(v_order.items) then
    raise exception 'Cannot restore inventory for order %: order_items count (%) does not match orders.items length (%)',
      p_order_id, v_item_count, pg_catalog.jsonb_array_length(v_order.items)
      using errcode = 'check_violation';
  end if;

  if exists (
    select 1
    from public.order_items oi
    where oi.order_id = p_order_id
      and (oi.variant_id is null or oi.quantity <= 0)
  ) then
    raise exception 'Cannot restore inventory for order %: order_items contains NULL variant_id or non-positive quantity', p_order_id
      using errcode = 'check_violation';
  end if;

  -- Lock all required variant_inventory rows in ASC order and verify existence before any increment
  for v_req in
    select
      oi.variant_id,
      sum(oi.quantity)::integer as total_qty
    from public.order_items oi
    where oi.order_id = p_order_id
    group by oi.variant_id
    order by oi.variant_id asc
  loop
    select vi.quantity
    into v_current_qty
    from public.variant_inventory vi
    where vi.variant_id = v_req.variant_id
    for update;

    if not found then
      raise exception 'Cannot restore inventory for order %: variant_inventory row missing for variant_id=%',
        p_order_id, v_req.variant_id
        using errcode = 'check_violation';
    end if;
  end loop;

  -- Increment stock atomically for all locked variants
  for v_req in
    select
      oi.variant_id,
      sum(oi.quantity)::integer as total_qty
    from public.order_items oi
    where oi.order_id = p_order_id
    group by oi.variant_id
    order by oi.variant_id asc
  loop
    update public.variant_inventory
    set quantity = quantity + v_req.total_qty
    where variant_id = v_req.variant_id
    returning quantity into v_current_qty;

    v_restored_items := v_restored_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'variant_id', v_req.variant_id,
        'restored_quantity', v_req.total_qty,
        'new_quantity', v_current_qty
      )
    );
  end loop;

  -- Mark inventory restored on public.orders
  update public.orders
  set
    inventory_state = 'restored',
    inventory_restored_at = pg_catalog.now(),
    inventory_restore_reason = v_reason
  where id = p_order_id;

  return pg_catalog.jsonb_build_object(
    'order_id', v_order.id,
    'restored', true,
    'already_restored', false,
    'inventory_state', 'restored',
    'restored_items', v_restored_items
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Foundational RPC 3: public.claim_expired_inventory_holds(...) (§4.5)
-- ---------------------------------------------------------------------------
create or replace function public.claim_expired_inventory_holds(
  p_limit integer default 20,
  p_lease_seconds integer default 120
)
returns setof public.orders
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit < 1 then
    raise exception 'p_limit must be a positive integer'
      using errcode = 'check_violation';
  end if;

  if p_lease_seconds is null or p_lease_seconds < 1 then
    raise exception 'p_lease_seconds must be a positive integer'
      using errcode = 'check_violation';
  end if;

  return query
  with claimed as (
    select o.id
    from public.orders o
    where o.inventory_state = 'held'
      and o.inventory_hold_expires_at is not null
      and o.inventory_hold_expires_at <= pg_catalog.now()
      and (
        o.hold_reconcile_locked_until is null
        or o.hold_reconcile_locked_until <= pg_catalog.now()
      )
    order by o.inventory_hold_expires_at asc, o.id asc
    limit p_limit
    for update skip locked
  )
  update public.orders o
  set
    hold_reconcile_locked_until = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
    hold_reconcile_attempts = o.hold_reconcile_attempts + 1
  from claimed c
  where o.id = c.id
  returning o.*;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Function ACLs & Restricted pg_proc Sweep (§4.6)
-- ---------------------------------------------------------------------------
revoke all on function public.create_order_and_hold_inventory(
  uuid, text, text, text, text, jsonb, jsonb, integer, integer, text, integer, integer, integer
) from public, anon, authenticated;

grant execute on function public.create_order_and_hold_inventory(
  uuid, text, text, text, text, jsonb, jsonb, integer, integer, text, integer, integer, integer
) to service_role;

revoke all on function public.restore_order_inventory(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.restore_order_inventory(uuid, text, text)
  to service_role;

revoke all on function public.claim_expired_inventory_holds(integer, integer)
  from public, anon, authenticated;

grant execute on function public.claim_expired_inventory_holds(integer, integer)
  to service_role;

-- Defensive pg_proc sweep strictly restricted to the 3 Stage 1 RPCs
do $$
declare
  v_proc record;
begin
  for v_proc in
    select p.oid::regprocedure as sig
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and p.proname = any (array[
        'create_order_and_hold_inventory',
        'restore_order_inventory',
        'claim_expired_inventory_holds'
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
