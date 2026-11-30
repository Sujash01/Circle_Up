-- Disposable rehearsal of the affected production schema from the supplied catalog snapshot.
-- Supabase's managed auth functions and roles are emulated locally. The production
-- payment and return tables, order hold columns and return counters are absent here.
do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end;
$$;
alter role service_role bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
create function auth.role() returns text language sql stable as $$
  select nullif(current_setting('request.jwt.claim.role', true), '');
$$;
create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
grant usage on schema auth to anon, authenticated, service_role;

-- Emulate Supabase's public default privileges so that explicitly revoking
-- access to new RPCs and tables is part of the rehearsal.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create table public.products (
  id uuid primary key default gen_random_uuid(),
  serial_number text not null unique, name text not null, slug text not null unique,
  description text default '', price bigint not null check (price >= 0),
  original_price bigint check (original_price >= 0), compare_at_price bigint check (compare_at_price >= 0),
  stock integer not null default 1 check (stock >= 0), images text[] not null default '{}',
  sizes text[] not null default '{}', variants jsonb not null default '[]', category text not null,
  category_label text, subcategory text, product_type text not null default 'Pre-Loved',
  condition text not null default 'Gently Used', gender text not null default 'Unisex',
  measurements text, maker_note text, tags text[] not null default '{}',
  featured boolean not null default false, is_new_arrival boolean not null default false,
  chest_pick boolean not null default false, badge text,
  status text not null default 'AVAILABLE' check (status in (
    'AVAILABLE','SOLD','BOOKED','MISSING','NEED_ATTENTION','EXCHANGE_BARTER','RENT',
    'ACTIVE','PUBLISHED','SOLD_OUT','DRAFT','ARCHIVED')),
  created_at timestamptz not null default timezone('utc',now()), updated_at timestamptz not null default timezone('utc',now()),
  category_code text, size_category text, measurements_data jsonb default '{}', categories text[] not null default '{}'
);
create index idx_products_overview_metrics on public.products (status, stock);
create index idx_products_categories_gin on public.products using gin (categories);
alter table public.products enable row level security;
create policy "Public can view active products" on public.products for select
  using (status in ('ACTIVE','AVAILABLE','PUBLISHED','EXCHANGE_BARTER','RENT','SOLD','SOLD_OUT','BOOKED'));

create table public.orders (
  id uuid primary key default gen_random_uuid(), order_number text not null unique,
  customer_id uuid references auth.users(id) on delete set null, customer_name text not null,
  customer_email text not null, customer_phone text, total_amount bigint not null check (total_amount >= 0),
  subtotal bigint not null check (subtotal >= 0), discount_amount bigint not null default 0 check (discount_amount >= 0),
  shipping_amount bigint not null default 0 check (shipping_amount >= 0),
  status text not null default 'CONFIRMED' check (status in (
    'PENDING','CONFIRMED','PACKED','SHIPPED','OUT_FOR_DELIVERY','DELIVERED','CANCELLED','RETURN_REQUESTED','RETURNED','REFUNDED')),
  payment_status text not null default 'PENDING' check (payment_status in ('PENDING','PAID','FAILED','REFUNDED')),
  payment_method text not null default 'COD', shipping_address jsonb not null default '{}',
  tracking_number text, courier text, created_at timestamptz not null default timezone('utc',now()),
  updated_at timestamptz not null default timezone('utc',now()), utr_number text, payment_proof_url text,
  marketing_consent boolean not null default false, marketing_consent_at timestamptz,
  razorpay_order_id text, razorpay_payment_id text, razorpay_signature text, promo_code text
);
create unique index uq_orders_razorpay_order_id on public.orders (razorpay_order_id) where razorpay_order_id is not null;
create unique index uq_orders_razorpay_payment_id on public.orders (razorpay_payment_id) where razorpay_payment_id is not null;
create index idx_orders_overview_metrics on public.orders (status, payment_status, total_amount);
alter table public.orders enable row level security;
revoke insert, update, delete on public.orders from anon, authenticated;
create policy "Customers can view own orders" on public.orders for select to authenticated
  using (customer_id = (select auth.uid()));

create table public.order_items (
  id uuid primary key default gen_random_uuid(), order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null, serial_number text, name text not null,
  price bigint not null check (price >= 0), quantity integer not null default 1 check (quantity > 0),
  size text, color text, image_url text
);
create index idx_order_items_order_id on public.order_items (order_id);
create index idx_order_items_product_id on public.order_items (product_id) where product_id is not null;
create index idx_order_items_serial_upper on public.order_items (upper(btrim(serial_number))) where serial_number is not null;
alter table public.order_items enable row level security;
revoke insert, update, delete on public.order_items from anon, authenticated;
create policy "Customers can view own order items" on public.order_items for select to authenticated using (
  exists (select from public.orders where orders.id = order_items.order_id and orders.customer_id = (select auth.uid()))
);

create table public.checkout_idempotency_keys (
  key_hash text primary key, fingerprint text not null, status text not null default 'PENDING',
  customer_id uuid, order_id uuid, response_payload jsonb,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);
create index idx_checkout_idempotency_keys_expires_at on public.checkout_idempotency_keys (expires_at);
alter table public.checkout_idempotency_keys enable row level security;
revoke insert, update, delete on public.checkout_idempotency_keys from anon, authenticated;

create table public.customers (
  id uuid primary key default gen_random_uuid(), user_id uuid references auth.users(id) on delete set null,
  full_name text not null, email text not null unique, phone text, tier text not null default 'NEW'
    check (tier in ('VIP','REGULAR','NEW','COMMUNITY')),
  total_spent_paise bigint not null default 0 check (total_spent_paise >= 0),
  order_count integer not null default 0 check (order_count >= 0),
  saved_addresses jsonb default '[]', staff_notes text default '',
  marketing_opt_in_email boolean default false, marketing_opt_in_whatsapp boolean default false,
  garments_saved integer default 0 check (garments_saved >= 0), co2_avoided_grams bigint default 0 check (co2_avoided_grams >= 0),
  water_saved_liters bigint default 0 check (water_saved_liters >= 0),
  created_at timestamptz not null default timezone('utc',now()), updated_at timestamptz not null default timezone('utc',now())
);
alter table public.customers enable row level security;

create table public.coupons (
  id uuid primary key default gen_random_uuid(), code text not null unique, description text default '',
  discount_type text not null default 'PERCENTAGE' check (discount_type in ('PERCENTAGE','FIXED','FREE_SHIPPING','BOGO')),
  discount_value bigint not null check (discount_value >= 0), max_discount_paise bigint check (max_discount_paise >= 0),
  min_order_paise bigint not null default 0 check (min_order_paise >= 0),
  usage_limit integer check (usage_limit > 0), usage_count integer not null default 0 check (usage_count >= 0),
  per_customer_limit integer not null default 1 check (per_customer_limit > 0),
  is_active boolean not null default true, starts_at timestamptz, ends_at timestamptz,
  target_tier text not null default 'ALL' check (target_tier in ('ALL','VIP','REGULAR','NEW','COMMUNITY')),
  applies_to text not null default 'ALL' check (applies_to in ('ALL','SPECIFIC_PRODUCTS','SPECIFIC_COLLECTIONS')),
  applicable_product_ids text[] default '{}', can_combine_with_order_discounts boolean not null default false,
  can_combine_with_shipping_discounts boolean not null default false, show_in_header boolean not null default false,
  header_banner_text text, header_cta_label text default 'Copy Code', header_priority integer not null default 0,
  auto_apply boolean not null default false, show_in_exit_intent boolean not null default false,
  popup_headline text, popup_subtext text, popup_badge_text text, target_pages text[] default '{all}',
  cooldown_hours integer not null default 24, capture_email_or_whatsapp boolean not null default false,
  created_at timestamptz not null default timezone('utc',now()), updated_at timestamptz not null default timezone('utc',now()),
  assigned_customer_id uuid references public.customers(id) on delete set null, assigned_customer_email text, issue_reason text
);
alter table public.coupons enable row level security;

create table public.coupon_redemptions (
  id uuid primary key default gen_random_uuid(), coupon_id uuid references public.coupons(id) on delete set null,
  coupon_code text not null, order_id uuid not null references public.orders(id) on delete cascade, order_number text not null,
  customer_id uuid references public.customers(id) on delete set null, customer_email text, customer_name text,
  discount_paise integer not null check (discount_paise >= 0), order_total_paise integer not null check (order_total_paise >= 0),
  redeemed_at timestamptz not null default now()
);
create unique index idx_coupon_redemptions_order_code_unique on public.coupon_redemptions (order_id, upper(coupon_code));
alter table public.coupon_redemptions enable row level security;
revoke all on public.coupon_redemptions from anon, authenticated;

create table public.site_settings (
  id text primary key default 'default', announcement_text text default '', announcement_link text default '',
  is_announcement_active boolean default true, marquee_phrases text[] default '{}',
  store_address text default 'CircleUp Studio, 12 Vintage Lane, Bandra West, Mumbai 400050',
  contact_email text default 'care@circleup.in', contact_phone text default '+91 98201 12233',
  whatsapp_number text default '919820112233', maintenance_mode boolean default false,
  category_tiles jsonb default '[]', curated_drop jsonb default '{"enabled":false}',
  created_at timestamptz not null default timezone('utc',now()), updated_at timestamptz not null default timezone('utc',now()),
  is_whatsapp_verified boolean not null default false, content_version integer not null default 1 check (content_version >= 1),
  announcement_coupon_code text not null default '', announcement_starts_at timestamptz, announcement_ends_at timestamptz
);
alter table public.site_settings enable row level security;
create policy "Public can read site settings" on public.site_settings for select using (true);

create table public.admin_users (
  id uuid primary key default gen_random_uuid(), email text not null unique,
  role text not null default 'admin' check (role in ('owner','admin')), full_name text not null, password_hash text not null,
  is_active boolean not null default true, last_login_at timestamptz,
  created_at timestamptz not null default timezone('utc',now()), updated_at timestamptz not null default timezone('utc',now()),
  failed_attempts integer not null default 0 check (failed_attempts >= 0), locked_until timestamptz, permissions text[] default '{}'
);
alter table public.admin_users enable row level security;
revoke all on public.admin_users from anon, authenticated;

create table public.activity_audit_logs (
  id uuid primary key default gen_random_uuid(), actor_id text not null default 'system',
  actor_role text not null default 'admin' check (actor_role in ('owner','admin','system','staff')), actor_email text,
  table_name text not null, record_id text not null, action text not null check (action in (
    'INSERT','UPDATE','DELETE','STATUS_CHANGE','ORDER_FULFILLED','ORDER_REFUNDED','ORDER_PAYMENT_VERIFIED',
    'ORDER_STATUS_UPDATE','ADMIN_LOGIN','ADMIN_LOGOUT','CHANGE_PASSWORD','LOGIN','LOGOUT','ADMIN_USER_CREATE',
    'ADMIN_USER_UPDATE','ADMIN_USER_DELETE','USER_CREATE','USER_UPDATE','USER_DELETE','PRODUCT_CREATE','PRODUCT_UPDATE',
    'PRODUCT_DUPLICATE','PRODUCT_SOFT_DELETE','PRODUCT_RESTORE','PRODUCT_PERMANENT_DELETE','PRODUCT_BULK_PUBLISH',
    'PRODUCT_BULK_UNPUBLISH','PRODUCT_BULK_ARCHIVE','PRODUCT_BULK_CHANGECATEGORY','PRODUCT_BULK_DELETE','COUPON_CREATE',
    'COUPON_UPDATE','COUPON_DELETE','EVENT_CREATE','EVENT_UPDATE','EVENT_DELETE','RENTAL_CREATE','RENTAL_UPDATE',
    'RENTAL_DELETE','RENTAL_BOOKING_UPDATE','SETTINGS_UPDATE','MEDIA_UPLOAD','MEDIA_DELETE','COUPON_ISSUE_CUSTOMER')),
  before_state jsonb, after_state jsonb, diff jsonb, ip_address text,
  created_at timestamptz not null default timezone('utc',now()), user_agent text
);
alter table public.activity_audit_logs enable row level security;
revoke all on public.activity_audit_logs from anon, authenticated;

create table public.fulfillments (
  id uuid primary key default gen_random_uuid(), order_id uuid not null references public.orders(id) on delete cascade,
  tracking_number text, carrier text, status text not null default 'PACKED'
    check (status in ('PACKED','SHIPPED','DELIVERED','RETURNED')),
  shipped_at timestamptz, delivered_at timestamptz, notes text,
  created_at timestamptz not null default timezone('utc',now())
);
create index idx_fulfillments_order_id on public.fulfillments (order_id);
alter table public.fulfillments enable row level security;

create table public.refunds (
  id uuid primary key default gen_random_uuid(), order_id uuid not null references public.orders(id) on delete cascade,
  amount_paise bigint not null check (amount_paise > 0), reason text not null, status text not null default 'PENDING'
    check (status in ('PENDING','APPROVED','PROCESSED','REJECTED')), approved_by text,
  routing_action text not null default 'RESTOCK' check (routing_action in ('RESTOCK','DRY_CLEAN','ALTERATION','DISCARD')),
  created_at timestamptz not null default timezone('utc',now())
);
create index idx_refunds_order_id on public.refunds (order_id);
alter table public.refunds enable row level security;
create policy "Admins can view refunds" on public.refunds for select
  using ((auth.jwt()->'app_metadata'->>'role') in ('admin','owner') or auth.role() = 'service_role');
create policy "Owners can manage refunds" on public.refunds for all
  using ((auth.jwt()->'app_metadata'->>'role') = 'owner' or auth.role() = 'service_role');

create table public.events (
  id uuid primary key default gen_random_uuid(), title text not null, slug text not null unique,
  type text not null default 'COMMUNITY' check (type in ('POP_UP','COMMUNITY','OFFLINE_SALE')),
  date timestamptz, location text not null, description text default '', image_url text,
  capacity integer check (capacity > 0), registered_count integer not null default 0 check (registered_count >= 0),
  is_registration_open boolean not null default true, created_at timestamptz not null default timezone('utc',now()),
  updated_at timestamptz not null default timezone('utc',now()), date_label text
);
alter table public.events enable row level security;
create policy "Public can view active events" on public.events for select using (is_registration_open);

-- Existing catalog relationships exercise the same cascade and restriction
-- behavior as the production hard-delete RPC.
create table public.collections (id uuid primary key default gen_random_uuid(), title text not null, slug text not null unique);
create table public.collection_products (
  id uuid primary key default gen_random_uuid(),
  collection_id uuid not null references public.collections(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  sort_order integer not null default 0, unique (collection_id, product_id)
);
create table public.rental_catalog_items (id uuid primary key default gen_random_uuid());
create table public.rental_bookings (
  id uuid primary key default gen_random_uuid(), product_id uuid references public.products(id) on delete restrict,
  customer_name text not null, customer_email text, customer_phone text not null,
  size text not null, start_date date not null, end_date date not null, duration_days integer not null check (duration_days > 0),
  rental_fee_paise bigint not null check (rental_fee_paise >= 0),
  security_deposit_paise bigint not null check (security_deposit_paise >= 0),
  total_paise bigint not null check (total_paise >= 0),
  status text not null default 'REQUESTED' check (status in ('REQUESTED','CONFIRMED','ACTIVE','RETURNED','CANCELLED')),
  created_at timestamptz not null default timezone('utc',now()),
  rental_catalog_id uuid references public.rental_catalog_items(id) on delete restrict, notes text, product_name text,
  constraint stage4b_rental_exactly_one_item check (num_nonnulls(product_id, rental_catalog_id) = 1),
  constraint stage4b_rental_valid_dates check (isfinite(start_date) and isfinite(end_date) and end_date >= start_date)
);
alter table public.rental_bookings enable row level security;
revoke all on public.rental_bookings from anon, authenticated;

-- The installed production version qualifies the order-item column because
-- serial_number is also a RETURNS TABLE output parameter.
create function public.delete_product_if_unordered(p_product_id uuid)
returns table (deleted_id uuid, serial_number text)
language plpgsql set search_path = '' as $$
declare
  v_product public.products%rowtype;
begin
  select * into v_product from public.products where id = p_product_id for update;
  if not found then raise exception using errcode = 'P0002', message = 'PRODUCT_NOT_FOUND'; end if;
  if exists (
    select from public.order_items oi where oi.product_id = p_product_id
      or pg_catalog.upper(pg_catalog.btrim(oi.serial_number)) = pg_catalog.upper(pg_catalog.btrim(v_product.serial_number))
  ) then
    raise exception using errcode = '23503', message = 'PRODUCT_IN_ORDERS';
  end if;
  delete from public.products where id = p_product_id;
  return query select v_product.id, v_product.serial_number;
end;
$$;

create table public.inventory_reservations (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id),
  order_item_id uuid not null unique references public.order_items(id),
  product_id uuid not null references public.products(id),
  variant_key text,
  quantity integer not null check (quantity > 0),
  status text not null default 'HELD' check (status in ('HELD','CONSUMED','RELEASED')),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  released_at timestamptz
);
create index idx_inventory_reservations_order on public.inventory_reservations (order_id);
create index idx_inventory_reservations_expiry on public.inventory_reservations (expires_at) where status = 'HELD';

create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id),
  order_id uuid references public.orders(id),
  reservation_id uuid references public.inventory_reservations(id),
  variant_key text,
  movement_type text not null check (movement_type in ('RESERVE','SALE','RELEASE','RETURN','ADJUSTMENT')),
  quantity_delta integer not null,
  stock_before integer not null check (stock_before >= 0),
  stock_after integer not null check (stock_after >= 0),
  idempotency_key text not null unique,
  reason text not null,
  actor_id text,
  created_at timestamptz not null default now(),
  check (stock_after = stock_before + quantity_delta)
);
create index idx_inventory_movements_product on public.inventory_movements (product_id, created_at desc);
alter table public.inventory_reservations enable row level security;
alter table public.inventory_movements enable row level security;
grant all on public.inventory_reservations, public.inventory_movements to service_role;

revoke all on public.inventory_reservations, public.inventory_movements from anon, authenticated;
