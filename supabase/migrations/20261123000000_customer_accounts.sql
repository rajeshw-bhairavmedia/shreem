-- Customer accounts: email OTP sign-in, profile, saved addresses, My Orders, My Reviews.
--
-- Customers are ordinary Supabase Auth users (the same system the admin login
-- uses). They sign in with a 6-digit code: api/send-otp asks Supabase Auth for a
-- one-time code and emails it through Resend; the browser verifies it with
-- Supabase, which issues the session. Customers have no password and no admin
-- rights (admins are only the users listed in public.admins).
--
-- Reuses the existing tables: orders and reviews get a user_id column instead
-- of new order/review tables. Safe to run on a live database.

-- ---------------------------------------------------------------------------
-- Profile (name and mobile number used to pre-fill checkout)
-- ---------------------------------------------------------------------------
create table public.customer_profiles (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  full_name text check (full_name is null or length(trim(full_name)) between 2 and 100),
  phone text check (phone is null or phone ~ '^[6-9][0-9]{9}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger customer_profiles_updated_at before update on public.customer_profiles
  for each row execute function public.set_updated_at();

alter table public.customer_profiles enable row level security;

create policy "Customers view own profile" on public.customer_profiles
  for select to authenticated using (user_id = auth.uid());
create policy "Customers create own profile" on public.customer_profiles
  for insert to authenticated with check (user_id = auth.uid());
create policy "Customers update own profile" on public.customer_profiles
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Saved delivery addresses (same fields as orders.address, plus name/phone)
-- ---------------------------------------------------------------------------
create table public.customer_addresses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  label text check (label is null or length(label) <= 30),            -- e.g. Home, Office
  full_name text not null check (length(trim(full_name)) between 2 and 100),
  phone text not null check (phone ~ '^[6-9][0-9]{9}$'),
  line1 text not null check (length(trim(line1)) between 1 and 200),
  line2 text not null default '' check (length(line2) <= 200),
  city text not null check (length(trim(city)) between 1 and 100),
  state text not null check (length(trim(state)) between 1 and 100),
  pincode text not null check (pincode ~ '^[0-9]{6}$'),
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index customer_addresses_user_idx on public.customer_addresses (user_id, created_at);
-- At most one default address per customer.
create unique index customer_addresses_one_default on public.customer_addresses (user_id) where is_default;

create trigger customer_addresses_updated_at before update on public.customer_addresses
  for each row execute function public.set_updated_at();

-- Keeps the address book a sensible size.
create function public.limit_customer_addresses()
returns trigger
language plpgsql
as $$
begin
  if (select count(*) from public.customer_addresses where user_id = new.user_id) >= 20 then
    raise exception 'You can save up to 20 addresses.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger customer_addresses_limit before insert on public.customer_addresses
  for each row execute function public.limit_customer_addresses();

alter table public.customer_addresses enable row level security;

create policy "Customers view own addresses" on public.customer_addresses
  for select to authenticated using (user_id = auth.uid());
create policy "Customers add own addresses" on public.customer_addresses
  for insert to authenticated with check (user_id = auth.uid());
create policy "Customers edit own addresses" on public.customer_addresses
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "Customers delete own addresses" on public.customer_addresses
  for delete to authenticated using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Orders and reviews: link to the customer's account
-- ---------------------------------------------------------------------------
alter table public.orders add column user_id uuid references auth.users (id) on delete set null;
create index orders_user_idx on public.orders (user_id, created_at desc) where user_id is not null;
create index orders_customer_email_idx on public.orders (lower(customer_email));

alter table public.reviews add column user_id uuid references auth.users (id) on delete set null;

-- Customers can see their own reviews (any status) in My Reviews.
create policy "Customers read own reviews" on public.reviews
  for select to authenticated using (user_id = auth.uid());

-- The signed-in customer's verified email (null if not confirmed).
create function public.current_customer_email()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select lower(email) from auth.users where id = auth.uid() and email_confirmed_at is not null;
$$;

revoke execute on function public.current_customer_email() from public, anon;

-- My Orders: orders placed while signed in, plus earlier guest orders placed with
-- the same (verified) email. Returns only customer-facing fields: no admin notes
-- or payment ids. Unpaid checkout attempts are left out.
create function public.customer_orders()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(o order by o.created_at desc), '[]'::jsonb)
  from (
    select id, order_number, status, customer_name, customer_email, customer_phone, address, items,
           subtotal, discount, coupon_code, shipping, total, refunded_amount, invoice_number, tracking,
           created_at, paid_at, shipped_at
      from public.orders
     where status <> 'pending_payment'
       and auth.uid() is not null
       and (user_id = auth.uid() or lower(customer_email) = public.current_customer_email())
  ) o;
$$;

revoke execute on function public.customer_orders() from public, anon;
grant execute on function public.customer_orders() to authenticated;

-- ---------------------------------------------------------------------------
-- Sign-in code requests, for rate limiting (server only; no policies)
-- ---------------------------------------------------------------------------
create table public.otp_requests (
  id bigint generated always as identity primary key,
  email text not null,
  ip text,
  created_at timestamptz not null default now()
);

create index otp_requests_email_idx on public.otp_requests (email, created_at desc);
create index otp_requests_ip_idx on public.otp_requests (ip, created_at desc);

alter table public.otp_requests enable row level security;
