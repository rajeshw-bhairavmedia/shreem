-- ===========================================================================
-- Migration: OMS Stage 2 — Durable Payment Capture & Attempt Recording RPCs
-- ===========================================================================
--
-- Scope (Stage 2):
-- 1. Partial lookup index on public.orders(razorpay_order_id) to support
--    fast order lookup & FOR UPDATE locking during payment verification.
-- 2. public.record_captured_payment(...) — Atomic, idempotent, concurrency-safe
--    provider-verified captured payment recording. Never deducts inventory,
--    never allocates invoices, never consumes coupons, never finalizes
--    fulfillment.
-- 3. public.record_payment_attempt(...) — Minimal lifecycle telemetry for
--    created, authorized, captured, and failed payment attempts. Locks
--    public.orders FOR UPDATE before inserting so authorized attempts serialize
--    safely with Stage 1 public.restore_order_inventory() guards.
-- 4. Least-privilege SECURITY DEFINER hardening: SET search_path = '',
--    fully schema-qualified references, service_role-only EXECUTE grants.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. Partial Index for Razorpay Order Lookup
-- ---------------------------------------------------------------------------
create index if not exists orders_razorpay_order_id_idx
  on public.orders (razorpay_order_id)
  where razorpay_order_id is not null;

-- ---------------------------------------------------------------------------
-- 2. RPC 1: public.record_captured_payment(...)
-- ---------------------------------------------------------------------------
create or replace function public.record_captured_payment(
  p_razorpay_payment_id text,
  p_razorpay_order_id text,
  p_amount_paise bigint,
  p_currency text,
  p_captured_at timestamptz,
  p_evidence_source text,
  p_provider_payload jsonb default '{}'::jsonb,
  p_expected_order_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rzp_payment_id text;
  v_rzp_order_id text;
  v_currency text;
  v_payload jsonb;
  v_order public.orders;
  v_order_found boolean := false;
  v_existing public.order_payments;
  v_payment public.order_payments;
  v_match_status text;
  v_is_primary boolean := false;
  v_target_order_id uuid := null;
  v_has_primary boolean := false;
  v_requires_review boolean := false;
begin
  -- 2.1 Input validation
  v_rzp_payment_id := nullif(pg_catalog.btrim(p_razorpay_payment_id), '');
  if v_rzp_payment_id is null then
    raise exception 'p_razorpay_payment_id is required'
      using errcode = 'check_violation';
  end if;

  v_rzp_order_id := nullif(pg_catalog.btrim(p_razorpay_order_id), '');

  if p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'p_amount_paise must be a positive integer'
      using errcode = 'check_violation';
  end if;

  v_currency := pg_catalog.upper(nullif(pg_catalog.btrim(p_currency), ''));
  if v_currency is null or v_currency !~ '^[A-Z]{3}$' then
    raise exception 'p_currency must be a 3-letter ISO currency code'
      using errcode = 'check_violation';
  end if;

  if p_captured_at is null then
    raise exception 'p_captured_at is required'
      using errcode = 'check_violation';
  end if;

  if p_evidence_source is null
     or p_evidence_source not in ('razorpay_api', 'razorpay_webhook_verified', 'reconciliation_api') then
    raise exception 'Unsupported p_evidence_source: "%"', coalesce(p_evidence_source, '<NULL>')
      using errcode = 'check_violation';
  end if;

  v_payload := coalesce(p_provider_payload, '{}'::jsonb);

  -- 2.2 Cross-stage locking contract: lock public.orders FOR UPDATE first
  --     when a local order matches p_razorpay_order_id.
  if v_rzp_order_id is not null then
    select *
    into v_order
    from public.orders
    where razorpay_order_id = v_rzp_order_id
    for update;

    v_order_found := found;
  end if;

  -- 2.3 Idempotency check: if this Razorpay payment ID was already recorded,
  --     return the existing record without modifying state.
  select *
  into v_existing
  from public.order_payments
  where razorpay_payment_id = v_rzp_payment_id;

  if found then
    if not v_order_found and v_existing.order_id is not null then
      select *
      into v_order
      from public.orders
      where id = v_existing.order_id;
      v_order_found := found;
    end if;

    v_requires_review := (v_existing.match_status <> 'matched')
      or (v_order_found and v_order.inventory_state in ('restored', 'reallocation_failed_oos'));

    return pg_catalog.jsonb_build_object(
      'idempotent_replay', true,
      'payment', pg_catalog.to_jsonb(v_existing),
      'order_id', v_existing.order_id,
      'order_number', case when v_order_found then v_order.order_number else null end,
      'customer_email', case when v_order_found then v_order.customer_email else null end,
      'total', case when v_order_found then v_order.total else null end,
      'total_paise', case when v_order_found then v_order.total_paise else null end,
      'match_status', v_existing.match_status,
      'is_primary', v_existing.is_primary,
      'payment_state', case when v_order_found then v_order.payment_state else null end,
      'fulfillment_state', case when v_order_found then v_order.fulfillment_state else null end,
      'inventory_state', case when v_order_found then v_order.inventory_state else null end,
      'requires_review', v_requires_review
    );
  end if;

  -- 2.4 Classify match_status and primary eligibility.
  --     Never attach a payment to an unrelated local order.
  if not v_order_found then
    v_target_order_id := null;
    v_match_status := 'unmatched';
    v_is_primary := false;
  else
    v_target_order_id := v_order.id;

    if p_expected_order_id is not null and p_expected_order_id <> v_order.id then
      v_match_status := 'order_mismatch';
      v_is_primary := false;
    elsif v_currency <> 'INR' then
      v_match_status := 'currency_mismatch';
      v_is_primary := false;
    elsif p_amount_paise <> v_order.total_paise then
      v_match_status := 'amount_mismatch';
      v_is_primary := false;
    else
      select exists (
        select 1
        from public.order_payments op
        where op.order_id = v_order.id
          and op.is_primary = true
      )
      into v_has_primary;

      if v_has_primary then
        v_match_status := 'duplicate_capture';
        v_is_primary := false;
      else
        v_match_status := 'matched';
        v_is_primary := true;
      end if;
    end if;
  end if;

  -- 2.5 Atomically insert captured payment record (race-safe for unmatched rows too).
  insert into public.order_payments (
    order_id,
    razorpay_order_id,
    razorpay_payment_id,
    amount_paise,
    currency,
    status,
    match_status,
    is_primary,
    captured_at,
    verified_at,
    evidence_source,
    provider_payload
  ) values (
    v_target_order_id,
    v_rzp_order_id,
    v_rzp_payment_id,
    p_amount_paise,
    v_currency,
    'captured',
    v_match_status,
    v_is_primary,
    p_captured_at,
    pg_catalog.now(),
    p_evidence_source,
    v_payload
  )
  on conflict (razorpay_payment_id) do nothing
  returning * into v_payment;

  -- Concurrent loser path (possible for unmatched payments where no order row was locked):
  if not found then
    select *
    into v_existing
    from public.order_payments
    where razorpay_payment_id = v_rzp_payment_id;

    if not found then
      raise exception 'Concurrent captured payment % could not be retrieved', v_rzp_payment_id
        using errcode = 'serialization_failure';
    end if;

    if not v_order_found and v_existing.order_id is not null then
      select *
      into v_order
      from public.orders
      where id = v_existing.order_id;
      v_order_found := found;
    end if;

    v_requires_review := (v_existing.match_status <> 'matched')
      or (v_order_found and v_order.inventory_state in ('restored', 'reallocation_failed_oos'));

    return pg_catalog.jsonb_build_object(
      'idempotent_replay', true,
      'payment', pg_catalog.to_jsonb(v_existing),
      'order_id', v_existing.order_id,
      'order_number', case when v_order_found then v_order.order_number else null end,
      'customer_email', case when v_order_found then v_order.customer_email else null end,
      'total', case when v_order_found then v_order.total else null end,
      'total_paise', case when v_order_found then v_order.total_paise else null end,
      'match_status', v_existing.match_status,
      'is_primary', v_existing.is_primary,
      'payment_state', case when v_order_found then v_order.payment_state else null end,
      'fulfillment_state', case when v_order_found then v_order.fulfillment_state else null end,
      'inventory_state', case when v_order_found then v_order.inventory_state else null end,
      'requires_review', v_requires_review
    );
  end if;

  -- 2.6 Record captured payment attempt telemetry (idempotent).
  insert into public.payment_attempts (
    order_id,
    razorpay_order_id,
    razorpay_payment_id,
    status,
    amount_paise,
    currency,
    source,
    provider_payload,
    observed_at
  ) values (
    v_target_order_id,
    v_rzp_order_id,
    v_rzp_payment_id,
    'captured',
    p_amount_paise,
    v_currency,
    case p_evidence_source
      when 'razorpay_webhook_verified' then 'webhook'
      when 'reconciliation_api' then 'reconciler'
      else 'browser_verify'
    end,
    v_payload,
    pg_catalog.now()
  )
  on conflict (razorpay_payment_id, status) where razorpay_payment_id is not null
  do nothing;

  -- 2.7 Update public.orders ONLY for a valid matched primary capture.
  --     Never touch inventory_state, variant_inventory, invoice_number,
  --     coupons, or legacy orders.status (Stage 4 handles finalization).
  if v_is_primary and v_order_found then
    update public.orders
    set
      payment_state = case
        when payment_state = 'unpaid' then 'captured'
        else payment_state
      end,
      fulfillment_state = case
        when fulfillment_state = 'pending_payment' then 'awaiting_finalization'
        else fulfillment_state
      end,
      razorpay_payment_id = coalesce(razorpay_payment_id, v_rzp_payment_id),
      paid_at = coalesce(paid_at, p_captured_at)
    where id = v_order.id
    returning * into v_order;
  end if;

  v_requires_review := (v_payment.match_status <> 'matched')
    or (v_order_found and v_order.inventory_state in ('restored', 'reallocation_failed_oos'));

  return pg_catalog.jsonb_build_object(
    'idempotent_replay', false,
    'payment', pg_catalog.to_jsonb(v_payment),
    'order_id', v_payment.order_id,
    'order_number', case when v_order_found then v_order.order_number else null end,
    'customer_email', case when v_order_found then v_order.customer_email else null end,
    'total', case when v_order_found then v_order.total else null end,
    'total_paise', case when v_order_found then v_order.total_paise else null end,
    'match_status', v_payment.match_status,
    'is_primary', v_payment.is_primary,
    'payment_state', case when v_order_found then v_order.payment_state else null end,
    'fulfillment_state', case when v_order_found then v_order.fulfillment_state else null end,
    'inventory_state', case when v_order_found then v_order.inventory_state else null end,
    'requires_review', v_requires_review
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. RPC 2: public.record_payment_attempt(...)
-- ---------------------------------------------------------------------------
create or replace function public.record_payment_attempt(
  p_order_id uuid,
  p_razorpay_order_id text,
  p_razorpay_payment_id text,
  p_status text,
  p_source text,
  p_amount_paise bigint default null,
  p_currency text default null,
  p_error_code text default null,
  p_error_description text default null,
  p_provider_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rzp_order_id text;
  v_rzp_payment_id text;
  v_currency text;
  v_payload jsonb;
  v_order public.orders;
  v_resolved_order_id uuid := null;
  v_attempt public.payment_attempts;
  v_replay boolean := false;
begin
  -- 3.1 Input validation
  if p_status is null or p_status not in ('created', 'authorized', 'captured', 'failed') then
    raise exception 'Unsupported payment attempt status: "%"', coalesce(p_status, '<NULL>')
      using errcode = 'check_violation';
  end if;

  if p_source is null or p_source not in ('browser_verify', 'webhook', 'reconciler') then
    raise exception 'Unsupported payment attempt source: "%"', coalesce(p_source, '<NULL>')
      using errcode = 'check_violation';
  end if;

  if p_amount_paise is not null and p_amount_paise <= 0 then
    raise exception 'p_amount_paise must be positive when provided'
      using errcode = 'check_violation';
  end if;

  v_currency := pg_catalog.upper(nullif(pg_catalog.btrim(p_currency), ''));
  if v_currency is not null and v_currency !~ '^[A-Z]{3}$' then
    raise exception 'p_currency must be a 3-letter ISO currency code when provided'
      using errcode = 'check_violation';
  end if;

  v_rzp_order_id := nullif(pg_catalog.btrim(p_razorpay_order_id), '');
  v_rzp_payment_id := nullif(pg_catalog.btrim(p_razorpay_payment_id), '');
  v_payload := coalesce(p_provider_payload, '{}'::jsonb);

  -- 3.2 Cross-stage locking contract: lock public.orders FOR UPDATE before
  --     inserting payment_attempts so authorized attempts serialize cleanly
  --     with public.restore_order_inventory().
  if p_order_id is not null then
    select *
    into v_order
    from public.orders
    where id = p_order_id
    for update;

    if found then
      v_resolved_order_id := v_order.id;
    end if;
  elsif v_rzp_order_id is not null then
    select *
    into v_order
    from public.orders
    where razorpay_order_id = v_rzp_order_id
    for update;

    if found then
      v_resolved_order_id := v_order.id;
    end if;
  end if;

  -- 3.3 Idempotent insert into public.payment_attempts.
  if v_rzp_payment_id is not null then
    insert into public.payment_attempts (
      order_id,
      razorpay_order_id,
      razorpay_payment_id,
      status,
      amount_paise,
      currency,
      error_code,
      error_description,
      source,
      provider_payload,
      observed_at
    ) values (
      v_resolved_order_id,
      v_rzp_order_id,
      v_rzp_payment_id,
      p_status,
      p_amount_paise,
      v_currency,
      nullif(pg_catalog.btrim(p_error_code), ''),
      nullif(pg_catalog.btrim(p_error_description), ''),
      p_source,
      v_payload,
      pg_catalog.now()
    )
    on conflict (razorpay_payment_id, status) where razorpay_payment_id is not null
    do nothing
    returning * into v_attempt;

    if not found then
      v_replay := true;
      select *
      into v_attempt
      from public.payment_attempts
      where razorpay_payment_id = v_rzp_payment_id
        and status = p_status;
    end if;
  else
    insert into public.payment_attempts (
      order_id,
      razorpay_order_id,
      razorpay_payment_id,
      status,
      amount_paise,
      currency,
      error_code,
      error_description,
      source,
      provider_payload,
      observed_at
    ) values (
      v_resolved_order_id,
      v_rzp_order_id,
      null,
      p_status,
      p_amount_paise,
      v_currency,
      nullif(pg_catalog.btrim(p_error_code), ''),
      nullif(pg_catalog.btrim(p_error_description), ''),
      p_source,
      v_payload,
      pg_catalog.now()
    )
    returning * into v_attempt;
  end if;

  return pg_catalog.jsonb_build_object(
    'idempotent_replay', v_replay,
    'attempt', pg_catalog.to_jsonb(v_attempt),
    'order_id', v_attempt.order_id,
    'status', v_attempt.status
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Function ACLs & Restricted pg_proc Sweep (service_role only)
-- ---------------------------------------------------------------------------
revoke all on function public.record_captured_payment(
  text, text, bigint, text, timestamptz, text, jsonb, uuid
) from public, anon, authenticated;

grant execute on function public.record_captured_payment(
  text, text, bigint, text, timestamptz, text, jsonb, uuid
) to service_role;

revoke all on function public.record_payment_attempt(
  uuid, text, text, text, text, bigint, text, text, text, jsonb
) from public, anon, authenticated;

grant execute on function public.record_payment_attempt(
  uuid, text, text, text, text, bigint, text, text, text, jsonb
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
        'record_captured_payment',
        'record_payment_attempt'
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
