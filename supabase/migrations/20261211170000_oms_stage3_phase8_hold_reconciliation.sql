-- ===========================================================================
-- Migration: OMS Stage 3 Phase 8A — Expired Hold Reconciliation Safety Foundation
-- ===========================================================================
--
-- Scope (Phase 8A — Additive Migration):
-- 1. Add two reconciliation ownership & manual-review columns to public.orders:
--      - hold_reconcile_lock_token uuid (fencing token for stale-worker safety)
--      - hold_reconcile_requires_review boolean not null default false
--    All existing constraints, indexes, triggers, and Stage 1/2/3 RPCs remain
--    completely untouched except claim_expired_inventory_holds().
-- 2. Refine public.claim_expired_inventory_holds(integer, integer):
--      - Preserve exact signature, return type (setof public.orders),
--        FOR UPDATE SKIP LOCKED disjoint claiming, and service_role-only ACL.
--      - Issue a fresh UUID fencing token (hold_reconcile_lock_token) on claim.
--      - Exclude captured/paid orders (payment_state = 'unpaid',
--        razorpay_payment_id IS NULL, no primary order_payments row).
--      - Exclude orders escalated for manual review
--        (hold_reconcile_requires_review = false).
--      - Respect active Phase 6 provider-order leases
--        (provider_order_locked_until IS NULL OR <= now()) for symmetric
--        mutual exclusion.
-- 3. Add public.complete_hold_reconciliation(...) — atomic, fenced completion
--    RPC validating BOTH hold_reconcile_lock_token AND active lease before
--    applying reconciliation outcomes:
--      - 'attach_provider_order' (keeps active lease for payment inspection)
--      - 'restore_hold' (delegates atomically to restore_order_inventory)
--      - 'preserve_captured'
--      - 'defer_retry' (sets backoff via hold_reconcile_locked_until)
--      - 'mark_manual_review' (sets hold_reconcile_requires_review = true)
--      - 'release_claim' (releases unprocessed claim when run budget expires)
-- 4. Enforce exact service_role-only EXECUTE grants with a defensive pg_proc
--    sweep strictly scoped to the two functions.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. Additive Reconciliation Ownership & Review Columns on public.orders
-- ---------------------------------------------------------------------------
alter table public.orders
  add column hold_reconcile_lock_token uuid,
  add column hold_reconcile_requires_review boolean not null default false;

comment on column public.orders.hold_reconcile_lock_token is
  'Fencing token (UUID) identifying the active owner of an in-flight expired-hold reconciliation lease.';

comment on column public.orders.hold_reconcile_requires_review is
  'True when expired-hold reconciliation encountered an ambiguous or unresolved state requiring manual review; excludes the order from automatic re-claiming.';

-- ---------------------------------------------------------------------------
-- 2. Refine public.claim_expired_inventory_holds(integer, integer)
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
declare
  v_now timestamptz;
begin
  if p_limit is null or p_limit < 1 then
    raise exception 'p_limit must be a positive integer'
      using errcode = 'check_violation';
  end if;

  if p_lease_seconds is null or p_lease_seconds < 1 then
    raise exception 'p_lease_seconds must be a positive integer'
      using errcode = 'check_violation';
  end if;

  v_now := pg_catalog.now();

  return query
  with claimed as (
    select o.id
    from public.orders o
    where o.inventory_state = 'held'
      and o.payment_state = 'unpaid'
      and o.razorpay_payment_id is null
      and o.hold_reconcile_requires_review = false
      and o.inventory_hold_expires_at is not null
      and o.inventory_hold_expires_at <= v_now
      and (
        o.hold_reconcile_locked_until is null
        or o.hold_reconcile_locked_until <= v_now
      )
      and (
        o.provider_order_locked_until is null
        or o.provider_order_locked_until <= v_now
      )
      and not exists (
        select 1
        from public.order_payments op
        where op.order_id = o.id
          and op.is_primary = true
      )
    order by o.inventory_hold_expires_at asc, o.id asc
    limit p_limit
    for update skip locked
  )
  update public.orders o
  set
    hold_reconcile_lock_token = pg_catalog.gen_random_uuid(),
    hold_reconcile_locked_until = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
    hold_reconcile_attempts = o.hold_reconcile_attempts + 1
  from claimed c
  where o.id = c.id
  returning o.*;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. New Fenced Completion RPC: public.complete_hold_reconciliation(...)
-- ---------------------------------------------------------------------------
create or replace function public.complete_hold_reconciliation(
  p_order_id uuid,
  p_lock_token uuid,
  p_action text,
  p_reason text default null,
  p_error text default null,
  p_razorpay_order_id text default null,
  p_retry_after_seconds integer default null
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
  v_reason text;
  v_error text;
  v_retry_secs integer;
  v_restore_result jsonb;
  v_guard_err text;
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

  if p_action is null
     or p_action not in (
       'attach_provider_order',
       'restore_hold',
       'preserve_captured',
       'defer_retry',
       'mark_manual_review',
       'release_claim'
     ) then
    raise exception 'Unsupported p_action: "%"', coalesce(p_action, '<NULL>')
      using errcode = 'check_violation';
  end if;

  v_rzp_order_id := nullif(pg_catalog.btrim(p_razorpay_order_id), '');
  if p_action = 'attach_provider_order' and v_rzp_order_id is null then
    raise exception 'p_razorpay_order_id is required when p_action is attach_provider_order'
      using errcode = 'check_violation';
  end if;

  v_reason := coalesce(nullif(pg_catalog.btrim(p_reason), ''), 'hold_expired_unpaid');
  v_error := nullif(pg_catalog.left(pg_catalog.btrim(p_error), 500), '');

  if p_retry_after_seconds is not null and (p_retry_after_seconds < 0 or p_retry_after_seconds > 86400) then
    raise exception 'p_retry_after_seconds must be between 0 and 86400'
      using errcode = 'check_violation';
  end if;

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

  v_now := pg_catalog.now();

  -- 3.3 Fencing check: stale workers must never overwrite state or clear a newer lease
  if v_order.hold_reconcile_lock_token is distinct from p_lock_token then
    return pg_catalog.jsonb_build_object(
      'applied', false,
      'reason', 'stale_lock_token',
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  -- For state-mutating actions, also require an unexpired lease so a stalled worker
  -- cannot mutate state after its lease expired even before another worker reclaims.
  if p_action <> 'release_claim'
     and (v_order.hold_reconcile_locked_until is null or v_order.hold_reconcile_locked_until <= v_now) then
    return pg_catalog.jsonb_build_object(
      'applied', false,
      'reason', 'lease_expired',
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  -- 3.4 Action: release_claim (worker ran out of execution budget before starting this order)
  if p_action = 'release_claim' then
    update public.orders
    set
      hold_reconcile_lock_token = null,
      hold_reconcile_locked_until = null,
      hold_reconcile_attempts = greatest(0, hold_reconcile_attempts - 1)
    where id = p_order_id
    returning * into v_order;

    return pg_catalog.jsonb_build_object(
      'applied', true,
      'action', 'release_claim',
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  -- 3.5 Action: attach_provider_order (preserves active reconciliation lease & token)
  if p_action = 'attach_provider_order' then
    if v_order.razorpay_order_id is not null then
      if v_order.razorpay_order_id = v_rzp_order_id then
        return pg_catalog.jsonb_build_object(
          'applied', true,
          'action', 'attach_provider_order',
          'already_attached', true,
          'order', pg_catalog.to_jsonb(v_order)
        );
      end if;

      return pg_catalog.jsonb_build_object(
        'applied', false,
        'action', 'attach_provider_order',
        'reason', 'different_provider_order_attached',
        'order', pg_catalog.to_jsonb(v_order)
      );
    end if;

    update public.orders
    set
      razorpay_order_id = v_rzp_order_id,
      provider_order_state = 'created',
      provider_order_error = null
    where id = p_order_id
    returning * into v_order;

    return pg_catalog.jsonb_build_object(
      'applied', true,
      'action', 'attach_provider_order',
      'already_attached', false,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  -- 3.6 Action: preserve_captured
  if p_action = 'preserve_captured' then
    update public.orders
    set
      hold_reconcile_lock_token = null,
      hold_reconcile_locked_until = null,
      hold_reconcile_last_error = null
    where id = p_order_id
    returning * into v_order;

    return pg_catalog.jsonb_build_object(
      'applied', true,
      'action', 'preserve_captured',
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  -- 3.7 Action: defer_retry (applies backoff via hold_reconcile_locked_until)
  if p_action = 'defer_retry' then
    v_retry_secs := coalesce(p_retry_after_seconds, 0);

    update public.orders
    set
      hold_reconcile_lock_token = null,
      hold_reconcile_locked_until = case
        when v_retry_secs > 0 then v_now + pg_catalog.make_interval(secs => v_retry_secs)
        else null
      end,
      hold_reconcile_last_error = v_error
    where id = p_order_id
    returning * into v_order;

    return pg_catalog.jsonb_build_object(
      'applied', true,
      'action', 'defer_retry',
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  -- 3.8 Action: mark_manual_review (preserves inventory and stops automatic re-claiming)
  if p_action = 'mark_manual_review' then
    update public.orders
    set
      hold_reconcile_lock_token = null,
      hold_reconcile_locked_until = null,
      hold_reconcile_requires_review = true,
      hold_reconcile_last_error = coalesce(v_error, 'Escalated for manual review')
    where id = p_order_id
    returning * into v_order;

    return pg_catalog.jsonb_build_object(
      'applied', true,
      'action', 'mark_manual_review',
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  -- 3.9 Action: restore_hold (DB is final authority via restore_order_inventory)
  if v_order.inventory_state = 'restored' then
    update public.orders
    set
      hold_reconcile_lock_token = null,
      hold_reconcile_locked_until = null,
      hold_reconcile_last_error = null
    where id = p_order_id
    returning * into v_order;

    return pg_catalog.jsonb_build_object(
      'applied', true,
      'action', 'restore_hold',
      'restored', false,
      'already_restored', true,
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  if v_order.payment_state <> 'unpaid' or v_order.razorpay_payment_id is not null then
    update public.orders
    set
      hold_reconcile_lock_token = null,
      hold_reconcile_locked_until = null,
      hold_reconcile_last_error = null
    where id = p_order_id
    returning * into v_order;

    return pg_catalog.jsonb_build_object(
      'applied', false,
      'action', 'restore_hold',
      'reason', 'payment_already_recorded',
      'order', pg_catalog.to_jsonb(v_order)
    );
  end if;

  begin
    v_restore_result := public.restore_order_inventory(
      p_order_id,
      v_reason,
      'hold_release'
    );
  exception
    when check_violation then
      v_guard_err := pg_catalog.left(SQLERRM, 500);
      v_retry_secs := coalesce(p_retry_after_seconds, 300);

      update public.orders
      set
        hold_reconcile_lock_token = null,
        hold_reconcile_locked_until = case
          when v_retry_secs > 0 then v_now + pg_catalog.make_interval(secs => v_retry_secs)
          else null
        end,
        hold_reconcile_last_error = v_guard_err
      where id = p_order_id
      returning * into v_order;

      return pg_catalog.jsonb_build_object(
        'applied', false,
        'action', 'restore_hold',
        'reason', 'restore_blocked_by_guard',
        'error', v_guard_err,
        'order', pg_catalog.to_jsonb(v_order)
      );
  end;

  update public.orders
  set
    hold_reconcile_lock_token = null,
    hold_reconcile_locked_until = null,
    hold_reconcile_last_error = null,
    hold_reconcile_requires_review = false
  where id = p_order_id
  returning * into v_order;

  return pg_catalog.jsonb_build_object(
    'applied', true,
    'action', 'restore_hold',
    'restored', coalesce((v_restore_result ->> 'restored')::boolean, false),
    'already_restored', coalesce((v_restore_result ->> 'already_restored')::boolean, false),
    'restore_result', v_restore_result,
    'order', pg_catalog.to_jsonb(v_order)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Explicit ACLs & Scoped pg_proc Sweep (service_role only)
-- ---------------------------------------------------------------------------
revoke all on function public.claim_expired_inventory_holds(integer, integer)
  from public, anon, authenticated;

grant execute on function public.claim_expired_inventory_holds(integer, integer)
  to service_role;

revoke all on function public.complete_hold_reconciliation(
  uuid, uuid, text, text, text, text, integer
) from public, anon, authenticated;

grant execute on function public.complete_hold_reconciliation(
  uuid, uuid, text, text, text, text, integer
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
        'claim_expired_inventory_holds',
        'complete_hold_reconciliation'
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
