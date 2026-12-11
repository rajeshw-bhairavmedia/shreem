-- ===========================================================================
-- Verification SQL: Table & Sequence ACLs, PUBLIC ACLs, Default Privileges,
-- RLS Policies, and P0-P2 RPC Security Invariants
-- ===========================================================================
-- Read-only catalog verification + fail-fast DO assertions.
-- Does NOT execute GRANT, REVOKE, or mutate any database state.
--
-- Run against Staging (or local Postgres) AFTER applying
-- 20261205000002_harden_table_sequence_acls_and_defaults.sql:
--   psql "$STAGING_DB_URL" -v ON_ERROR_STOP=1 -f tests/pg-table-acl-verification.sql
-- ===========================================================================

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- 1. Inspection: Effective Table Privileges for anon, authenticated, service_role
-- ---------------------------------------------------------------------------
select
  t.table_name,
  r.role_name,
  array_remove(array[
    case when pg_catalog.has_table_privilege(r.role_name, format('public.%I', t.table_name), 'SELECT')     then 'SELECT'     end,
    case when pg_catalog.has_table_privilege(r.role_name, format('public.%I', t.table_name), 'INSERT')     then 'INSERT'     end,
    case when pg_catalog.has_table_privilege(r.role_name, format('public.%I', t.table_name), 'UPDATE')     then 'UPDATE'     end,
    case when pg_catalog.has_table_privilege(r.role_name, format('public.%I', t.table_name), 'DELETE')     then 'DELETE'     end,
    case when pg_catalog.has_table_privilege(r.role_name, format('public.%I', t.table_name), 'TRUNCATE')   then 'TRUNCATE'   end,
    case when pg_catalog.has_table_privilege(r.role_name, format('public.%I', t.table_name), 'REFERENCES') then 'REFERENCES' end,
    case when pg_catalog.has_table_privilege(r.role_name, format('public.%I', t.table_name), 'TRIGGER')    then 'TRIGGER'    end,
    case when current_setting('server_version_num')::int >= 170000
          and pg_catalog.has_table_privilege(r.role_name, format('public.%I', t.table_name), 'MAINTAIN') then 'MAINTAIN' end
  ], null) as effective_privileges
from (
  values
    ('products'),
    ('product_prices'),
    ('variant_inventory'),
    ('orders'),
    ('refunds'),
    ('reviews'),
    ('coupons'),
    ('abandoned_carts'),
    ('admins'),
    ('customer_addresses'),
    ('customer_profiles'),
    ('email_optouts'),
    ('otp_requests')
) as t(table_name)
cross join (
  values ('anon'), ('authenticated'), ('service_role')
) as r(role_name)
order by t.table_name, r.role_name;

-- ---------------------------------------------------------------------------
-- 2. Inspection: PUBLIC ACL Entries via aclexplode (NOT has_table_privilege('public',...))
--    Expected: 0 rows (no PUBLIC grants on any of the 13 tables or 4 sequences)
-- ---------------------------------------------------------------------------
select
  n.nspname as schema_name,
  c.relname as object_name,
  case c.relkind
    when 'r' then 'table'
    when 'S' then 'sequence'
    else c.relkind::text
  end as object_kind,
  a.privilege_type,
  a.is_grantable
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid = c.relnamespace
cross join lateral pg_catalog.aclexplode(c.relacl) a
where n.nspname = 'public'
  and c.relname in (
    'products', 'product_prices', 'variant_inventory', 'orders', 'refunds',
    'reviews', 'coupons', 'abandoned_carts', 'admins', 'customer_addresses',
    'customer_profiles', 'email_optouts', 'otp_requests',
    'order_number_seq', 'otp_requests_id_seq', 'product_code_seq', 'invoice_number_seq'
  )
  and a.grantee = 0  -- OID 0 = PUBLIC pseudo-role
order by object_kind, c.relname, a.privilege_type;

-- ---------------------------------------------------------------------------
-- 3. Inspection: Global and Schema-Specific Default Privileges (pg_default_acl)
-- ---------------------------------------------------------------------------
select
  pg_catalog.pg_get_userbyid(d.defaclrole) as owner_role,
  case when d.defaclnamespace = 0 then '<GLOBAL>' else n.nspname end as scope,
  case d.defaclobjtype
    when 'r' then 'tables'
    when 'S' then 'sequences'
    when 'f' then 'functions'
    when 'T' then 'types'
    when 'n' then 'schemas'
    else d.defaclobjtype::text
  end as object_type,
  case when a.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(a.grantee) end as grantee,
  a.privilege_type,
  a.is_grantable
from pg_catalog.pg_default_acl d
left join pg_catalog.pg_namespace n on n.oid = d.defaclnamespace
cross join lateral pg_catalog.aclexplode(d.defaclacl) a
where d.defaclrole = 'postgres'::regrole
  and (d.defaclnamespace = 0 or n.nspname = 'public')
order by scope, object_type, grantee, a.privilege_type;

-- ---------------------------------------------------------------------------
-- 4. Inspection: RLS Enabled Status & Policies on the 13 Tables
-- ---------------------------------------------------------------------------
select
  c.relname as table_name,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as rls_forced
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'products', 'product_prices', 'variant_inventory', 'orders', 'refunds',
    'reviews', 'coupons', 'abandoned_carts', 'admins', 'customer_addresses',
    'customer_profiles', 'email_optouts', 'otp_requests'
  )
order by c.relname;

select
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
from pg_catalog.pg_policies
where schemaname = 'public'
  and tablename in (
    'products', 'product_prices', 'variant_inventory', 'orders', 'refunds',
    'reviews', 'coupons', 'abandoned_carts', 'admins', 'customer_addresses',
    'customer_profiles', 'email_optouts', 'otp_requests'
  )
order by tablename, cmd, policyname;

-- ---------------------------------------------------------------------------
-- 5. Inspection: Effective Sequence Privileges
-- ---------------------------------------------------------------------------
select
  s.seq_name,
  r.role_name,
  array_remove(array[
    case when pg_catalog.has_sequence_privilege(r.role_name, format('public.%I', s.seq_name), 'USAGE')  then 'USAGE'  end,
    case when pg_catalog.has_sequence_privilege(r.role_name, format('public.%I', s.seq_name), 'SELECT') then 'SELECT' end,
    case when pg_catalog.has_sequence_privilege(r.role_name, format('public.%I', s.seq_name), 'UPDATE') then 'UPDATE' end
  ], null) as effective_privileges
from (
  values
    ('order_number_seq'),
    ('otp_requests_id_seq'),
    ('product_code_seq'),
    ('invoice_number_seq')
) as s(seq_name)
cross join (
  values ('anon'), ('authenticated'), ('service_role')
) as r(role_name)
order by s.seq_name, r.role_name;

-- ---------------------------------------------------------------------------
-- 6. Inspection: Existing P0-P2 RPC Grants & SECURITY DEFINER / INVOKER Properties
-- ---------------------------------------------------------------------------
select
  p.oid::regprocedure as signature,
  case when p.prosecdef then 'SECURITY DEFINER' else 'SECURITY INVOKER' end as security_mode,
  p.proconfig as config_settings,
  exists (
    select 1
    from pg_catalog.aclexplode(p.proacl) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE'
  ) or p.proacl is null as public_has_execute,
  pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
  pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
  pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
from pg_catalog.pg_proc p
join pg_catalog.pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    -- P0 backend-only privileged RPCs
    'create_product_variant',
    'set_variant_inventory',
    'deduct_variant_inventory',
    'restore_variant_inventory',
    'deduct_variants_inventory',
    'restore_variants_inventory',
    'mark_order_paid',
    -- P0/P1 admin & customer RPCs
    'cancel_order',
    'set_refund_status',
    'current_customer_email',
    'customer_orders',
    'is_admin',
    -- P2 trigger functions (INVOKER + DEFINER)
    'check_product_code_immutable',
    'check_variant_identity_immutable',
    'set_product_code',
    'check_color_code_immutable',
    'check_color_deletion',
    'check_size_code_immutable',
    'check_size_deletion',
    'check_variant_master_data_on_insert',
    'check_variant_deletion',
    'init_variant_inventory',
    'sync_order_items'
  )
order by p.proname, signature;

-- ---------------------------------------------------------------------------
-- 7. Automated Fail-Fast Assertions (Raises Exception on Any Drift)
-- ---------------------------------------------------------------------------
do $$
declare
  v_rec record;
  v_actual text[];
  v_bad_count integer;
  v_priv_list text[] := case
    when current_setting('server_version_num')::int >= 170000 then
      array['DELETE','INSERT','MAINTAIN','REFERENCES','SELECT','TRIGGER','TRUNCATE','UPDATE']
    else
      array['DELETE','INSERT','REFERENCES','SELECT','TRIGGER','TRUNCATE','UPDATE']
  end;
begin
  -- 7.1 Assert exact table privilege matrix for all 13 tables x 3 application roles
  for v_rec in
    select * from (values
      -- table_name, role_name, expected_privileges (alphabetical order)
      ('products',           'anon',          array['SELECT']),
      ('products',           'authenticated', array['DELETE','INSERT','SELECT','UPDATE']),
      ('products',           'service_role',  array['SELECT']),

      ('product_prices',     'anon',          array['SELECT']),
      ('product_prices',     'authenticated', array['DELETE','INSERT','SELECT','UPDATE']),
      ('product_prices',     'service_role',  array[]::text[]),

      ('variant_inventory',  'anon',          array['SELECT']),
      ('variant_inventory',  'authenticated', array['SELECT']),
      ('variant_inventory',  'service_role',  array['INSERT','SELECT','UPDATE']),

      ('orders',             'anon',          array[]::text[]),
      ('orders',             'authenticated', array['SELECT','UPDATE']),
      ('orders',             'service_role',  array['DELETE','INSERT','SELECT','UPDATE']),

      ('refunds',            'anon',          array[]::text[]),
      ('refunds',            'authenticated', array['SELECT']),
      ('refunds',            'service_role',  array['INSERT']),

      ('reviews',            'anon',          array['SELECT']),
      ('reviews',            'authenticated', array['DELETE','SELECT','UPDATE']),
      ('reviews',            'service_role',  array['INSERT','SELECT']),

      ('coupons',            'anon',          array[]::text[]),
      ('coupons',            'authenticated', array['DELETE','INSERT','SELECT','UPDATE']),
      ('coupons',            'service_role',  array['SELECT']),

      ('abandoned_carts',    'anon',          array[]::text[]),
      ('abandoned_carts',    'authenticated', array['SELECT']),
      ('abandoned_carts',    'service_role',  array['INSERT','SELECT','UPDATE']),

      ('admins',             'anon',          array[]::text[]),
      ('admins',             'authenticated', array[]::text[]),
      ('admins',             'service_role',  array['SELECT']),

      ('customer_addresses', 'anon',          array[]::text[]),
      ('customer_addresses', 'authenticated', array['DELETE','INSERT','SELECT','UPDATE']),
      ('customer_addresses', 'service_role',  array[]::text[]),

      ('customer_profiles',  'anon',          array[]::text[]),
      ('customer_profiles',  'authenticated', array['INSERT','SELECT','UPDATE']),
      ('customer_profiles',  'service_role',  array[]::text[]),

      ('email_optouts',      'anon',          array[]::text[]),
      ('email_optouts',      'authenticated', array[]::text[]),
      ('email_optouts',      'service_role',  array['INSERT','SELECT','UPDATE']),

      ('otp_requests',       'anon',          array[]::text[]),
      ('otp_requests',       'authenticated', array[]::text[]),
      ('otp_requests',       'service_role',  array['INSERT','SELECT'])
    ) as expected(table_name, role_name, expected_privs)
  loop
    select coalesce(array_agg(p order by p), array[]::text[])
      into v_actual
    from unnest(v_priv_list) as p
    where pg_catalog.has_table_privilege(v_rec.role_name, format('public.%I', v_rec.table_name), p);

    if v_actual <> v_rec.expected_privs then
      raise exception 'ACL MISMATCH on public.% for role %: expected %, got %',
        v_rec.table_name, v_rec.role_name, v_rec.expected_privs, v_actual;
    end if;
  end loop;

  -- 7.2 Assert zero PUBLIC grants via aclexplode on all 13 tables & 4 sequences
  select count(*) into v_bad_count
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  cross join lateral pg_catalog.aclexplode(c.relacl) a
  where n.nspname = 'public'
    and c.relname in (
      'products', 'product_prices', 'variant_inventory', 'orders', 'refunds',
      'reviews', 'coupons', 'abandoned_carts', 'admins', 'customer_addresses',
      'customer_profiles', 'email_optouts', 'otp_requests',
      'order_number_seq', 'otp_requests_id_seq', 'product_code_seq', 'invoice_number_seq'
    )
    and a.grantee = 0;

  if v_bad_count > 0 then
    raise exception 'FAIL: Found % PUBLIC ACL entries on affected tables/sequences', v_bad_count;
  end if;

  -- 7.3 Assert exact sequence privilege matrix
  for v_rec in
    select * from (values
      ('order_number_seq',    'anon',          array[]::text[]),
      ('order_number_seq',    'authenticated', array[]::text[]),
      ('order_number_seq',    'service_role',  array['USAGE']),

      ('otp_requests_id_seq', 'anon',          array[]::text[]),
      ('otp_requests_id_seq', 'authenticated', array[]::text[]),
      ('otp_requests_id_seq', 'service_role',  array['USAGE']),

      ('product_code_seq',    'anon',          array[]::text[]),
      ('product_code_seq',    'authenticated', array['USAGE']),
      ('product_code_seq',    'service_role',  array[]::text[]),

      ('invoice_number_seq',  'anon',          array[]::text[]),
      ('invoice_number_seq',  'authenticated', array[]::text[]),
      ('invoice_number_seq',  'service_role',  array[]::text[])
    ) as expected(seq_name, role_name, expected_privs)
  loop
    select coalesce(array_agg(p order by p), array[]::text[])
      into v_actual
    from unnest(array['SELECT','UPDATE','USAGE']) as p
    where pg_catalog.has_sequence_privilege(v_rec.role_name, format('public.%I', v_rec.seq_name), p);

    if v_actual <> v_rec.expected_privs then
      raise exception 'SEQUENCE ACL MISMATCH on public.% for role %: expected %, got %',
        v_rec.seq_name, v_rec.role_name, v_rec.expected_privs, v_actual;
    end if;
  end loop;

  -- 7.4 Assert fail-closed default privileges for postgres (both global and public schema)
  select count(*) into v_bad_count
  from pg_catalog.pg_default_acl d
  left join pg_catalog.pg_namespace n on n.oid = d.defaclnamespace
  cross join lateral pg_catalog.aclexplode(d.defaclacl) a
  where d.defaclrole = 'postgres'::regrole
    and (d.defaclnamespace = 0 or n.nspname = 'public')
    and d.defaclobjtype in ('r', 'S')
    and (
      a.grantee = 0
      or a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole)
    );

  if v_bad_count > 0 then
    raise exception 'FAIL: Found % non-fail-closed default privilege entries for postgres on tables/sequences', v_bad_count;
  end if;

  -- 7.5 Assert RLS remains enabled on all 13 tables
  select count(*) into v_bad_count
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relname in (
      'products', 'product_prices', 'variant_inventory', 'orders', 'refunds',
      'reviews', 'coupons', 'abandoned_carts', 'admins', 'customer_addresses',
      'customer_profiles', 'email_optouts', 'otp_requests'
    )
    and not c.relrowsecurity;

  if v_bad_count > 0 then
    raise exception 'FAIL: % of the 13 affected tables do not have RLS enabled', v_bad_count;
  end if;

  -- 7.6 Assert P0-P2 RPC invariants remain intact
  -- Backend-only SECURITY DEFINER RPCs: service_role ONLY, no PUBLIC/anon/authenticated
  select count(*) into v_bad_count
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname in (
      'create_product_variant', 'set_variant_inventory', 'deduct_variant_inventory',
      'restore_variant_inventory', 'deduct_variants_inventory', 'restore_variants_inventory',
      'mark_order_paid', 'set_refund_status', 'current_customer_email'
    )
    and (
      not p.prosecdef
      or p.proacl is null
      or exists (select 1 from pg_catalog.aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')
      or pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      or not pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
    );

  if v_bad_count > 0 then
    raise exception 'FAIL: % P0/P1 backend-only RPCs violated security invariants', v_bad_count;
  end if;

  -- Pure trigger functions must remain SECURITY INVOKER
  select count(*) into v_bad_count
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname in ('check_product_code_immutable', 'check_variant_identity_immutable', 'set_product_code')
    and p.prosecdef;

  if v_bad_count > 0 then
    raise exception 'FAIL: % pure trigger functions are unexpectedly SECURITY DEFINER', v_bad_count;
  end if;

  raise notice 'PASS: All table ACLs, PUBLIC ACLs, sequence ACLs, default privileges, RLS flags, and P0-P2 RPC invariants verified.';
end $$;
