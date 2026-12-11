-- ===========================================================================
-- Migration: M1 — OMS Stage 1 Expand Schema, Four New OMS Tables, Triggers & ACLs
-- ===========================================================================
--
-- Scope (Stage 1 — M1):
-- 1. Additive columns on public.orders (total_paise generated column + 14
--    nullable OMS lifecycle / hold-reconciliation columns). Existing
--    orders.status CHECK constraint is intentionally untouched.
-- 2. Additive nullable line_index column on public.order_items and updated
--    public.sync_order_items() trigger function writing deterministic 0-based
--    line_index via jsonb_array_elements(...) WITH ORDINALITY.
-- 3. Four new OMS tables:
--      - public.order_payments
--      - public.payment_attempts
--      - public.refund_intents
--      - public.refund_attempts
--    (webhook_events is excluded from Stage 1 and deferred to Stage 6.)
-- 4. BEFORE UPDATE updated_at triggers, RLS enablement, admin SELECT policies,
--    and explicit least-privilege table ACLs (zero DELETE grants, including
--    service_role).
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. Additive Columns on public.orders (§2.1)
-- ---------------------------------------------------------------------------
alter table public.orders
  add column total_paise bigint generated always as (total::bigint * 100) stored,
  add column payment_state text,
  add column fulfillment_state text,
  add column inventory_state text,
  add column provider_order_state text,
  add column provider_order_error text,
  add column provider_order_attempted_at timestamptz,
  add column inventory_deducted_at timestamptz,
  add column inventory_hold_expires_at timestamptz,
  add column inventory_restored_at timestamptz,
  add column inventory_restore_reason text,
  add column idempotency_key text,
  add column hold_reconcile_locked_until timestamptz,
  add column hold_reconcile_attempts integer,
  add column hold_reconcile_last_error text;

comment on column public.orders.total_paise is 'Authoritative stored generated total in paise (total::bigint * 100); read-only parity with orders.total.';

-- ---------------------------------------------------------------------------
-- 2. public.order_items Expansion & sync_order_items() Trigger Update (§2.2)
-- ---------------------------------------------------------------------------
alter table public.order_items
  add column line_index integer;

comment on column public.order_items.line_index is 'Deterministic 0-based line position corresponding to orders.items array ordinality.';

create or replace function public.sync_order_items()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  e record;
  v_idx integer;
  v_type text;
  v_str text;
  v_num numeric;
  c_int_regex constant text := '^[+-]?[0-9]+$';
begin
  if tg_op = 'UPDATE' then
    delete from public.order_items where order_id = new.id;
  end if;

  if new.items is not null and pg_catalog.jsonb_typeof(new.items) = 'array' then
    for e in
      select elem.item, elem.ord
      from pg_catalog.jsonb_array_elements(new.items) with ordinality as elem(item, ord)
    loop
      v_idx := (e.ord - 1)::integer;

      if pg_catalog.jsonb_typeof(e.item) <> 'object' then
        raise exception 'sync_order_items: order_id=%, item_index=%, field=item, reason=expected JSON object but got %',
          new.id, v_idx, pg_catalog.jsonb_typeof(e.item)
          using errcode = 'check_violation';
      end if;

      -- Validate quantity when present and non-null (missing/null retains fallback 1)
      if (e.item ? 'quantity') and pg_catalog.jsonb_typeof(e.item -> 'quantity') <> 'null' then
        v_type := pg_catalog.jsonb_typeof(e.item -> 'quantity');
        if v_type = 'number' then
          v_num := (e.item ->> 'quantity')::numeric;
          if v_num <> pg_catalog.trunc(v_num) then
            raise exception 'sync_order_items: order_id=%, item_index=%, field=quantity, reason=fractional number % is not allowed',
              new.id, v_idx, v_num
              using errcode = 'check_violation';
          end if;
        elsif v_type = 'string' then
          v_str := e.item ->> 'quantity';
          if v_str !~ c_int_regex then
            raise exception 'sync_order_items: order_id=%, item_index=%, field=quantity, reason=malformed integer string "%"',
              new.id, v_idx, v_str
              using errcode = 'check_violation';
          end if;
          v_num := v_str::numeric;
        else
          raise exception 'sync_order_items: order_id=%, item_index=%, field=quantity, reason=expected JSON number or integer string but got %',
            new.id, v_idx, v_type
            using errcode = 'check_violation';
        end if;

        if v_num < 1 or v_num > 2147483647 then
          raise exception 'sync_order_items: order_id=%, item_index=%, field=quantity, reason=value % out of integer bounds 1..2147483647',
            new.id, v_idx, v_num
            using errcode = 'check_violation';
        end if;
      end if;

      -- Validate price when present and non-null (missing/null retains fallback 0)
      if (e.item ? 'price') and pg_catalog.jsonb_typeof(e.item -> 'price') <> 'null' then
        v_type := pg_catalog.jsonb_typeof(e.item -> 'price');
        if v_type = 'number' then
          v_num := (e.item ->> 'price')::numeric;
          if v_num <> pg_catalog.trunc(v_num) then
            raise exception 'sync_order_items: order_id=%, item_index=%, field=price, reason=fractional number % is not allowed',
              new.id, v_idx, v_num
              using errcode = 'check_violation';
          end if;
        elsif v_type = 'string' then
          v_str := e.item ->> 'price';
          if v_str !~ c_int_regex then
            raise exception 'sync_order_items: order_id=%, item_index=%, field=price, reason=malformed integer string "%"',
              new.id, v_idx, v_str
              using errcode = 'check_violation';
          end if;
          v_num := v_str::numeric;
        else
          raise exception 'sync_order_items: order_id=%, item_index=%, field=price, reason=expected JSON number or integer string but got %',
            new.id, v_idx, v_type
            using errcode = 'check_violation';
        end if;

        if v_num < 0 or v_num > 2147483647 then
          raise exception 'sync_order_items: order_id=%, item_index=%, field=price, reason=value % out of integer bounds 0..2147483647',
            new.id, v_idx, v_num
            using errcode = 'check_violation';
        end if;
      end if;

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
      ) values (
        new.id,
        v_idx,
        (e.item->>'product_id')::uuid,
        nullif(pg_catalog.btrim(e.item->>'variant_id'), '')::uuid,
        e.item->>'sku',
        coalesce(
          nullif(pg_catalog.btrim(e.item->>'name'), ''),
          nullif(pg_catalog.btrim(e.item->>'product_name'), ''),
          'Product'
        ),
        e.item->>'color',
        e.item->>'size',
        coalesce((e.item->>'quantity')::numeric::integer, 1),
        coalesce((e.item->>'price')::numeric::integer, 0),
        e.item->>'hsn',
        e.item->>'image'
      );
    end loop;
  end if;

  return new;
end;
$$;

-- Preserve existing trigger attachment AFTER INSERT OR UPDATE OF items ON public.orders
-- and keep EXECUTE restricted away from public, anon, authenticated.
revoke all on function public.sync_order_items() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Four New OMS Tables (§2.3)
-- ---------------------------------------------------------------------------

-- 3.1 public.order_payments — Provider-Verified Captured Payment Ledger
create table public.order_payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references public.orders(id) on delete restrict,
  razorpay_order_id text,
  razorpay_payment_id text not null unique,
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  status text not null check (status in ('captured', 'partially_refunded', 'refunded')),
  match_status text not null check (
    match_status in (
      'matched',
      'amount_mismatch',
      'currency_mismatch',
      'order_mismatch',
      'unmatched',
      'duplicate_capture'
    )
  ),
  is_primary boolean not null default false,
  captured_at timestamptz not null,
  verified_at timestamptz not null default pg_catalog.now(),
  evidence_source text not null check (
    evidence_source in ('razorpay_api', 'razorpay_webhook_verified', 'reconciliation_api')
  ),
  refunded_amount_paise bigint not null default 0 check (refunded_amount_paise >= 0),
  reserved_refund_amount_paise bigint not null default 0 check (reserved_refund_amount_paise >= 0),
  provider_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),

  constraint order_payments_id_order_id_key unique (id, order_id),
  constraint order_payments_id_order_id_currency_key unique (id, order_id, currency),
  constraint order_payments_refund_bounds_check check (
    refunded_amount_paise + reserved_refund_amount_paise <= amount_paise
  ),
  constraint order_payments_unmatched_order_check check (
    (match_status = 'unmatched' and order_id is null and is_primary = false)
    or (match_status <> 'unmatched' and order_id is not null)
  ),
  constraint order_payments_primary_matched_check check (
    not is_primary or match_status = 'matched'
  )
);

comment on table public.order_payments is 'Provider-verified captured payment ledger. Zero synthetic historical rows.';

create unique index order_payments_one_primary_per_order_uidx
  on public.order_payments (order_id)
  where is_primary = true;

create index order_payments_order_id_idx
  on public.order_payments (order_id);

create index order_payments_razorpay_order_id_idx
  on public.order_payments (razorpay_order_id)
  where razorpay_order_id is not null;

create trigger order_payments_updated_at
  before update on public.order_payments
  for each row execute function public.set_updated_at();

-- 3.2 public.payment_attempts — Payment Lifecycle Telemetry
create table public.payment_attempts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references public.orders(id) on delete restrict,
  razorpay_order_id text,
  razorpay_payment_id text,
  status text not null check (status in ('created', 'authorized', 'captured', 'failed')),
  amount_paise bigint check (amount_paise is null or amount_paise > 0),
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  error_code text,
  error_description text,
  source text not null check (source in ('browser_verify', 'webhook', 'reconciler')),
  provider_payload jsonb not null default '{}'::jsonb,
  observed_at timestamptz not null default pg_catalog.now(),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

comment on table public.payment_attempts is 'Payment lifecycle telemetry across browser verification, webhooks, and reconciliation.';

create unique index payment_attempts_rzp_payment_status_uidx
  on public.payment_attempts (razorpay_payment_id, status)
  where razorpay_payment_id is not null;

create index payment_attempts_order_status_idx
  on public.payment_attempts (order_id, status, observed_at desc);

create trigger payment_attempts_updated_at
  before update on public.payment_attempts
  for each row execute function public.set_updated_at();

-- 3.3 public.refund_intents — Logical Refund Obligations
create table public.refund_intents (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  order_payment_id uuid not null,
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  reason_code text not null check (
    reason_code in ('oos_full', 'duplicate_capture', 'amount_mismatch', 'admin_manual', 'cancellation')
  ),
  reason_detail text,
  status text not null default 'pending' check (
    status in ('pending', 'executing', 'succeeded', 'failed', 'unknown', 'cancelled')
  ),
  idempotency_key text not null unique,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),

  constraint refund_intents_payment_order_fk
    foreign key (order_payment_id, order_id)
    references public.order_payments (id, order_id)
    on delete restrict
    on update restrict,
  constraint refund_intents_payment_currency_fk
    foreign key (order_payment_id, order_id, currency)
    references public.order_payments (id, order_id, currency)
    on delete restrict
    on update restrict
);

comment on table public.refund_intents is 'Logical refund obligations bound relationally to order_payments ownership and currency.';

create index refund_intents_order_id_idx
  on public.refund_intents (order_id);

create index refund_intents_order_payment_id_idx
  on public.refund_intents (order_payment_id);

create index refund_intents_active_status_idx
  on public.refund_intents (status, created_at)
  where status in ('pending', 'executing', 'unknown');

create trigger refund_intents_updated_at
  before update on public.refund_intents
  for each row execute function public.set_updated_at();

-- 3.4 public.refund_attempts — Individual Razorpay Refund Execution Attempts
create table public.refund_attempts (
  id uuid primary key default gen_random_uuid(),
  refund_intent_id uuid not null references public.refund_intents(id) on delete restrict,
  attempt_number integer not null check (attempt_number >= 1),
  amount_paise bigint not null check (amount_paise > 0),
  razorpay_refund_id text unique,
  status text not null default 'initiated' check (
    status in ('initiated', 'pending', 'processed', 'failed', 'unknown')
  ),
  request_payload jsonb not null default '{}'::jsonb,
  response_payload jsonb not null default '{}'::jsonb,
  error_message text,
  initiated_by uuid references auth.users(id),
  initiated_at timestamptz not null default pg_catalog.now(),
  completed_at timestamptz,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),

  constraint refund_attempts_intent_attempt_key unique (refund_intent_id, attempt_number)
);

comment on table public.refund_attempts is 'Individual Razorpay refund execution attempts linked to a refund_intent.';

create unique index refund_attempts_one_active_per_intent_uidx
  on public.refund_attempts (refund_intent_id)
  where status in ('initiated', 'pending', 'unknown');

create index refund_attempts_refund_intent_id_idx
  on public.refund_attempts (refund_intent_id);

create trigger refund_attempts_updated_at
  before update on public.refund_attempts
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 4. RLS & Explicit Least-Privilege Table ACLs (§2.4)
-- ---------------------------------------------------------------------------
alter table public.order_payments enable row level security;
alter table public.payment_attempts enable row level security;
alter table public.refund_intents enable row level security;
alter table public.refund_attempts enable row level security;

revoke all on table
  public.order_payments,
  public.payment_attempts,
  public.refund_intents,
  public.refund_attempts
from public, anon, authenticated, service_role;

grant select on table
  public.order_payments,
  public.payment_attempts,
  public.refund_intents,
  public.refund_attempts
to authenticated;

grant select, insert, update on table
  public.order_payments,
  public.payment_attempts,
  public.refund_intents,
  public.refund_attempts
to service_role;

create policy "Admins can view order payments"
  on public.order_payments
  for select
  to authenticated
  using (public.is_admin());

create policy "Admins can view payment attempts"
  on public.payment_attempts
  for select
  to authenticated
  using (public.is_admin());

create policy "Admins can view refund intents"
  on public.refund_intents
  for select
  to authenticated
  using (public.is_admin());

create policy "Admins can view refund attempts"
  on public.refund_attempts
  for select
  to authenticated
  using (public.is_admin());
