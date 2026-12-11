-- ===========================================================================
-- Migration: OMS Stage 3 Phase 2 — Database Safety & Hardened cancel_order()
-- ===========================================================================
--
-- Scope (Phase 2 — Additive Migration):
-- 1. Refine public.restore_order_inventory(uuid, text, text) payment-attempt
--    restoration guard for 'hold_release' while preserving strictly append-only
--    public.payment_attempts:
--      - Any 'captured' payment_attempt always blocks hold release.
--      - An 'authorized' payment_attempt blocks hold release unless a matching
--        'failed' payment_attempt exists for the same order_id and same
--        non-null razorpay_payment_id.
--      - An 'authorized' payment_attempt with NULL razorpay_payment_id always
--        blocks hold release.
--      - All other Stage 1 safety checks and error-message contracts remain
--        preserved.
-- 2. Harden public.cancel_order(uuid):
--      - Preserve signature, return type, SECURITY DEFINER, SET search_path = '',
--        admin/service_role authorization check, and intended ACLs.
--      - Lock public.orders FOR UPDATE first.
--      - Reject actively held inventory (inventory_state = 'held').
--      - Return already-cancelled orders idempotently (Option 1) without
--        mutating stock or timestamps.
--      - Reject shipped, delivered, shipped_at-present, and blocked fulfillment
--        states.
--      - Delegate 'committed' inventory restoration to
--        public.restore_order_inventory(..., 'pre_shipment_cancellation').
--      - Never restore inventory for 'restored', 'not_deducted',
--        'legacy_untracked', or 'reallocation_failed_oos'.
--      - Update status = 'cancelled' and fulfillment_state = 'cancelled'
--        atomically (restoration failure aborts the entire transaction).
-- 3. Re-assert exact EXECUTE grants/revocations strictly restricted to the two
--    replaced functions.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. Refine public.restore_order_inventory(uuid, text, text)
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
  -- 1.1 Input validation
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

  -- 1.2 Cross-stage locking contract: lock public.orders FOR UPDATE first
  select *
  into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Order % not found', p_order_id
      using errcode = 'no_data_found';
  end if;

  -- 1.3 Idempotent return when already restored
  if v_order.inventory_state = 'restored' then
    return pg_catalog.jsonb_build_object(
      'order_id', v_order.id,
      'restored', false,
      'already_restored', true,
      'inventory_state', 'restored',
      'restored_items', '[]'::jsonb
    );
  end if;

  -- 1.4 Self-enforcing operation / state matrix & internal safeguards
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

    -- Refined append-only payment_attempts guard:
    --   - Any 'captured' attempt always blocks hold release.
    --   - Any 'authorized' attempt blocks hold release unless a matching 'failed'
    --     attempt exists for the exact same (order_id, non-null razorpay_payment_id).
    --   - Any 'authorized' attempt with NULL razorpay_payment_id always blocks.
    if exists (
      select 1
      from public.payment_attempts pa
      where pa.order_id = p_order_id
        and (
          pa.status = 'captured'
          or (
            pa.status = 'authorized'
            and (
              pa.razorpay_payment_id is null
              or not exists (
                select 1
                from public.payment_attempts pf
                where pf.order_id = p_order_id
                  and pf.status = 'failed'
                  and pf.razorpay_payment_id = pa.razorpay_payment_id
              )
            )
          )
        )
    ) then
      raise exception 'Cannot release hold for order %: unresolved authorized or captured payment_attempt exists', p_order_id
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

  -- 1.5 All-or-nothing order_items validation before any stock mutation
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
-- 2. Harden public.cancel_order(uuid)
-- ---------------------------------------------------------------------------
create or replace function public.cancel_order(p_order_id uuid)
returns public.orders
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
begin
  -- 2.1 Admin / service_role authorization check (must run before any read/return)
  if not public.is_admin()
     and coalesce(pg_catalog.current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     and coalesce(pg_catalog.current_setting('role', true), '') <> 'service_role'
  then
    raise exception 'Only admins can cancel orders'
      using errcode = '42501';
  end if;

  if p_order_id is null then
    raise exception 'p_order_id is required'
      using errcode = 'check_violation';
  end if;

  -- 2.2 Cross-stage locking contract: lock public.orders FOR UPDATE first
  select *
  into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Order % not found', p_order_id
      using errcode = 'no_data_found';
  end if;

  -- 2.3 Reject actively held inventory (must be released through hold_release / reconciliation)
  if v_order.inventory_state = 'held' then
    raise exception 'Cannot cancel order %: active inventory hold must be released through reconciliation', p_order_id
      using errcode = 'check_violation';
  end if;

  -- 2.4 Idempotent return for already-cancelled orders (Option 1)
  if v_order.status = 'cancelled' and v_order.fulfillment_state = 'cancelled' then
    if v_order.inventory_state = 'committed' then
      raise exception 'Cannot cancel order %: inconsistent state (cancelled order still has committed inventory)', p_order_id
        using errcode = 'check_violation';
    end if;

    return v_order;
  end if;

  -- 2.5 Reject shipped, delivered, shipped_at-present, and blocked fulfillment states
  if v_order.status in ('shipped', 'delivered') then
    raise exception 'Cannot cancel order %: order status is %', p_order_id, v_order.status
      using errcode = 'check_violation';
  end if;

  if v_order.shipped_at is not null then
    raise exception 'Cannot cancel order %: order has already been shipped', p_order_id
      using errcode = 'check_violation';
  end if;

  if v_order.fulfillment_state in ('shipped', 'delivered', 'blocked_oos') then
    raise exception 'Cannot cancel order %: fulfillment_state is %', p_order_id, v_order.fulfillment_state
      using errcode = 'check_violation';
  end if;

  -- 2.6 Inventory restoration strictly driven by inventory_state
  if v_order.inventory_state = 'committed' then
    perform public.restore_order_inventory(
      p_order_id,
      'admin_cancel_order',
      'pre_shipment_cancellation'
    );
  elsif v_order.inventory_state in (
    'restored',
    'not_deducted',
    'legacy_untracked',
    'reallocation_failed_oos'
  ) then
    -- Eligible for cancellation with zero inventory mutation
    null;
  else
    raise exception 'Cannot cancel order %: unsupported inventory_state %',
      p_order_id, coalesce(v_order.inventory_state, '<NULL>')
      using errcode = 'check_violation';
  end if;

  -- 2.7 Atomically transition order status and fulfillment_state to cancelled
  update public.orders
  set
    status = 'cancelled',
    fulfillment_state = 'cancelled'
  where id = p_order_id
  returning * into v_order;

  return v_order;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Explicit ACLs & Defensive pg_proc Sweep (strictly restricted to the 2 RPCs)
-- ---------------------------------------------------------------------------
revoke all on function public.restore_order_inventory(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.restore_order_inventory(uuid, text, text)
  to service_role;

revoke all on function public.cancel_order(uuid)
  from public, anon;

grant execute on function public.cancel_order(uuid)
  to authenticated, service_role;

do $$
declare
  v_proc record;
begin
  for v_proc in
    select
      p.proname,
      pg_catalog.pg_get_function_identity_arguments(p.oid) as identity_args
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and p.proname = any (array[
        'restore_order_inventory',
        'cancel_order'
      ])
  loop
    if v_proc.proname = 'restore_order_inventory' then
      execute pg_catalog.format(
        'revoke all on function public.%I(%s) from public, anon, authenticated',
        v_proc.proname,
        v_proc.identity_args
      );
      execute pg_catalog.format(
        'grant execute on function public.%I(%s) to service_role',
        v_proc.proname,
        v_proc.identity_args
      );
    elsif v_proc.proname = 'cancel_order' then
      execute pg_catalog.format(
        'revoke all on function public.%I(%s) from public, anon',
        v_proc.proname,
        v_proc.identity_args
      );
      execute pg_catalog.format(
        'grant execute on function public.%I(%s) to authenticated, service_role',
        v_proc.proname,
        v_proc.identity_args
      );
    end if;
  end loop;
end $$;
