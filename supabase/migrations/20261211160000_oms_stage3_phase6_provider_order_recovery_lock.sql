-- ===========================================================================
-- Migration: OMS Stage 3 Phase 6 — Provider Order Recovery Lease & Fencing RPCs
-- ===========================================================================
--
-- Scope (Phase 6 — Additive Migration):
-- 1. Add two nullable lease columns on public.orders:
--      - provider_order_lock_token uuid
--      - provider_order_locked_until timestamptz
--    All existing constraints, indexes, triggers, and Stage 1/2/3 RPCs remain
--    completely untouched.
-- 2. Add public.claim_provider_order_operation(uuid, integer) — microsecond
--    FOR UPDATE lease acquisition RPC for both initial Razorpay order creation
--    and receipt-first recovery, using authoritative pg_catalog.now() and
--    respecting active hold_reconcile_locked_until leases.
-- 3. Add public.complete_provider_order_operation(...) — fenced completion RPC
--    that validates BOTH provider_order_lock_token AND current order/inventory
--    state before applying outcomes ('created', 'unknown', 'failed',
--    'release_only') and immediately clearing the lease.
-- 4. Enforce service_role-only EXECUTE grants with a defensive pg_proc sweep
--    strictly scoped to the two new functions.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. Additive Lease Columns on public.orders
-- ---------------------------------------------------------------------------
alter table public.orders
  add column provider_order_lock_token uuid,
  add column provider_order_locked_until timestamptz;

comment on column public.orders.provider_order_lock_token is
  'Fencing token (UUID) identifying the active owner of an in-flight Razorpay order creation or recovery operation.';

comment on column public.orders.provider_order_locked_until is
  'Authoritative DB-clock lease expiration timestamp for an in-flight Razorpay order creation or recovery operation.';

-- ---------------------------------------------------------------------------
-- 2. RPC 1: public.claim_provider_order_operation(uuid, integer)
-- ---------------------------------------------------------------------------
create or replace function public.claim_provider_order_operation(
  p_order_id uuid,
  p_lease_seconds integer default 35
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_now timestamptz;
  v_token uuid;
  v_locked_until timestamptz;
begin
  -- 2.1 Input validation
  if p_order_id is null then
    raise exception 'p_order_id is required'
      using errcode = 'check_violation';
  end if;

  if p_lease_seconds is null or p_lease_seconds < 1 or p_lease_seconds > 300 then
    raise exception 'p_lease_seconds must be between 1 and 300'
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

  v_now := pg_catalog.now();

  -- 2.3 Order, payment, inventory, and provider state checks
  if v_order.payment_state in ('captured', 'partially_refunded', 'refunded')
     or v_order.status in ('paid', 'shipped', 'delivered') then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'already_paid',
      'now', v_now,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  if v_order.status = 'cancelled'
     or v_order.fulfillment_state = 'cancelled'
     or v_order.inventory_state in ('restored', 'reallocation_failed_oos') then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'terminal_order',
      'now', v_now,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  if v_order.provider_order_state = 'created'
     and v_order.razorpay_order_id is not null then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'already_created',
      'now', v_now,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  if v_order.provider_order_state = 'failed' then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'provider_failed',
      'now', v_now,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  if v_order.inventory_state <> 'held' then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'invalid_inventory_state',
      'now', v_now,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  if v_order.provider_order_state not in ('pending', 'unknown') then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'invalid_provider_state',
      'now', v_now,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  -- 2.4 Mutual exclusion with Phase 8 expired-hold reconciliation lease
  if v_order.hold_reconcile_locked_until is not null
     and v_order.hold_reconcile_locked_until > v_now then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'reconciliation_in_progress',
      'locked_until', v_order.hold_reconcile_locked_until,
      'now', v_now,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  -- 2.5 Mutual exclusion with another active provider-order operation lease
  if v_order.provider_order_lock_token is not null
     and v_order.provider_order_locked_until is not null
     and v_order.provider_order_locked_until > v_now then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'in_progress',
      'locked_until', v_order.provider_order_locked_until,
      'now', v_now,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  -- 2.6 Issue fresh fencing token and short-lived lease
  v_token := pg_catalog.gen_random_uuid();
  v_locked_until := v_now + pg_catalog.make_interval(secs => p_lease_seconds);

  update public.orders
  set
    provider_order_lock_token = v_token,
    provider_order_locked_until = v_locked_until
  where id = p_order_id
  returning * into v_order;

  return pg_catalog.jsonb_build_object(
    'claimed', true,
    'lock_token', v_token,
    'locked_until', v_locked_until,
    'now', v_now,
    'order', pg_catalog.to_jsonb(v_order)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. RPC 2: public.complete_provider_order_operation(...)
-- ---------------------------------------------------------------------------
create or replace function public.complete_provider_order_operation(
  p_order_id uuid,
  p_lock_token uuid,
  p_outcome text,
  p_razorpay_order_id text default null,
  p_error text default null,
  p_attempted_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_now timestamptz;
  v_rzp_order_id text;
  v_error text;
  v_order_active boolean;
begin
  -- 3.1 Input validation
  if p_order_id is null then
    raise exception 'p_order_id is required'
      using errcode = 'check_violation';
  end if;

  if p_lock_token is null then
    raise exception 'p_lock_token is required'
      using errcode = 'check_violation';
  end if;

  if p_outcome is null
     or p_outcome not in ('created', 'unknown', 'failed', 'release_only') then
    raise exception 'Unsupported p_outcome: "%"', coalesce(p_outcome, '<NULL>')
      using errcode = 'check_violation';
  end if;

  v_rzp_order_id := nullif(pg_catalog.btrim(p_razorpay_order_id), '');
  if p_outcome = 'created' and v_rzp_order_id is null then
    raise exception 'p_razorpay_order_id is required when p_outcome is created'
      using errcode = 'check_violation';
  end if;

  v_error := nullif(pg_catalog.left(pg_catalog.btrim(p_error), 500), '');

  -- 3.2 Cross-stage locking contract: lock public.orders FOR UPDATE first
  select *
  into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Order % not found', p_order_id
      using errcode = 'no_data_found';
  end if;

  -- 3.3 Fencing check: stale owners must never overwrite state or clear a newer lock
  if v_order.provider_order_lock_token is distinct from p_lock_token then
    return pg_catalog.jsonb_build_object(
      'applied', false,
      'reason', 'stale_lock_token',
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  v_now := pg_catalog.now();

  -- 3.4 Validate current order and inventory state (not just the fencing token)
  v_order_active := (
    v_order.status = 'pending_payment'
    and v_order.payment_state = 'unpaid'
    and v_order.fulfillment_state = 'pending_payment'
    and v_order.inventory_state = 'held'
  );

  if p_outcome = 'release_only' then
    update public.orders
    set
      provider_order_lock_token = null,
      provider_order_locked_until = null
    where id = p_order_id
    returning * into v_order;

    return pg_catalog.jsonb_build_object(
      'applied', true,
      'order_active', v_order_active,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  if p_outcome = 'created' then
    if v_order.razorpay_order_id is not null then
      update public.orders
      set
        provider_order_lock_token = null,
        provider_order_locked_until = null
      where id = p_order_id
      returning * into v_order;

      if v_order.razorpay_order_id = v_rzp_order_id then
        return pg_catalog.jsonb_build_object(
          'applied', v_order_active,
          'already_attached', true,
          'attached', true,
          'reason', case when v_order_active then null else 'order_not_active' end,
          'order_active', v_order_active,
          'order', pg_catalog.to_jsonb(v_order)
        );
      end if;

      return pg_catalog.jsonb_build_object(
        'applied', false,
        'already_attached', true,
        'attached', false,
        'reason', 'different_provider_order_attached',
        'order_active', v_order_active,
        'order', pg_catalog.to_jsonb(v_order)
      );
    end if;

    -- Attach the live Razorpay order ID (preserving webhook/audit linkage even if the
    -- order became inactive mid-flight), and signal order_not_active when checkout
    -- must not proceed.
    update public.orders
    set
      razorpay_order_id = v_rzp_order_id,
      provider_order_state = 'created',
      provider_order_error = null,
      provider_order_attempted_at = coalesce(p_attempted_at, v_now),
      provider_order_lock_token = null,
      provider_order_locked_until = null
    where id = p_order_id
    returning * into v_order;

    return pg_catalog.jsonb_build_object(
      'applied', v_order_active,
      'already_attached', false,
      'attached', true,
      'reason', case when v_order_active then null else 'order_not_active' end,
      'order_active', v_order_active,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  -- p_outcome in ('unknown', 'failed')
  if v_order.razorpay_order_id is not null then
    update public.orders
    set
      provider_order_lock_token = null,
      provider_order_locked_until = null
    where id = p_order_id
    returning * into v_order;

    return pg_catalog.jsonb_build_object(
      'applied', false,
      'reason', 'already_attached',
      'order_active', v_order_active,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  if not v_order_active then
    update public.orders
    set
      provider_order_lock_token = null,
      provider_order_locked_until = null
    where id = p_order_id
    returning * into v_order;

    return pg_catalog.jsonb_build_object(
      'applied', false,
      'reason', 'order_not_active',
      'order_active', false,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  update public.orders
  set
    provider_order_state = p_outcome,
    provider_order_error = v_error,
    provider_order_attempted_at = coalesce(p_attempted_at, v_now),
    provider_order_lock_token = null,
    provider_order_locked_until = null
  where id = p_order_id
  returning * into v_order;

  return pg_catalog.jsonb_build_object(
    'applied', true,
    'order_active', true,
    'order', pg_catalog.to_jsonb(v_order)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Explicit ACLs & Scoped pg_proc Sweep (service_role only)
-- ---------------------------------------------------------------------------
revoke all on function public.claim_provider_order_operation(uuid, integer)
  from public, anon, authenticated;

grant execute on function public.claim_provider_order_operation(uuid, integer)
  to service_role;

revoke all on function public.complete_provider_order_operation(
  uuid, uuid, text, text, text, timestamptz
) from public, anon, authenticated;

grant execute on function public.complete_provider_order_operation(
  uuid, uuid, text, text, text, timestamptz
) to service_role;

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
        'claim_provider_order_operation',
        'complete_provider_order_operation'
      ])
  loop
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
  end loop;
end $$;
