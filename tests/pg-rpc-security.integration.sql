-- ===========================================================================
-- Real PostgreSQL Integration Security Test Suite for Privileged RPCs
-- ===========================================================================
-- Run against a PostgreSQL 16 instance after applying all migrations in
-- supabase/migrations/ in chronological order (with Supabase role & auth stubs).
-- Every assertion raises an exception on failure so psql exits non-zero.
-- ===========================================================================

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- 1. Verify pg_proc metadata: ALL SECURITY DEFINER functions in public schema,
--    safe search_path, explicit ACLs, pure trigger INVOKER conversion, and
--    absence of orphaned/unapproved SECURITY DEFINER functions.
-- ---------------------------------------------------------------------------
do $$
declare
  v_backend_only text[] := array[
    'create_product_variant',
    'set_variant_inventory',
    'deduct_variant_inventory',
    'restore_variant_inventory',
    'deduct_variants_inventory',
    'restore_variants_inventory',
    'mark_order_paid',
    'set_refund_status',
    'current_customer_email'
  ];
  v_pure_invoker_triggers text[] := array[
    'check_product_code_immutable',
    'check_variant_identity_immutable',
    'set_product_code'
  ];
  v_secdef_triggers text[] := array[
    'check_color_code_immutable',
    'check_color_deletion',
    'check_size_code_immutable',
    'check_size_deletion',
    'check_variant_master_data_on_insert',
    'check_variant_deletion',
    'init_variant_inventory',
    'sync_order_items'
  ];
  v_fn text;
  v_proc record;
  v_count integer;
begin
  -- A. Every backend-only privileged RPC must be SECURITY DEFINER, search_path='', service_role-only
  foreach v_fn in array v_backend_only loop
    v_count := 0;
    for v_proc in
      select
        p.oid,
        p.oid::regprocedure as sig,
        p.prosecdef,
        p.proconfig,
        pg_catalog.pg_get_userbyid(p.proowner) as owner_name
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = v_fn
    loop
      v_count := v_count + 1;

      if not v_proc.prosecdef then
        raise exception 'FAIL: % is not SECURITY DEFINER', v_proc.sig;
      end if;

      if v_proc.proconfig is null or not ('search_path=""' = any(v_proc.proconfig) or 'search_path=' = any(v_proc.proconfig)) then
        raise exception 'FAIL: % does not have safe search_path="" (got %)', v_proc.sig, v_proc.proconfig;
      end if;

      if pg_catalog.has_function_privilege('public', v_proc.oid, 'EXECUTE') then
        raise exception 'FAIL: PUBLIC still has EXECUTE on %', v_proc.sig;
      end if;

      if pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE') then
        raise exception 'FAIL: anon still has EXECUTE on %', v_proc.sig;
      end if;

      if pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE') then
        raise exception 'FAIL: authenticated still has EXECUTE on %', v_proc.sig;
      end if;

      if not pg_catalog.has_function_privilege('service_role', v_proc.oid, 'EXECUTE') then
        raise exception 'FAIL: service_role lacks EXECUTE on %', v_proc.sig;
      end if;
    end loop;

    if v_count = 0 then
      raise exception 'FAIL: Expected function public.% not found in pg_proc', v_fn;
    end if;
  end loop;

  -- B. Check cancel_order metadata & grants (authenticated + service_role; no PUBLIC/anon)
  select p.oid, p.prosecdef, p.proconfig
    into v_proc
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'cancel_order';

  if not found then
    raise exception 'FAIL: public.cancel_order not found';
  end if;
  if not v_proc.prosecdef or not ('search_path=""' = any(v_proc.proconfig) or 'search_path=' = any(v_proc.proconfig)) then
    raise exception 'FAIL: public.cancel_order must be SECURITY DEFINER with search_path=""';
  end if;
  if pg_catalog.has_function_privilege('public', v_proc.oid, 'EXECUTE') then
    raise exception 'FAIL: PUBLIC has EXECUTE on cancel_order';
  end if;
  if pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE') then
    raise exception 'FAIL: anon has EXECUTE on cancel_order';
  end if;
  if not pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE') then
    raise exception 'FAIL: authenticated lacks EXECUTE on cancel_order';
  end if;
  if not pg_catalog.has_function_privilege('service_role', v_proc.oid, 'EXECUTE') then
    raise exception 'FAIL: service_role lacks EXECUTE on cancel_order';
  end if;

  -- C. Check customer_orders metadata & grants (authenticated + service_role; no PUBLIC/anon)
  select p.oid, p.prosecdef, p.proconfig
    into v_proc
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'customer_orders';

  if not found then
    raise exception 'FAIL: public.customer_orders not found';
  end if;
  if not v_proc.prosecdef or not ('search_path=""' = any(v_proc.proconfig) or 'search_path=' = any(v_proc.proconfig)) then
    raise exception 'FAIL: public.customer_orders must be SECURITY DEFINER with search_path=""';
  end if;
  if pg_catalog.has_function_privilege('public', v_proc.oid, 'EXECUTE') then
    raise exception 'FAIL: PUBLIC has EXECUTE on customer_orders';
  end if;
  if pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE') then
    raise exception 'FAIL: anon has EXECUTE on customer_orders';
  end if;
  if not pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE') then
    raise exception 'FAIL: authenticated lacks EXECUTE on customer_orders';
  end if;
  if not pg_catalog.has_function_privilege('service_role', v_proc.oid, 'EXECUTE') then
    raise exception 'FAIL: service_role lacks EXECUTE on customer_orders';
  end if;

  -- D. Check is_admin metadata & explicit ACL (no PUBLIC; explicit anon, authenticated, service_role)
  select p.oid, p.prosecdef, p.proconfig
    into v_proc
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'is_admin';

  if not found or not v_proc.prosecdef or not ('search_path=""' = any(v_proc.proconfig) or 'search_path=' = any(v_proc.proconfig)) then
    raise exception 'FAIL: public.is_admin must be SECURITY DEFINER with search_path=""';
  end if;
  if pg_catalog.has_function_privilege('public', v_proc.oid, 'EXECUTE') then
    raise exception 'FAIL: PUBLIC still has EXECUTE on is_admin';
  end if;
  if not pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE') then
    raise exception 'FAIL: anon lacks EXECUTE on is_admin (required for public catalog RLS)';
  end if;
  if not pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE') then
    raise exception 'FAIL: authenticated lacks EXECUTE on is_admin';
  end if;
  if not pg_catalog.has_function_privilege('service_role', v_proc.oid, 'EXECUTE') then
    raise exception 'FAIL: service_role lacks EXECUTE on is_admin';
  end if;

  -- E. Orphaned check_variant_sku_immutable must be dropped
  if exists (
    select 1 from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'check_variant_sku_immutable'
  ) then
    raise exception 'FAIL: Orphaned public.check_variant_sku_immutable() still exists';
  end if;

  -- F. Pure triggers must be SECURITY INVOKER with search_path='' and no PUBLIC/anon/authenticated EXECUTE
  foreach v_fn in array v_pure_invoker_triggers loop
    select p.oid, p.prosecdef, p.proconfig
      into v_proc
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = v_fn;

    if not found then
      raise exception 'FAIL: Pure trigger function public.% not found', v_fn;
    end if;
    if v_proc.prosecdef then
      raise exception 'FAIL: Pure trigger function public.% should be SECURITY INVOKER', v_fn;
    end if;
    if v_proc.proconfig is null or not ('search_path=""' = any(v_proc.proconfig) or 'search_path=' = any(v_proc.proconfig)) then
      raise exception 'FAIL: Pure trigger function public.% must have search_path=""', v_fn;
    end if;
    if pg_catalog.has_function_privilege('public', v_proc.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
    then
      raise exception 'FAIL: Pure trigger function public.% still grants EXECUTE to PUBLIC/anon/authenticated', v_fn;
    end if;
  end loop;

  -- G. Remaining SECURITY DEFINER triggers must have search_path='' and no PUBLIC/anon/authenticated EXECUTE
  foreach v_fn in array v_secdef_triggers loop
    select p.oid, p.prosecdef, p.proconfig
      into v_proc
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = v_fn;

    if not found then
      raise exception 'FAIL: Trigger function public.% not found', v_fn;
    end if;
    if not v_proc.prosecdef then
      raise exception 'FAIL: Trigger function public.% must be SECURITY DEFINER', v_fn;
    end if;
    if v_proc.proconfig is null or not ('search_path=""' = any(v_proc.proconfig) or 'search_path=' = any(v_proc.proconfig)) then
      raise exception 'FAIL: Trigger function public.% must have search_path=""', v_fn;
    end if;
    if pg_catalog.has_function_privilege('public', v_proc.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
    then
      raise exception 'FAIL: Trigger function public.% still grants EXECUTE to PUBLIC/anon/authenticated', v_fn;
    end if;
  end loop;

  -- H. Exhaustive sweep of EVERY SECURITY DEFINER function in public schema
  --    (catches any unapproved function or pg_default_acl regression)
  for v_proc in
    select
      p.oid,
      p.proname,
      p.oid::regprocedure as sig,
      p.proconfig
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef = true
  loop
    if v_proc.proname = 'rls_auto_enable' then
      -- Supabase-managed event trigger uses search_path=pg_catalog
      if v_proc.proconfig is null or not ('search_path=pg_catalog' = any(v_proc.proconfig)) then
        raise exception 'FAIL: Supabase-managed % has unexpected search_path: %', v_proc.sig, v_proc.proconfig;
      end if;
      continue;
    end if;

    if v_proc.proconfig is null or not ('search_path=""' = any(v_proc.proconfig) or 'search_path=' = any(v_proc.proconfig)) then
      raise exception 'FAIL: Unhardened SECURITY DEFINER function % (proconfig=%)', v_proc.sig, v_proc.proconfig;
    end if;

    if pg_catalog.has_function_privilege('public', v_proc.oid, 'EXECUTE') then
      raise exception 'FAIL: SECURITY DEFINER function % is executable by PUBLIC (possible pg_default_acl regression)', v_proc.sig;
    end if;

    if not (
      v_proc.proname = any(v_backend_only)
      or v_proc.proname = any(v_secdef_triggers)
      or v_proc.proname in ('cancel_order', 'customer_orders', 'is_admin')
    ) then
      raise exception 'FAIL: Unexpected SECURITY DEFINER function in public schema: %', v_proc.sig;
    end if;
  end loop;

  raise notice 'PASS: Exhaustive pg_proc metadata and privilege checks passed for all public SECURITY DEFINER functions';
end $$;

-- ---------------------------------------------------------------------------
-- 2. Seed test fixtures (users, admin, product, color, size)
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, email_confirmed_at) values
  ('11111111-1111-1111-1111-111111111111', 'admin@shreem.test', now()),
  ('22222222-2222-2222-2222-222222222222', 'customer@shreem.test', now())
on conflict (id) do nothing;

insert into public.admins (user_id) values
  ('11111111-1111-1111-1111-111111111111')
on conflict (user_id) do nothing;

insert into public.colors (id, name, code, hex_code, is_active) values
  ('33333333-3333-3333-3333-333333333333', 'Test Security Blue', 'TSEC', '#002366', true)
on conflict (id) do nothing;

insert into public.sizes (id, name, code, is_active) values
  ('44444444-4444-4444-4444-444444444444', 'Test Small', 'TSM', true),
  ('44444444-4444-4444-4444-444444444445', 'Test Large', 'TSL', true)
on conflict (id) do nothing;

insert into public.products (id, slug, name, description, price, category, is_active) values
  ('55555555-5555-5555-5555-555555555555', 'test-kurta-sec', 'Test Kurta', 'Security test product', 2500, 'men', true)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 3. Service-role operations: create variant, set/deduct/restore, batch,
--    mark_order_paid (idempotent), cancel_order (idempotent)
-- ---------------------------------------------------------------------------
do $$
declare
  v_var1 public.product_variants;
  v_var2 public.product_variants;
  v_inv public.variant_inventory;
  v_order_id uuid;
  v_res1 jsonb;
  v_res2 jsonb;
  v_qty integer;
  v_err_state text;
begin
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);

  -- Create two variants as service_role
  v_var1 := public.create_product_variant(
    '55555555-5555-5555-5555-555555555555',
    '33333333-3333-3333-3333-333333333333',
    '44444444-4444-4444-4444-444444444444',
    true,
    0
  );
  v_var2 := public.create_product_variant(
    '55555555-5555-5555-5555-555555555555',
    '33333333-3333-3333-3333-333333333333',
    '44444444-4444-4444-4444-444444444445',
    true,
    1
  );

  -- Verify initial inventory = 0
  select quantity into v_qty from public.variant_inventory where variant_id = v_var1.id;
  if v_qty <> 0 then
    raise exception 'FAIL: Expected initial stock 0, got %', v_qty;
  end if;

  -- set_variant_inventory
  v_inv := public.set_variant_inventory(v_var1.id, 10);
  if v_inv.quantity <> 10 then
    raise exception 'FAIL: Expected stock 10, got %', v_inv.quantity;
  end if;
  perform public.set_variant_inventory(v_var2.id, 5);

  -- deduct_variant_inventory & oversell guard
  v_inv := public.deduct_variant_inventory(v_var1.id, 2);
  if v_inv.quantity <> 8 then
    raise exception 'FAIL: Expected stock 8 after deduct 2, got %', v_inv.quantity;
  end if;

  begin
    perform public.deduct_variant_inventory(v_var1.id, 99);
    raise exception 'FAIL: Oversell should have been rejected';
  exception when check_violation then
    -- Expected
  end;

  -- restore_variant_inventory
  v_inv := public.restore_variant_inventory(v_var1.id, 2);
  if v_inv.quantity <> 10 then
    raise exception 'FAIL: Expected stock 10 after restore 2, got %', v_inv.quantity;
  end if;

  -- batch deduct + atomic rollback on insufficient stock
  begin
    perform * from public.deduct_variants_inventory(jsonb_build_array(
      jsonb_build_object('variant_id', v_var1.id, 'quantity', 3),
      jsonb_build_object('variant_id', v_var2.id, 'quantity', 99)
    ));
    raise exception 'FAIL: Batch oversell should have failed';
  exception when check_violation then
    -- Expected: v_var1 stock must remain 10 (rolled back)
  end;

  select quantity into v_qty from public.variant_inventory where variant_id = v_var1.id;
  if v_qty <> 10 then
    raise exception 'FAIL: Batch deduct rollback failed; expected 10, got %', v_qty;
  end if;

  -- batch deduct success & batch restore
  perform * from public.deduct_variants_inventory(jsonb_build_array(
    jsonb_build_object('variant_id', v_var1.id, 'quantity', 2),
    jsonb_build_object('variant_id', v_var2.id, 'quantity', 1)
  ));
  perform * from public.restore_variants_inventory(jsonb_build_array(
    jsonb_build_object('variant_id', v_var1.id, 'quantity', 2),
    jsonb_build_object('variant_id', v_var2.id, 'quantity', 1)
  ));

  select quantity into v_qty from public.variant_inventory where variant_id = v_var1.id;
  if v_qty <> 10 then
    raise exception 'FAIL: Expected stock 10 after batch deduct+restore, got %', v_qty;
  end if;

  -- Create a pending_payment order and verify mark_order_paid idempotency
  insert into public.orders (
    user_id, customer_name, customer_email, customer_phone,
    address, items, subtotal, shipping, total, razorpay_order_id
  ) values (
    '22222222-2222-2222-2222-222222222222',
    'Test Customer', 'customer@shreem.test', '9999999999',
    '{"line1":"123 Test St","city":"Mumbai","state":"MH","pincode":"400001"}'::jsonb,
    jsonb_build_array(jsonb_build_object(
      'product_id', '55555555-5555-5555-5555-555555555555',
      'variant_id', v_var1.id,
      'sku', v_var1.sku,
      'name', 'Test Kurta',
      'price', 2500,
      'quantity', 3
    )),
    7500, 0, 7500, 'order_rzp_sec_001'
  ) returning id into v_order_id;

  v_res1 := public.mark_order_paid('order_rzp_sec_001', 'pay_rzp_sec_001');
  if (v_res1 ->> 'newly_paid')::boolean is not true then
    raise exception 'FAIL: First mark_order_paid should return newly_paid=true';
  end if;

  select quantity into v_qty from public.variant_inventory where variant_id = v_var1.id;
  if v_qty <> 7 then
    raise exception 'FAIL: Expected stock 7 after order paid (qty 3), got %', v_qty;
  end if;

  -- Duplicate mark_order_paid call must be idempotent (no double deduction)
  v_res2 := public.mark_order_paid('order_rzp_sec_001', 'pay_rzp_sec_001');
  if (v_res2 ->> 'newly_paid')::boolean is not false then
    raise exception 'FAIL: Second mark_order_paid should return newly_paid=false';
  end if;

  select quantity into v_qty from public.variant_inventory where variant_id = v_var1.id;
  if v_qty <> 7 then
    raise exception 'FAIL: Stock was double-deducted on duplicate mark_order_paid; got %', v_qty;
  end if;

  -- Cancel order via service_role: restores stock once, rejects repeat cancellation
  perform public.cancel_order(v_order_id);
  select quantity into v_qty from public.variant_inventory where variant_id = v_var1.id;
  if v_qty <> 10 then
    raise exception 'FAIL: Expected stock 10 after cancel_order, got %', v_qty;
  end if;

  begin
    perform public.cancel_order(v_order_id);
    raise exception 'FAIL: Repeated cancel_order must fail';
  exception when others then
    -- Expected
  end;

  select quantity into v_qty from public.variant_inventory where variant_id = v_var1.id;
  if v_qty <> 10 then
    raise exception 'FAIL: Stock was inflated by repeated cancel_order; got %', v_qty;
  end if;

  reset role;
  raise notice 'PASS: service_role operations and payment/cancellation idempotency verified';
end $$;

-- ---------------------------------------------------------------------------
-- 4. Runtime role enforcement: anon and authenticated MUST be denied on all 7
--    backend-only RPCs (even when authenticated user is an admin!)
-- ---------------------------------------------------------------------------
do $$
declare
  v_variant_id uuid;
  v_order_id uuid;
  v_role text;
  v_uid text;
  v_denied boolean;
begin
  select id into v_variant_id from public.product_variants limit 1;
  select id into v_order_id from public.orders limit 1;

  for v_role, v_uid in
    values
      ('anon', ''),
      ('authenticated', '22222222-2222-2222-2222-222222222222'),
      ('authenticated', '11111111-1111-1111-1111-111111111111')
  loop
    execute format('set local role %I', v_role);
    perform set_config('request.jwt.claim.sub', v_uid, true);
    perform set_config('request.jwt.claim.role', v_role, true);

    -- 1. create_product_variant
    v_denied := false;
    begin
      perform public.create_product_variant(
        '55555555-5555-5555-5555-555555555555',
        '33333333-3333-3333-3333-333333333333',
        '44444444-4444-4444-4444-444444444444'
      );
    exception when insufficient_privilege then
      v_denied := true;
    end;
    if not v_denied then
      raise exception 'FAIL: role % (uid %) executed create_product_variant', v_role, v_uid;
    end if;

    -- 2. set_variant_inventory
    v_denied := false;
    begin
      perform public.set_variant_inventory(v_variant_id, 999);
    exception when insufficient_privilege then
      v_denied := true;
    end;
    if not v_denied then
      raise exception 'FAIL: role % (uid %) executed set_variant_inventory', v_role, v_uid;
    end if;

    -- 3. deduct_variant_inventory
    v_denied := false;
    begin
      perform public.deduct_variant_inventory(v_variant_id, 1);
    exception when insufficient_privilege then
      v_denied := true;
    end;
    if not v_denied then
      raise exception 'FAIL: role % (uid %) executed deduct_variant_inventory', v_role, v_uid;
    end if;

    -- 4. restore_variant_inventory
    v_denied := false;
    begin
      perform public.restore_variant_inventory(v_variant_id, 100);
    exception when insufficient_privilege then
      v_denied := true;
    end;
    if not v_denied then
      raise exception 'FAIL: role % (uid %) executed restore_variant_inventory', v_role, v_uid;
    end if;

    -- 5. deduct_variants_inventory
    v_denied := false;
    begin
      perform * from public.deduct_variants_inventory(
        jsonb_build_array(jsonb_build_object('variant_id', v_variant_id, 'quantity', 1))
      );
    exception when insufficient_privilege then
      v_denied := true;
    end;
    if not v_denied then
      raise exception 'FAIL: role % (uid %) executed deduct_variants_inventory', v_role, v_uid;
    end if;

    -- 6. restore_variants_inventory
    v_denied := false;
    begin
      perform * from public.restore_variants_inventory(
        jsonb_build_array(jsonb_build_object('variant_id', v_variant_id, 'quantity', 100))
      );
    exception when insufficient_privilege then
      v_denied := true;
    end;
    if not v_denied then
      raise exception 'FAIL: role % (uid %) executed restore_variants_inventory', v_role, v_uid;
    end if;

    -- 7. mark_order_paid
    v_denied := false;
    begin
      perform public.mark_order_paid('order_rzp_sec_001', 'forged_pay_id');
    exception when insufficient_privilege then
      v_denied := true;
    end;
    if not v_denied then
      raise exception 'FAIL: role % (uid %) executed mark_order_paid', v_role, v_uid;
    end if;

    -- 8. set_refund_status
    v_denied := false;
    begin
      perform public.set_refund_status('rfnd_forged_001', 'processed');
    exception when insufficient_privilege then
      v_denied := true;
    end;
    if not v_denied then
      raise exception 'FAIL: role % (uid %) executed set_refund_status', v_role, v_uid;
    end if;

    -- 9. current_customer_email
    v_denied := false;
    begin
      perform public.current_customer_email();
    exception when insufficient_privilege then
      v_denied := true;
    end;
    if not v_denied then
      raise exception 'FAIL: role % (uid %) executed current_customer_email', v_role, v_uid;
    end if;

    -- 10. customer_orders: denied for anon, allowed for authenticated
    if v_role = 'anon' then
      v_denied := false;
      begin
        perform public.customer_orders();
      exception when insufficient_privilege then
        v_denied := true;
      end;
      if not v_denied then
        raise exception 'FAIL: anon was allowed to execute customer_orders';
      end if;
    end if;

    -- Check is_admin() still works properly for each role
    if v_role = 'anon' and public.is_admin() then
      raise exception 'FAIL: is_admin() returned true for anon';
    end if;
    if v_uid = '22222222-2222-2222-2222-222222222222' and public.is_admin() then
      raise exception 'FAIL: is_admin() returned true for ordinary customer';
    end if;
    if v_uid = '11111111-1111-1111-1111-111111111111' and not public.is_admin() then
      raise exception 'FAIL: is_admin() returned false for admin user';
    end if;

    -- Check cancel_order: denied for anon (42501 privilege), denied for ordinary customer (42501 Only admins)
    if v_role = 'anon' or v_uid = '22222222-2222-2222-2222-222222222222' then
      v_denied := false;
      begin
        perform public.cancel_order(v_order_id);
      exception when insufficient_privilege then
        v_denied := true;
      end;
      if not v_denied then
        raise exception 'FAIL: role % (uid %) was allowed to execute cancel_order', v_role, v_uid;
      end if;
    end if;

    reset role;
  end loop;

  raise notice 'PASS: Runtime role enforcement verified for anon, ordinary authenticated, and admin authenticated';
end $$;

-- ---------------------------------------------------------------------------
-- 5. Verify P1 RPC behavior: set_refund_status (service_role), customer_orders
--    (authenticated), and authenticated admin cancel_order() workflow
-- ---------------------------------------------------------------------------
do $$
declare
  v_order_id uuid;
  v_refunded integer;
  v_orders jsonb;
  v_var1_id uuid;
  v_qty integer;
  v_paid_order_id uuid;
begin
  -- Test set_refund_status as service_role (failed refund releases refunded_amount)
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);

  select id into v_order_id from public.orders where razorpay_order_id = 'order_rzp_sec_001';
  update public.orders set refunded_amount = 1000 where id = v_order_id;
  insert into public.refunds (order_id, razorpay_refund_id, amount, status)
  values (v_order_id, 'rfnd_sec_test_001', 1000, 'pending');

  perform public.set_refund_status('rfnd_sec_test_001', 'failed');

  select refunded_amount into v_refunded from public.orders where id = v_order_id;
  if v_refunded <> 0 then
    raise exception 'FAIL: set_refund_status(failed) did not release refunded_amount (got %)', v_refunded;
  end if;

  -- Create a second paid order for authenticated admin cancel_order() test
  select id into v_var1_id from public.product_variants order by sort_order asc limit 1;
  insert into public.orders (
    user_id, customer_name, customer_email, customer_phone,
    address, items, subtotal, shipping, total, razorpay_order_id
  ) values (
    '22222222-2222-2222-2222-222222222222',
    'Test Customer', 'customer@shreem.test', '9999999999',
    '{"line1":"123 Test St","city":"Mumbai","state":"MH","pincode":"400001"}'::jsonb,
    jsonb_build_array(jsonb_build_object(
      'product_id', '55555555-5555-5555-5555-555555555555',
      'variant_id', v_var1_id,
      'sku', 'PRD00001-TSEC-TSM',
      'name', 'Test Kurta',
      'price', 2500,
      'quantity', 2
    )),
    5000, 0, 5000, 'order_rzp_sec_002'
  ) returning id into v_paid_order_id;

  perform public.mark_order_paid('order_rzp_sec_002', 'pay_rzp_sec_002');
  reset role;

  -- Verify customer_orders() works for authenticated customer even though
  -- current_customer_email() is revoked from authenticated
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  v_orders := public.customer_orders();
  if jsonb_array_length(v_orders) < 2 then
    raise exception 'FAIL: customer_orders() returned fewer orders than expected: %', v_orders;
  end if;
  reset role;

  -- Verify authenticated admin can cancel_order() and stock is restored
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  perform public.cancel_order(v_paid_order_id);
  reset role;

  select quantity into v_qty from public.variant_inventory where variant_id = v_var1_id;
  if v_qty <> 10 then
    raise exception 'FAIL: Expected stock 10 after authenticated admin cancel_order, got %', v_qty;
  end if;

  raise notice 'PASS: P1 RPCs (set_refund_status, customer_orders) and authenticated admin cancel_order verified';
end $$;

-- ---------------------------------------------------------------------------
-- 6. Verify P2 Trigger functionality under authenticated admin role after
--    SECURITY INVOKER conversion and search_path='' hardening
-- ---------------------------------------------------------------------------
do $$
declare
  v_prod_id uuid;
  v_prod_code text;
  v_var_id uuid;
  v_order_items_count integer;
  v_blocked boolean;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  -- 1. Pure SECURITY INVOKER trigger set_product_code() auto-generates product_code
  insert into public.products (slug, name, description, price, category, is_active)
  values ('trigger-test-kurta', 'Trigger Test Kurta', 'Test', 1999, 'women', true)
  returning id, product_code into v_prod_id, v_prod_code;

  if v_prod_code is null or v_prod_code !~ '^PRD[0-9]{5,}$' then
    raise exception 'FAIL: set_product_code() failed to generate valid product_code (got %)', v_prod_code;
  end if;

  -- 2. Pure SECURITY INVOKER trigger check_product_code_immutable() blocks mutation
  v_blocked := false;
  begin
    update public.products set product_code = 'PRD99999' where id = v_prod_id;
  exception when check_violation then
    v_blocked := true;
  end;
  if not v_blocked then
    raise exception 'FAIL: check_product_code_immutable() did not block product_code mutation';
  end if;

  -- 3. SECURITY DEFINER triggers check_variant_master_data_on_insert() & init_variant_inventory()
  insert into public.product_variants (product_id, color_id, size_id, is_active, sort_order)
  values (
    v_prod_id,
    '33333333-3333-3333-3333-333333333333',
    '44444444-4444-4444-4444-444444444444',
    true,
    0
  )
  returning id into v_var_id;

  if not exists (select 1 from public.variant_inventory where variant_id = v_var_id and quantity = 0) then
    raise exception 'FAIL: init_variant_inventory() did not initialize zero stock row';
  end if;

  -- 4. Pure SECURITY INVOKER trigger check_variant_identity_immutable() blocks SKU change
  v_blocked := false;
  begin
    update public.product_variants set sku = 'PRD99999-TSEC-TSM' where id = v_var_id;
  exception when check_violation then
    v_blocked := true;
  end;
  if not v_blocked then
    raise exception 'FAIL: check_variant_identity_immutable() did not block SKU mutation';
  end if;

  -- 5. SECURITY DEFINER triggers check_color_code_immutable() & check_color_deletion()
  v_blocked := false;
  begin
    update public.colors set code = 'XNEW' where id = '33333333-3333-3333-3333-333333333333';
  exception when check_violation then
    v_blocked := true;
  end;
  if not v_blocked then
    raise exception 'FAIL: check_color_code_immutable() did not block referenced color code mutation';
  end if;

  v_blocked := false;
  begin
    delete from public.colors where id = '33333333-3333-3333-3333-333333333333';
  exception when foreign_key_violation then
    v_blocked := true;
  end;
  if not v_blocked then
    raise exception 'FAIL: check_color_deletion() did not block deletion of referenced color';
  end if;

  -- 6. SECURITY DEFINER triggers check_size_code_immutable() & check_size_deletion()
  v_blocked := false;
  begin
    update public.sizes set code = 'XSZ' where id = '44444444-4444-4444-4444-444444444444';
  exception when check_violation then
    v_blocked := true;
  end;
  if not v_blocked then
    raise exception 'FAIL: check_size_code_immutable() did not block referenced size code mutation';
  end if;

  v_blocked := false;
  begin
    delete from public.sizes where id = '44444444-4444-4444-4444-444444444444';
  exception when foreign_key_violation then
    v_blocked := true;
  end;
  if not v_blocked then
    raise exception 'FAIL: check_size_deletion() did not block deletion of referenced size';
  end if;

  -- 7. SECURITY DEFINER trigger check_variant_deletion() blocks deleting variant with historical order_items
  v_blocked := false;
  begin
    delete from public.product_variants where id = (select id from public.product_variants order by sort_order asc limit 1);
  exception when check_violation then
    v_blocked := true;
  end;
  if not v_blocked then
    raise exception 'FAIL: check_variant_deletion() did not block deletion of variant with order_items/stock';
  end if;

  reset role;

  -- 8. Verify sync_order_items() populated public.order_items from orders.items
  select count(*) into v_order_items_count from public.order_items;
  if v_order_items_count < 2 then
    raise exception 'FAIL: sync_order_items() did not sync order_items (count=%)', v_order_items_count;
  end if;

  raise notice 'PASS: All P2 trigger functions verified under authenticated admin and service_role';
end $$;

-- ---------------------------------------------------------------------------
-- 7. Verify cross-customer, unconfirmed-email isolation & confirmed
--    guest-order email matching on customer_orders()
-- ---------------------------------------------------------------------------
do $$
declare
  v_orders jsonb;
  v_confirmed_guest_order_id uuid;
begin
  -- Seed a second confirmed customer (no orders), an unconfirmed user,
  -- and a confirmed user matching a guest order by email
  insert into auth.users (id, email, email_confirmed_at) values
    ('66666666-6666-6666-6666-666666666666', 'other-customer@shreem.test', now()),
    ('77777777-7777-7777-7777-777777777777', 'unconfirmed-guest@shreem.test', null),
    ('88888888-8888-8888-8888-888888888888', 'confirmed-guest@shreem.test', now())
  on conflict (id) do nothing;

  -- Seed a paid guest order (user_id IS NULL) matching the unconfirmed user's email
  insert into public.orders (
    user_id, status, customer_name, customer_email, customer_phone,
    address, items, subtotal, shipping, total, razorpay_order_id
  ) values (
    null,
    'paid',
    'Guest Buyer',
    'unconfirmed-guest@shreem.test',
    '9999999998',
    '{"line1":"456 Guest Ln","city":"Delhi","state":"DL","pincode":"110001"}'::jsonb,
    '[]'::jsonb,
    1500, 0, 1500, 'order_rzp_sec_guest_001'
  ) on conflict (razorpay_order_id) do nothing;

  -- Seed a paid guest order (user_id IS NULL) matching the confirmed user's email (mixed case)
  insert into public.orders (
    user_id, status, customer_name, customer_email, customer_phone,
    address, items, subtotal, shipping, total, razorpay_order_id
  ) values (
    null,
    'paid',
    'Confirmed Guest Buyer',
    'Confirmed-Guest@shreem.test',
    '9999999997',
    '{"line1":"789 Guest Ave","city":"Pune","state":"MH","pincode":"411001"}'::jsonb,
    '[]'::jsonb,
    2200, 0, 2200, 'order_rzp_sec_guest_002'
  ) on conflict (razorpay_order_id) do nothing;

  select id into v_confirmed_guest_order_id
  from public.orders
  where razorpay_order_id = 'order_rzp_sec_guest_002';

  -- 1. Second confirmed customer must NOT see first customer's or guest orders and must get []
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '66666666-6666-6666-6666-666666666666', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  v_orders := public.customer_orders();
  if v_orders is distinct from '[]'::jsonb or jsonb_array_length(v_orders) <> 0 then
    raise exception 'FAIL: Cross-customer isolation broken; second customer saw orders: %', v_orders;
  end if;
  reset role;

  -- 2. Unconfirmed authenticated user must NOT claim guest order via email matching
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777777', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  v_orders := public.customer_orders();
  if v_orders is distinct from '[]'::jsonb or jsonb_array_length(v_orders) <> 0 then
    raise exception 'FAIL: Unconfirmed user claimed guest order via email matching: %', v_orders;
  end if;
  reset role;

  -- 3. Confirmed authenticated user MUST see matching guest order (user_id IS NULL)
  --    and MUST NOT see any unrelated customers' orders
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '88888888-8888-8888-8888-888888888888', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  v_orders := public.customer_orders();
  if jsonb_array_length(v_orders) <> 1
     or (v_orders -> 0 ->> 'id')::uuid is distinct from v_confirmed_guest_order_id
  then
    raise exception 'FAIL: Confirmed guest-order email match failed (expected only %, got %)',
      v_confirmed_guest_order_id, v_orders;
  end if;
  reset role;

  raise notice 'PASS: Cross-customer isolation, unconfirmed-email isolation, and confirmed guest-order email matching verified for customer_orders()';
end $$;

-- ---------------------------------------------------------------------------
-- 8. Verify anonymous (anon) RLS SELECT evaluation across all 7 RLS-protected
--    public catalog/review/price tables using public.is_admin()
-- ---------------------------------------------------------------------------
do $$
declare
  v_inactive_prod_var_id uuid;
  v_inactive_var_id uuid;
  v_visible_count integer;
  v_leaked_count integer;
begin
  -- Seed restricted (inactive/pending) and permitted (active/approved) fixtures
  insert into public.products (id, slug, name, description, price, category, is_active) values
    ('55555555-5555-5555-5555-555555555556', 'inactive-sec-kurta', 'Inactive Kurta', 'Hidden from anon', 2500, 'men', false)
  on conflict (id) do nothing;

  insert into public.colors (id, name, code, hex_code, is_active) values
    ('33333333-3333-3333-3333-333333333334', 'Inactive Security Gray', 'TINACT', '#808080', false)
  on conflict (id) do nothing;

  insert into public.sizes (id, name, code, is_active) values
    ('44444444-4444-4444-4444-444444444446', 'Inactive Size', 'TINACT', false),
    ('44444444-4444-4444-4444-444444444447', 'Test Extra Large', 'TXL', true)
  on conflict (id) do nothing;

  -- Active variant belonging to an inactive product (must be hidden from anon)
  insert into public.product_variants (product_id, color_id, size_id, is_active, sort_order)
  values (
    '55555555-5555-5555-5555-555555555556',
    '33333333-3333-3333-3333-333333333333',
    '44444444-4444-4444-4444-444444444444',
    true,
    0
  )
  returning id into v_inactive_prod_var_id;

  -- Inactive variant belonging to an active product (must be hidden from anon)
  insert into public.product_variants (product_id, color_id, size_id, is_active, sort_order)
  values (
    '55555555-5555-5555-5555-555555555555',
    '33333333-3333-3333-3333-333333333333',
    '44444444-4444-4444-4444-444444444447',
    false,
    99
  )
  returning id into v_inactive_var_id;

  -- Approved vs pending reviews on active product
  insert into public.reviews (id, product_id, name, rating, title, body, status) values
    ('88888888-8888-8888-8888-888888888881', '55555555-5555-5555-5555-555555555555', 'Verified Buyer', 5, 'Great', 'Excellent fabric and comfortable fit.', 'approved'),
    ('88888888-8888-8888-8888-888888888882', '55555555-5555-5555-5555-555555555555', 'Pending Buyer', 4, 'Pending', 'Waiting for moderation approval here.', 'pending')
  on conflict (id) do nothing;

  -- Localized prices on active vs inactive product
  insert into public.product_prices (product_id, currency, price) values
    ('55555555-5555-5555-5555-555555555555', 'USD', 49.99),
    ('55555555-5555-5555-5555-555555555556', 'USD', 59.99)
  on conflict (product_id, currency) do nothing;

  -- Execute real SELECT queries as anon against all 7 RLS-protected tables
  set local role anon;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);

  -- 1. products
  select
    count(*) filter (where id = '55555555-5555-5555-5555-555555555555'),
    count(*) filter (where is_active = false)
  into v_visible_count, v_leaked_count
  from public.products;
  if v_visible_count <> 1 or v_leaked_count <> 0 then
    raise exception 'FAIL: anon RLS on products violated (visible=%, leaked=%)', v_visible_count, v_leaked_count;
  end if;

  -- 2. colors
  select
    count(*) filter (where id = '33333333-3333-3333-3333-333333333333'),
    count(*) filter (where is_active = false)
  into v_visible_count, v_leaked_count
  from public.colors;
  if v_visible_count <> 1 or v_leaked_count <> 0 then
    raise exception 'FAIL: anon RLS on colors violated (visible=%, leaked=%)', v_visible_count, v_leaked_count;
  end if;

  -- 3. sizes
  select
    count(*) filter (where id = '44444444-4444-4444-4444-444444444444'),
    count(*) filter (where is_active = false)
  into v_visible_count, v_leaked_count
  from public.sizes;
  if v_visible_count <> 1 or v_leaked_count <> 0 then
    raise exception 'FAIL: anon RLS on sizes violated (visible=%, leaked=%)', v_visible_count, v_leaked_count;
  end if;

  -- 4. product_variants
  select
    count(*) filter (where product_id = '55555555-5555-5555-5555-555555555555' and is_active = true),
    count(*) filter (where is_active = false or id in (v_inactive_prod_var_id, v_inactive_var_id))
  into v_visible_count, v_leaked_count
  from public.product_variants;
  if v_visible_count < 1 or v_leaked_count <> 0 then
    raise exception 'FAIL: anon RLS on product_variants violated (visible=%, leaked=%)', v_visible_count, v_leaked_count;
  end if;

  -- 5. variant_inventory
  select
    count(*) filter (where variant_id not in (v_inactive_prod_var_id, v_inactive_var_id)),
    count(*) filter (where variant_id in (v_inactive_prod_var_id, v_inactive_var_id))
  into v_visible_count, v_leaked_count
  from public.variant_inventory;
  if v_visible_count < 1 or v_leaked_count <> 0 then
    raise exception 'FAIL: anon RLS on variant_inventory violated (visible=%, leaked=%)', v_visible_count, v_leaked_count;
  end if;

  -- 6. reviews
  select
    count(*) filter (where id = '88888888-8888-8888-8888-888888888881'),
    count(*) filter (where status <> 'approved')
  into v_visible_count, v_leaked_count
  from public.reviews;
  if v_visible_count <> 1 or v_leaked_count <> 0 then
    raise exception 'FAIL: anon RLS on reviews violated (visible=%, leaked=%)', v_visible_count, v_leaked_count;
  end if;

  -- 7. product_prices
  select
    count(*) filter (where product_id = '55555555-5555-5555-5555-555555555555' and currency = 'USD'),
    count(*) filter (where product_id = '55555555-5555-5555-5555-555555555556')
  into v_visible_count, v_leaked_count
  from public.product_prices;
  if v_visible_count <> 1 or v_leaked_count <> 0 then
    raise exception 'FAIL: anon RLS on product_prices violated (visible=%, leaked=%)', v_visible_count, v_leaked_count;
  end if;

  reset role;
  raise notice 'PASS: Anonymous (anon) RLS SELECT evaluation verified across all 7 tables';
end $$;

-- ---------------------------------------------------------------------------
-- 9. Verify idempotency: re-apply both P0-P2 hardening migrations in order
--    and confirm all metadata and ACL invariants hold afterwards
-- ---------------------------------------------------------------------------
\ir ../supabase/migrations/20261205000000_harden_privileged_rpcs.sql
\ir ../supabase/migrations/20261205000001_harden_remaining_secdef_and_triggers.sql

do $$
declare
  v_backend_only text[] := array[
    'create_product_variant',
    'set_variant_inventory',
    'deduct_variant_inventory',
    'restore_variant_inventory',
    'deduct_variants_inventory',
    'restore_variants_inventory',
    'mark_order_paid',
    'set_refund_status',
    'current_customer_email'
  ];
  v_pure_invoker_triggers text[] := array[
    'check_product_code_immutable',
    'check_variant_identity_immutable',
    'set_product_code'
  ];
  v_secdef_triggers text[] := array[
    'check_color_code_immutable',
    'check_color_deletion',
    'check_size_code_immutable',
    'check_size_deletion',
    'check_variant_master_data_on_insert',
    'check_variant_deletion',
    'init_variant_inventory',
    'sync_order_items'
  ];
  v_fn text;
  v_proc record;
begin
  -- Verify all 9 backend-only RPCs remain locked to service_role with search_path=''
  foreach v_fn in array v_backend_only loop
    for v_proc in
      select p.oid, p.oid::regprocedure as sig, p.prosecdef, p.proconfig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = v_fn
    loop
      if not v_proc.prosecdef
         or v_proc.proconfig is null
         or not ('search_path=""' = any(v_proc.proconfig) or 'search_path=' = any(v_proc.proconfig))
         or pg_catalog.has_function_privilege('public', v_proc.oid, 'EXECUTE')
         or pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE')
         or pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
         or not pg_catalog.has_function_privilege('service_role', v_proc.oid, 'EXECUTE')
      then
        raise exception 'FAIL: Post-idempotency invariant broken on %', v_proc.sig;
      end if;
    end loop;
  end loop;

  -- Verify is_admin() retains explicit anon/authenticated/service_role grants and no PUBLIC
  select p.oid, p.prosecdef, p.proconfig into v_proc
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'is_admin';

  if not v_proc.prosecdef
     or pg_catalog.has_function_privilege('public', v_proc.oid, 'EXECUTE')
     or not pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE')
     or not pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
     or not pg_catalog.has_function_privilege('service_role', v_proc.oid, 'EXECUTE')
  then
    raise exception 'FAIL: Post-idempotency invariant broken on public.is_admin()';
  end if;

  -- Verify pure INVOKER triggers and SECURITY DEFINER triggers retain expected flags & revoked ACLs
  foreach v_fn in array v_pure_invoker_triggers loop
    select p.oid, p.prosecdef, p.proconfig into v_proc
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = v_fn;

    if v_proc.prosecdef
       or v_proc.proconfig is null
       or not ('search_path=""' = any(v_proc.proconfig) or 'search_path=' = any(v_proc.proconfig))
       or pg_catalog.has_function_privilege('public', v_proc.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
    then
      raise exception 'FAIL: Post-idempotency invariant broken on INVOKER trigger public.%', v_fn;
    end if;
  end loop;

  foreach v_fn in array v_secdef_triggers loop
    select p.oid, p.prosecdef, p.proconfig into v_proc
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = v_fn;

    if not v_proc.prosecdef
       or v_proc.proconfig is null
       or not ('search_path=""' = any(v_proc.proconfig) or 'search_path=' = any(v_proc.proconfig))
       or pg_catalog.has_function_privilege('public', v_proc.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
    then
      raise exception 'FAIL: Post-idempotency invariant broken on SECDEF trigger public.%', v_fn;
    end if;
  end loop;

  raise notice 'PASS: Migration idempotency verified for 20261205000000 and 20261205000001';
end $$;
