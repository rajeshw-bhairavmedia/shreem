-- ===========================================================================
-- Transactional SQL Smoke Tests: Customer/Admin/Anon/Service-Role Boundaries
-- ===========================================================================
-- Exercises all 6 required verification scenarios inside a rolled-back
-- transaction (leaves zero test data behind).
--
-- Run AFTER applying 20261205000002_harden_table_sequence_acls_and_defaults.sql:
--   psql "$STAGING_DB_URL" -v ON_ERROR_STOP=1 -f tests/pg-table-acl-smoke.sql
-- ===========================================================================

\set ON_ERROR_STOP on

begin;

do $$
declare
  v_customer1 uuid := '11111111-1111-4111-8111-111111111101';
  v_customer2 uuid := '11111111-1111-4111-8111-111111111102';
  v_admin     uuid := '11111111-1111-4111-8111-111111111103';
  v_prod_id   uuid;
  v_admin_prod_id uuid;
  v_color_id  uuid;
  v_size_id   uuid;
  v_var_id    uuid;
  v_order_id  uuid;
  v_order_num text;
  v_price_id  uuid;
  v_coupon_id uuid;
  v_addr_id   uuid;
  v_rev_app_id uuid;
  v_rev_pen_id uuid;
  v_rollback_order_id uuid;
  v_cnt       integer;
  v_paid      jsonb;
  v_blocked   boolean;
begin
  -- -------------------------------------------------------------------------
  -- Setup (as owner/superuser inside rolled-back transaction)
  -- -------------------------------------------------------------------------
  insert into auth.users (id, email, email_confirmed_at)
  values
    (v_customer1, 'acl-smoke-c1@example.com', now()),
    (v_customer2, 'acl-smoke-c2@example.com', now()),
    (v_admin,     'acl-smoke-admin@example.com', now())
  on conflict (id) do nothing;

  insert into public.admins (user_id) values (v_admin) on conflict do nothing;

  insert into public.colors (name, code, hex_code, is_active)
  values ('Smoke Indigo', 'SMKIND', '#4B0082', true)
  on conflict (code) do update set is_active = true
  returning id into v_color_id;

  insert into public.sizes (name, code, is_active)
  values ('Smoke Medium', 'SMKM', true)
  on conflict (code) do update set is_active = true
  returning id into v_size_id;

  insert into public.products (slug, name, price, category, is_active)
  values ('acl-smoke-active-prod', 'ACL Smoke Product', 2500, 'women', true)
  returning id into v_prod_id;

  insert into public.product_prices (product_id, currency, price)
  values (v_prod_id, 'USD', 35.00);

  insert into public.customer_profiles (user_id, full_name, phone)
  values (v_customer2, 'Other Customer', '9876543210');

  insert into public.reviews (product_id, name, rating, title, body, status)
  values
    (v_prod_id, 'Smoke Buyer', 5, 'Great quality', 'Approved smoke test review body.', 'approved')
  returning id into v_rev_app_id;

  insert into public.reviews (product_id, name, rating, title, body, status)
  values
    (v_prod_id, 'Pending Buyer', 4, 'Pending review', 'Pending smoke test review body.', 'pending')
  returning id into v_rev_pen_id;

  -- -------------------------------------------------------------------------
  -- 1. ANON: can read public catalog, cannot read private tables or write
  -- -------------------------------------------------------------------------
  set local role anon;
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);

  select count(*) into v_cnt from public.products where id = v_prod_id;
  if v_cnt <> 1 then raise exception 'FAIL [1]: anon cannot read active product'; end if;

  select count(*) into v_cnt from public.product_prices where product_id = v_prod_id;
  if v_cnt <> 1 then raise exception 'FAIL [1]: anon cannot read active product_prices'; end if;

  perform 1 from public.variant_inventory limit 1;

  -- Anon sees approved review only, never pending
  select count(*) into v_cnt from public.reviews where id = v_rev_app_id;
  if v_cnt <> 1 then raise exception 'FAIL [1]: anon cannot read approved review'; end if;
  select count(*) into v_cnt from public.reviews where id = v_rev_pen_id;
  if v_cnt <> 0 then raise exception 'FAIL [1]: anon saw pending review'; end if;

  v_blocked := false;
  begin
    insert into public.products (slug, name, price, category) values ('anon-hack', 'Hack', 100, 'men');
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [1]: anon was allowed to INSERT into products'; end if;

  v_blocked := false;
  begin
    perform 1 from public.orders limit 1;
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [1]: anon was allowed to SELECT from orders'; end if;

  v_blocked := false;
  begin
    perform 1 from public.admins limit 1;
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [1]: anon was allowed to SELECT from admins'; end if;

  reset role;

  -- -------------------------------------------------------------------------
  -- 2 & 3. AUTHENTICATED CUSTOMER: own data OK; other customer & admin blocked
  -- -------------------------------------------------------------------------
  set local role authenticated;
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_customer1, 'role', 'authenticated', 'email', 'acl-smoke-c1@example.com')::text,
    true
  );
  perform set_config('request.jwt.claim.sub', v_customer1::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  -- Own profile CRUD (INSERT, SELECT, UPDATE; DELETE revoked)
  insert into public.customer_profiles (user_id, full_name, phone)
  values (v_customer1, 'Smoke Customer', '9876543211');
  update public.customer_profiles set full_name = 'Smoke Customer Updated' where user_id = v_customer1;

  v_blocked := false;
  begin
    delete from public.customer_profiles where user_id = v_customer1;
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [2]: customer was allowed to DELETE from customer_profiles'; end if;

  -- Cannot see customer2 profile
  select count(*) into v_cnt from public.customer_profiles where user_id = v_customer2;
  if v_cnt <> 0 then raise exception 'FAIL [2]: customer1 saw customer2 profile'; end if;

  -- Own address CRUD (exercises limit_customer_addresses trigger)
  insert into public.customer_addresses (user_id, full_name, phone, line1, city, state, pincode)
  values (v_customer1, 'Smoke Customer', '9876543211', '123 Lane', 'Mumbai', 'MH', '400001')
  returning id into v_addr_id;
  update public.customer_addresses set city = 'Pune' where id = v_addr_id;
  delete from public.customer_addresses where id = v_addr_id;

  -- Customer orders RPC works; direct orders SELECT/UPDATE blocked by RLS
  perform public.customer_orders();
  select count(*) into v_cnt from public.orders;
  if v_cnt <> 0 then raise exception 'FAIL [3]: customer saw % rows in direct SELECT on orders', v_cnt; end if;

  -- RLS silently blocks customer UPDATE/DELETE on admin-managed tables (0 rows affected)
  update public.products set name = 'Cust Hack' where id = v_prod_id;
  get diagnostics v_cnt = row_count;
  if v_cnt <> 0 then raise exception 'FAIL [3]: customer was allowed to UPDATE products'; end if;

  update public.reviews set status = 'approved' where id = v_rev_pen_id;
  get diagnostics v_cnt = row_count;
  if v_cnt <> 0 then raise exception 'FAIL [3]: customer was allowed to moderate reviews'; end if;

  delete from public.reviews where id = v_rev_app_id;
  get diagnostics v_cnt = row_count;
  if v_cnt <> 0 then raise exception 'FAIL [3]: customer was allowed to DELETE reviews'; end if;

  -- Blocked from admin writes (products, product_prices, coupons, variant_inventory)
  v_blocked := false;
  begin
    insert into public.products (slug, name, price, category) values ('cust-hack', 'Hack', 100, 'men');
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [3]: customer was allowed to INSERT into products'; end if;

  v_blocked := false;
  begin
    insert into public.product_prices (product_id, currency, price) values (v_prod_id, 'EUR', 30.00);
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [3]: customer was allowed to INSERT into product_prices'; end if;

  v_blocked := false;
  begin
    insert into public.coupons (code, type, value) values ('CUSTHACK', 'flat', 100);
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [3]: customer was allowed to INSERT into coupons'; end if;

  v_blocked := false;
  begin
    update public.variant_inventory set quantity = 999;
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [3]: customer was allowed to UPDATE variant_inventory'; end if;

  v_blocked := false;
  begin
    perform 1 from public.admins limit 1;
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [3]: customer was allowed to SELECT admins'; end if;

  v_blocked := false;
  begin
    perform public.set_variant_inventory(gen_random_uuid(), 10);
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [3]: customer was allowed to execute set_variant_inventory'; end if;

  reset role;

  -- -------------------------------------------------------------------------
  -- 4. AUTHENTICATED ADMIN: /admin CRUD + product_code_seq trigger works
  -- -------------------------------------------------------------------------
  set local role authenticated;
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated', 'email', 'acl-smoke-admin@example.com')::text,
    true
  );
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  if not public.is_admin() then raise exception 'FAIL [4]: is_admin() returned false for admin'; end if;

  -- Product INSERT invokes SECURITY INVOKER set_product_code() -> nextval(product_code_seq)
  insert into public.products (slug, name, price, category, is_active)
  values ('acl-smoke-admin-prod', 'Admin Smoke Product', 3000, 'men', true)
  returning id into v_admin_prod_id;

  update public.products set name = 'Admin Smoke Product Edited' where id = v_admin_prod_id;

  -- Product prices CRUD
  insert into public.product_prices (product_id, currency, price)
  values (v_admin_prod_id, 'GBP', 29.99)
  returning id into v_price_id;
  update public.product_prices set price = 31.99 where id = v_price_id;
  delete from public.product_prices where id = v_price_id;

  -- Coupons CRUD
  insert into public.coupons (code, type, value)
  values ('ACLSMOKE10', 'percent', 10)
  returning id into v_coupon_id;
  update public.coupons set is_active = false where id = v_coupon_id;
  delete from public.coupons where id = v_coupon_id;

  -- Admin reads on orders, refunds, abandoned_carts, reviews, variant_inventory
  perform 1 from public.orders limit 1;
  perform 1 from public.refunds limit 1;
  perform 1 from public.abandoned_carts limit 1;
  perform 1 from public.reviews limit 1;
  perform 1 from public.variant_inventory limit 1;

  -- Admin review moderation (UPDATE + DELETE)
  update public.reviews set status = 'approved' where id = v_rev_pen_id;
  get diagnostics v_cnt = row_count;
  if v_cnt <> 1 then raise exception 'FAIL [4]: admin could not approve pending review'; end if;
  delete from public.reviews where id = v_rev_pen_id;
  get diagnostics v_cnt = row_count;
  if v_cnt <> 1 then raise exception 'FAIL [4]: admin could not delete review'; end if;

  -- Direct variant_inventory write must still be blocked (backend-only model)
  v_blocked := false;
  begin
    update public.variant_inventory set quantity = 5;
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [4]: admin authenticated role was allowed direct UPDATE on variant_inventory'; end if;

  delete from public.products where id = v_admin_prod_id;

  reset role;

  -- -------------------------------------------------------------------------
  -- 5 & 6. SERVICE_ROLE: Cloud Run backend flows (OTP, variant/inventory,
  --        checkout, payment, invoice_number_seq, refund, cart reminder)
  -- -------------------------------------------------------------------------
  set local role service_role;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);

  -- Admin lookup + OTP rate-limit & insert (otp_requests_id_seq)
  perform 1 from public.admins where user_id = v_admin;
  insert into public.otp_requests (email, ip) values ('acl-smoke-c1@example.com', '127.0.0.1');
  perform 1 from public.otp_requests where email = 'acl-smoke-c1@example.com';

  -- Create variant & set inventory via backend-only RPCs
  select (public.create_product_variant(v_prod_id, v_color_id, v_size_id, true, 0)).id into v_var_id;
  perform public.set_variant_inventory(v_var_id, 5);

  -- Create order (exercises order_number_seq + sync_order_items trigger)
  insert into public.orders (
    user_id, customer_name, customer_email, customer_phone,
    address, items, subtotal, shipping, total, razorpay_order_id
  ) values (
    v_customer1, 'Smoke Customer', 'acl-smoke-c1@example.com', '9876543211',
    '{"line1":"123 Lane","city":"Mumbai","state":"MH","pincode":"400001"}'::jsonb,
    jsonb_build_array(jsonb_build_object(
      'product_id', v_prod_id, 'variant_id', v_var_id, 'name', 'ACL Smoke Product',
      'price', 2500, 'quantity', 2
    )),
    5000, 0, 5000, 'order_acl_smoke_001'
  )
  returning id, order_number into v_order_id, v_order_num;

  -- Mark order paid (SECURITY DEFINER -> invoice_number_seq + deduct_variant_inventory)
  v_paid := public.mark_order_paid('order_acl_smoke_001', 'pay_acl_smoke_001');
  if not coalesce((v_paid->>'newly_paid')::boolean, false) then
    raise exception 'FAIL [6]: mark_order_paid did not transition order to paid';
  end if;

  -- Verify stock deducted from 5 -> 3
  select quantity into v_cnt from public.variant_inventory where variant_id = v_var_id;
  if v_cnt <> 3 then raise exception 'FAIL [6]: expected stock 3 after payment, got %', v_cnt; end if;

  -- Insert refund + update status via SECURITY DEFINER set_refund_status
  insert into public.refunds (order_id, razorpay_refund_id, amount, status, created_by)
  values (v_order_id, 'rfnd_acl_smoke_001', 500, 'pending', v_admin);
  perform public.set_refund_status('rfnd_acl_smoke_001', 'processed');

  -- Cancel order (restores stock 3 -> 5)
  perform public.cancel_order(v_order_id);
  select quantity into v_cnt from public.variant_inventory where variant_id = v_var_id;
  if v_cnt <> 5 then raise exception 'FAIL [6]: expected stock 5 after cancel_order, got %', v_cnt; end if;

  -- Abandoned cart upsert + email optout upsert + verified-buyer review insert
  insert into public.abandoned_carts (id, email, items, subtotal)
  values (gen_random_uuid(), 'acl-smoke-c1@example.com', '[]'::jsonb, 2500);
  insert into public.email_optouts (email) values ('acl-smoke-c1@example.com')
  on conflict (email) do update set email = excluded.email;
  insert into public.reviews (product_id, order_id, name, rating, title, body, status)
  values (v_prod_id, v_order_id, 'Smoke Customer', 5, 'Verified', 'Verified buyer smoke review body.', 'pending');

  -- Service role failed-Razorpay rollback DELETE on unpaid order
  insert into public.orders (
    user_id, customer_name, customer_email, customer_phone,
    address, items, subtotal, shipping, total, razorpay_order_id
  ) values (
    v_customer1, 'Smoke Customer', 'acl-smoke-c1@example.com', '9876543211',
    '{"line1":"123 Lane","city":"Mumbai","state":"MH","pincode":"400001"}'::jsonb,
    '[]'::jsonb, 1000, 0, 1000, 'order_acl_smoke_rollback'
  )
  returning id into v_rollback_order_id;
  delete from public.orders where id = v_rollback_order_id;

  -- Admin order UPDATE (status/tracking/notes) on the created order
  reset role;
  set local role authenticated;
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated', 'email', 'acl-smoke-admin@example.com')::text,
    true
  );
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  update public.orders set admin_notes = 'Smoke admin note' where id = v_order_id;
  get diagnostics v_cnt = row_count;
  if v_cnt <> 1 then raise exception 'FAIL [4]: admin could not UPDATE order notes'; end if;
  reset role;
  set local role service_role;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);

  -- Least-privilege check: service_role must NOT write to products or product_prices
  v_blocked := false;
  begin
    insert into public.products (slug, name, price, category) values ('svc-hack', 'Hack', 100, 'men');
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [5]: service_role was unexpectedly allowed to INSERT into products'; end if;

  v_blocked := false;
  begin
    perform 1 from public.customer_profiles limit 1;
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'FAIL [5]: service_role was unexpectedly allowed to SELECT customer_profiles'; end if;

  reset role;

  raise notice 'PASS: All 6 ACL & RLS smoke-test scenarios succeeded (rolling back cleanly).';
end $$;

rollback;
