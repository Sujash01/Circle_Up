-- Apply after the existing checkout and CRM SQL. Payment and return evidence
-- tables are installed empty. This patch activates neither checkout nor expiry.
begin;
set local search_path = pg_catalog, public;

-- Verify the existing contract before installing any writers. Several optional
-- columns and the payment/return ledgers are installed below.
do $preflight$
declare
  v_table text;
  v_bad text;
  v_active_expiry boolean;
begin
  if (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role')) <> 3 then
    raise exception 'Inventory patch requires the Supabase application roles';
  end if;
  foreach v_table in array array[
    'orders','order_items','products','inventory_reservations','inventory_movements','fulfillments',
    'site_settings','coupons','checkout_idempotency_keys','admin_users','activity_audit_logs','events'
  ] loop
    if to_regclass('public.' || v_table) is null then
      raise exception 'Inventory patch requires public.%', v_table;
    end if;
  end loop;

  if to_regprocedure('auth.role()') is null
    or to_regprocedure('public.calculate_storefront_delivery_fee(bigint,integer)') is null
    or to_regprocedure('public.admin_update_order_status(text,text,text,text,text,text,text)') is null
    or to_regprocedure('public.admin_get_overview_metrics()') is null then
    raise exception 'Inventory patch requires the installed Supabase auth, shipping, CRM order status and overview functions';
  end if;
  if (select prorettype from pg_proc where oid = to_regprocedure('public.admin_get_overview_metrics()')) <> 'jsonb'::regtype then
    raise exception 'The installed CRM overview function must return jsonb';
  end if;

  -- Parse the existing writer contracts without reading or changing rows.
  perform customer_id, customer_name, customer_email, customer_phone, subtotal, discount_amount,
    shipping_amount, shipping_address, promo_code, created_at, updated_at from public.orders limit 0;
  perform serial_number, name, price, size, image_url from public.order_items limit 0;
  perform name, price, sizes, images, status, category, product_type, condition, updated_at from public.products limit 0;
  perform key_hash, fingerprint, status, customer_id, order_id, response_payload, created_at, expires_at
    from public.checkout_idempotency_keys limit 0;
  perform code, is_active, starts_at, ends_at, usage_limit, usage_count, min_order_paise,
    discount_type, discount_value, max_discount_paise from public.coupons limit 0;
  perform id, email, role, is_active from public.admin_users limit 0;
  perform actor_id, actor_email, actor_role, table_name, record_id, action, ip_address, before_state, after_state
    from public.activity_audit_logs limit 0;

  select string_agg(format('%s.%I (expected %s)', expected.tbl, expected.col, expected.typ), ', ') into v_bad
  from (values
    ('orders','id','uuid'), ('orders','order_number','text'), ('orders','status','text'),
    ('orders','payment_status','text'), ('orders','payment_method','text'), ('orders','total_amount','bigint'),
    ('order_items','id','uuid'), ('order_items','order_id','uuid'), ('order_items','product_id','uuid'),
    ('order_items','quantity','integer'), ('products','id','uuid'), ('products','stock','integer'),
    ('products','variants','jsonb'), ('products','serial_number','text'),
    ('products','images','text[]'), ('products','sizes','text[]'), ('products','categories','text[]'),
    ('inventory_reservations','id','uuid'), ('inventory_reservations','order_id','uuid'),
    ('inventory_reservations','order_item_id','uuid'), ('inventory_reservations','product_id','uuid'),
    ('inventory_reservations','variant_key','text'), ('inventory_reservations','quantity','integer'),
    ('inventory_reservations','status','text'), ('inventory_reservations','expires_at','timestamp with time zone'),
    ('inventory_reservations','released_at','timestamp with time zone'), ('inventory_reservations','created_at','timestamp with time zone'),
    ('inventory_reservations','updated_at','timestamp with time zone'),
    ('inventory_movements','id','uuid'), ('inventory_movements','product_id','uuid'),
    ('inventory_movements','order_id','uuid'), ('inventory_movements','reservation_id','uuid'),
    ('inventory_movements','variant_key','text'), ('inventory_movements','movement_type','text'),
    ('inventory_movements','quantity_delta','integer'), ('inventory_movements','stock_before','integer'),
    ('inventory_movements','stock_after','integer'), ('inventory_movements','idempotency_key','text'),
    ('inventory_movements','reason','text'), ('inventory_movements','actor_id','text'),
    ('fulfillments','order_id','uuid'), ('fulfillments','status','text'),
    ('fulfillments','shipped_at','timestamp with time zone'), ('fulfillments','delivered_at','timestamp with time zone'),
    ('site_settings','whatsapp_number','text'), ('site_settings','is_whatsapp_verified','boolean'),
    ('events','image_url','text')
  ) expected(tbl,col,typ)
  left join pg_attribute a on a.attrelid = to_regclass('public.' || expected.tbl)
    and a.attname = expected.col and a.attnum > 0 and not a.attisdropped
  where a.atttypid is distinct from to_regtype(expected.typ)::oid;
  if v_bad is not null then raise exception 'Incompatible production columns: %', v_bad; end if;

  for v_bad in select format('%s.%I', expected.tbl, expected.col)
    from (values ('checkout_idempotency_keys','key_hash'), ('inventory_reservations','order_item_id'),
      ('inventory_movements','idempotency_key')) expected(tbl,col)
    join pg_attribute a on a.attrelid = to_regclass('public.' || expected.tbl) and a.attname = expected.col
    where not exists (
      select from pg_index i where i.indrelid = a.attrelid and i.indisunique and i.indisvalid
        and i.indpred is null and i.indnkeyatts = 1 and i.indkey[0] = a.attnum
    )
  loop
    raise exception 'Inventory patch requires a valid unique index on %', v_bad;
  end loop;

  if to_regclass('cron.job') is not null then
    execute $job$select exists (
      select from cron.job where active
        and command ~* '(release_expired_reservations|expire_stale_stock_reservations|expire[-_]reservations|release[-_]expired[-_]holds)'
    )$job$ into v_active_expiry;
    if v_active_expiry then raise exception 'Automatic inventory expiry must be disabled before installing this patch'; end if;
  end if;
end;
$preflight$;

-- Zero counters describe the absence of ledger-backed evidence. Existing
-- payment statuses, captures, refunds and held-order metadata are preserved.
alter table public.orders
  add column if not exists amount_paid_paise bigint not null default 0,
  add column if not exists is_payment_unresolved boolean not null default false,
  add column if not exists is_reservation_held boolean not null default false,
  add column if not exists reservation_held_reason text,
  add column if not exists notes text,
  add column if not exists guest_access_token_hash text,
  add column if not exists guest_access_expires_at timestamptz,
  add column if not exists razorpay_order_id text,
  add column if not exists razorpay_payment_id text;

create index if not exists idx_orders_reservation_held
  on public.orders (is_reservation_held) where is_reservation_held is true;
create index if not exists idx_orders_guest_token_hash
  on public.orders (guest_access_token_hash) where guest_access_token_hash is not null;

alter table public.order_items
  add column if not exists returned_quantity integer not null default 0,
  add column if not exists restocked_quantity integer not null default 0;

do $$
begin
  if not exists (select from pg_constraint where conrelid = 'public.orders'::regclass
    and conname = 'chk_orders_amount_paid_paise_nonnegative') then
    alter table public.orders add constraint chk_orders_amount_paid_paise_nonnegative
      check (amount_paid_paise >= 0);
  end if;
  if not exists (select from pg_constraint where conrelid = 'public.order_items'::regclass
    and conname = 'chk_order_items_return_quantities') then
    alter table public.order_items add constraint chk_order_items_return_quantities
      check (restocked_quantity >= 0 and restocked_quantity <= returned_quantity and returned_quantity <= quantity);
  end if;
end;
$$;
alter table public.orders validate constraint chk_orders_amount_paid_paise_nonnegative;
alter table public.order_items validate constraint chk_order_items_return_quantities;

create table if not exists public.payment_records (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  payment_id text not null,
  gateway_order_id text,
  payment_method text not null,
  amount_paise bigint not null check (amount_paise >= 0),
  currency text not null default 'INR',
  status text not null check (status in ('CREATED', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'REFUNDED')),
  evidence_class text not null default 'GATEWAY_VERIFIED' check (evidence_class in ('GATEWAY_VERIFIED', 'ADMIN_ATTESTED', 'HISTORICAL_MIGRATED')),
  captured_at timestamptz,
  verified_at timestamptz,
  evidence jsonb,
  is_unresolved boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.payment_records
  add column if not exists evidence_class text not null default 'GATEWAY_VERIFIED'
    check (evidence_class in ('GATEWAY_VERIFIED', 'ADMIN_ATTESTED', 'HISTORICAL_MIGRATED'));

create unique index if not exists uq_payment_records_payment_id
  on public.payment_records(payment_id);

create index if not exists idx_payment_records_order_id
  on public.payment_records(order_id);

alter table public.payment_records enable row level security;
revoke all on public.payment_records from public, anon, authenticated, service_role;
grant select on public.payment_records to service_role;

-- ------------------------------------------------------------------------------
-- 2B. PAYMENT RECORDS IMMUTABILITY TRIGGER (ISSUE 3: WRITE-ONCE INTEGRITY)
-- ------------------------------------------------------------------------------
create or replace function public.fn_enforce_payment_records_immutable()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Block DELETE unconditionally
  if tg_op = 'DELETE' then
    raise exception '%', jsonb_build_object(
      'code', 'PAYMENT_RECORD_DELETE_FORBIDDEN',
      'message', 'Payment records are immutable audit records and cannot be deleted.'
    )::text using errcode = '22023';
  end if;

  -- Block mutation on immutable identity fields
  if tg_op = 'UPDATE' then
    if old.id <> new.id
       or old.payment_id <> new.payment_id
       or old.order_id <> new.order_id
       or old.currency <> new.currency
       or old.payment_method <> new.payment_method
       or (old.evidence_class is not null and new.evidence_class is distinct from old.evidence_class)
       or (old.captured_at is not null and new.captured_at is distinct from old.captured_at) then
      raise exception '%', jsonb_build_object(
        'code', 'PAYMENT_RECORD_MUTATION_FORBIDDEN',
        'message', 'Immutable fields (id, payment_id, order_id, currency, payment_method, evidence_class, captured_at) cannot be modified.'
      )::text using errcode = '22023';
    end if;

    -- Block status regression from terminal states
    if old.status in ('CAPTURED', 'REFUNDED') and new.status not in ('CAPTURED', 'REFUNDED') then
      raise exception '%', jsonb_build_object(
        'code', 'PAYMENT_RECORD_STATUS_REGRESSION_FORBIDDEN',
        'message', format('Payment record status cannot regress from %s to %s.', old.status, new.status)
      )::text using errcode = '22023';
    end if;

    -- Block alteration or regression of amount_paise once status is CAPTURED or amount_paise > 0
    if (old.status = 'CAPTURED' or old.amount_paise > 0) and (new.amount_paise <> old.amount_paise) then
      raise exception '%', jsonb_build_object(
        'code', 'PAYMENT_RECORD_AMOUNT_IMMUTABLE',
        'message', 'Payment record captured amount is immutable and cannot be altered or regressed.'
      )::text using errcode = '22023';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_payment_records_immutable on public.payment_records;
create trigger trg_payment_records_immutable
  before update or delete on public.payment_records
  for each row
  execute function public.fn_enforce_payment_records_immutable();

create or replace function public.fn_enforce_payment_records_no_truncate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception '%', jsonb_build_object(
    'code', 'PAYMENT_RECORD_TRUNCATE_FORBIDDEN',
    'message', 'Payment records ledger cannot be truncated.'
  )::text using errcode = '22023';
end;
$$;

drop trigger if exists trg_payment_records_no_truncate on public.payment_records;
create trigger trg_payment_records_no_truncate
  before truncate on public.payment_records
  for each statement
  execute function public.fn_enforce_payment_records_no_truncate();

create table if not exists public.order_returns (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  tracking_number text,
  inspection_status text not null check (inspection_status in ('PASSED', 'FAILED')),
  inspector_id text not null,
  inspector_email text not null,
  inspection_notes text,
  idempotency_key text not null,
  fingerprint text not null,
  created_at timestamptz not null default now()
);

create unique index if not exists uq_order_returns_idempotency_key
  on public.order_returns(idempotency_key);

create index if not exists idx_order_returns_order_id
  on public.order_returns(order_id);

alter table public.order_returns enable row level security;
revoke all on public.order_returns from public, anon, authenticated, service_role;
grant select on public.order_returns to service_role;

create table if not exists public.order_return_items (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null references public.order_returns(id) on delete restrict,
  order_item_id uuid not null references public.order_items(id) on delete restrict,
  product_id uuid not null references public.products(id) on delete restrict,
  quantity integer not null check (quantity > 0),
  routing_action text not null check (routing_action in ('RESTOCK', 'DRY_CLEAN', 'ALTERATION', 'DISCARD')),
  stock_restored boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_order_return_items_return_id on public.order_return_items(return_id);
create index if not exists idx_order_return_items_order_item_id on public.order_return_items(order_item_id);
create unique index if not exists uq_order_return_items_inspection_item on public.order_return_items(return_id, order_item_id);

alter table public.order_return_items enable row level security;
revoke all on public.order_return_items from public, anon, authenticated, service_role;
grant select on public.order_return_items to service_role;

revoke all on function public.fn_enforce_payment_records_immutable(), public.fn_enforce_payment_records_no_truncate()
  from public, anon, authenticated, service_role;

-- Validate the prerequisite shapes even when a previous partial deployment
-- already created a column or a table.
do $$
declare
  v_bad text;
begin
  select string_agg(format('%s.%I (expected %s)', e.tbl, e.col, e.typ), ', ') into v_bad
  from (values
    ('orders','amount_paid_paise','bigint',true), ('orders','is_payment_unresolved','boolean',true),
    ('orders','is_reservation_held','boolean',true), ('orders','reservation_held_reason','text',false),
    ('orders','notes','text',false), ('orders','guest_access_token_hash','text',false),
    ('orders','guest_access_expires_at','timestamp with time zone',false),
    ('orders','razorpay_order_id','text',false), ('orders','razorpay_payment_id','text',false),
    ('order_items','returned_quantity','integer',true), ('order_items','restocked_quantity','integer',true),
    ('payment_records','id','uuid',true), ('payment_records','order_id','uuid',true),
    ('payment_records','payment_id','text',true), ('payment_records','payment_method','text',true),
    ('payment_records','amount_paise','bigint',true), ('payment_records','currency','text',true),
    ('payment_records','status','text',true), ('payment_records','evidence_class','text',true),
    ('payment_records','captured_at','timestamp with time zone',false), ('payment_records','is_unresolved','boolean',true),
    ('order_returns','id','uuid',true), ('order_returns','order_id','uuid',true),
    ('order_returns','tracking_number','text',false), ('order_returns','inspection_status','text',true),
    ('order_returns','inspector_id','text',true), ('order_returns','inspector_email','text',true),
    ('order_returns','inspection_notes','text',false), ('order_returns','idempotency_key','text',true),
    ('order_returns','fingerprint','text',true),
    ('order_return_items','id','uuid',true), ('order_return_items','return_id','uuid',true),
    ('order_return_items','order_item_id','uuid',true), ('order_return_items','product_id','uuid',true),
    ('order_return_items','quantity','integer',true), ('order_return_items','routing_action','text',true),
    ('order_return_items','stock_restored','boolean',true)
  ) e(tbl,col,typ,mandatory)
  left join pg_attribute a on a.attrelid = to_regclass('public.' || e.tbl)
    and a.attname = e.col and a.attnum > 0 and not a.attisdropped
  where a.atttypid is distinct from to_regtype(e.typ)::oid or (e.mandatory and not a.attnotnull);
  if v_bad is not null then raise exception 'Incompatible inventory prerequisites: %', v_bad; end if;

  select string_agg(format('%s.%I', e.tbl, e.col), ', ') into v_bad
  from (values ('orders','amount_paid_paise','0'), ('orders','is_payment_unresolved','false'),
    ('orders','is_reservation_held','false'), ('order_items','returned_quantity','0'),
    ('order_items','restocked_quantity','0')) e(tbl,col,expected)
  join pg_attribute a on a.attrelid = to_regclass('public.' || e.tbl) and a.attname = e.col
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where split_part(replace(pg_get_expr(d.adbin,d.adrelid), '''', ''), '::', 1) is distinct from e.expected;
  if v_bad is not null then raise exception 'Incompatible inventory defaults: %', v_bad; end if;
end;
$$;

-- Keep the original ledger identity when the CRM deletes an unordered product.
-- Existing order items, reservations and return lines retain their restrictive
-- product references. Only the movement's optional live link is detached.
alter table public.inventory_movements add column if not exists product_id_snapshot uuid;
update public.inventory_movements set product_id_snapshot = product_id where product_id_snapshot is null;
alter table public.inventory_movements alter column product_id_snapshot set not null;

do $$
declare
  v_fk record;
  v_count integer;
begin
  select count(*) into v_count
  from pg_constraint c
  where c.conrelid = 'public.inventory_movements'::regclass and c.contype = 'f'
    and c.conkey = array[(select attnum from pg_attribute
      where attrelid = c.conrelid and attname = 'product_id')];
  if v_count <> 1 then raise exception 'Expected exactly one inventory movement product foreign key'; end if;
  select c.* into v_fk
  from pg_constraint c
  where c.conrelid = 'public.inventory_movements'::regclass and c.contype = 'f'
    and c.conkey = array[(select attnum from pg_attribute
      where attrelid = c.conrelid and attname = 'product_id')];
  if v_fk.confrelid <> 'public.products'::regclass or v_fk.confkey <> array[
    (select attnum from pg_attribute where attrelid = 'public.products'::regclass and attname = 'id')
  ] or v_fk.confdeltype not in ('a','r','n') or not v_fk.convalidated then
    raise exception 'Incompatible inventory movement product foreign key';
  end if;
  alter table public.inventory_movements alter column product_id drop not null;
  if v_fk.confdeltype <> 'n' then
    execute format('alter table public.inventory_movements drop constraint %I', v_fk.conname);
    execute format('alter table public.inventory_movements add constraint %I foreign key (product_id)
      references public.products(id) on delete set null', v_fk.conname);
  end if;
end;
$$;

create or replace function public.inventory_preserve_movement_product()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.product_id_snapshot := new.product_id;
  elsif new.product_id_snapshot is distinct from old.product_id_snapshot
    or (new.product_id is not null and new.product_id is distinct from old.product_id) then
    raise exception 'The product identity of a ledger movement is immutable' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.inventory_preserve_movement_product() from public, anon, authenticated, service_role;
drop trigger if exists circleup_preserve_movement_product on public.inventory_movements;
create trigger circleup_preserve_movement_product before insert or update of product_id, product_id_snapshot
  on public.inventory_movements for each row execute function public.inventory_preserve_movement_product();
create index if not exists idx_inventory_movements_product_snapshot
  on public.inventory_movements (product_id_snapshot, created_at desc);


-- Ledger records are written by the inventory functions and the catalog trigger.
alter table public.inventory_movements enable row level security;
alter table public.inventory_reservations enable row level security;
revoke all on public.inventory_movements, public.inventory_reservations
  from public, anon, authenticated, service_role;
grant select on public.inventory_movements, public.inventory_reservations to service_role;

create index if not exists idx_inventory_movements_reservation
  on public.inventory_movements (reservation_id, movement_type) where reservation_id is not null;
create index if not exists idx_inventory_reservations_held_product
  on public.inventory_reservations (product_id) where status = 'HELD';

create or replace function public.inventory_variant_stock(p_variants jsonb)
returns table (variant_key text, stock integer)
language sql immutable set search_path = '' as $$
  select v->>'id', (v->>'stock')::integer
  from jsonb_array_elements(coalesce(p_variants, '[]'::jsonb)) as variants(v);
$$;

-- Record direct catalog stock edits in the same transaction as the edit.
-- Per-variant balances are recorded for variant products, including reallocations
-- whose aggregate stock does not change.
create or replace function public.inventory_log_catalog_adjustment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_previous jsonb := '[]';
  v_previous_stock integer := 0;
  v_new jsonb := coalesce(new.variants, '[]');
  v_delta record;
begin
  if tg_op = 'UPDATE' then
    v_previous := coalesce(old.variants, '[]');
    v_previous_stock := old.stock;
    if old.stock is not distinct from new.stock and v_previous = v_new then return new; end if;
  end if;

  if new.stock is null or new.stock < 0 or jsonb_typeof(v_new) <> 'array' then
    raise exception 'Invalid product stock' using errcode = '23514';
  end if;
  if exists (
    select from public.inventory_variant_stock(v_new) v
    group by v.variant_key
    having nullif(trim(v.variant_key), '') is null or count(*) <> 1
      or min(v.stock) is null or min(v.stock) < 0
  ) or (v_new <> '[]' and new.stock <> (
    select sum(v.stock) from public.inventory_variant_stock(v_new) v
  )) then
    raise exception 'Variant IDs must be unique and variant stock must sum to product stock' using errcode = '23514';
  end if;

  if tg_op = 'UPDATE' and exists (
    select from public.inventory_reservations r
    where r.product_id = new.id and r.status = 'HELD'
      and case when r.variant_key is null then v_new <> '[]'
        else not exists (
          select from public.inventory_variant_stock(v_new) v where v.variant_key = r.variant_key
        ) end
  ) then
    raise exception 'Cannot remove an inventory option that has an active reservation' using errcode = '23514';
  end if;

  -- Order workflows record their own linked movement, including balances.
  if current_setting('circleup.inventory_linked_movement', true) = new.id::text then return new; end if;

  for v_delta in
    with previous as (
      select * from public.inventory_variant_stock(v_previous)
      union all select null::text, v_previous_stock where v_previous = '[]'
    ), updated as (
      select * from public.inventory_variant_stock(v_new)
      union all select null::text, new.stock where v_new = '[]'
    )
    select variant_key, coalesce(p.stock, 0) as before, coalesce(u.stock, 0) as after
    from previous p full join updated u using (variant_key)
    where variant_key is not null and coalesce(p.stock, 0) <> coalesce(u.stock, 0)
    union all
    select null, case when v_previous = '[]' then v_previous_stock else 0 end,
      case when v_new = '[]' then new.stock else 0 end
    where (case when v_previous = '[]' then v_previous_stock else 0 end)
       <> (case when v_new = '[]' then new.stock else 0 end)
  loop
    insert into public.inventory_movements
      (product_id, variant_key, movement_type, quantity_delta, stock_before, stock_after, idempotency_key, reason)
    values (new.id, v_delta.variant_key, 'ADJUSTMENT', v_delta.after - v_delta.before,
      v_delta.before, v_delta.after, 'adjustment:' || gen_random_uuid(), 'Catalog stock adjustment');
  end loop;
  return new;
end;
$$;

drop trigger if exists circleup_log_catalog_adjustment on public.products;
create trigger circleup_log_catalog_adjustment
  after insert or update of stock, variants on public.products
  for each row execute function public.inventory_log_catalog_adjustment();

create or replace function public.inventory_apply_order_movement(
  p_reservation_id uuid, p_delta integer, p_type text, p_key text, p_reason text, p_actor_id text
)
returns void language plpgsql set search_path = '' as $$
declare
  v_reservation public.inventory_reservations%rowtype;
  v_product public.products%rowtype;
  v_variants jsonb;
  v_before integer;
  v_product_after integer;
  v_previous_context text;
begin
  select * into strict v_reservation from public.inventory_reservations where id = p_reservation_id;
  select * into strict v_product from public.products where id = v_reservation.product_id for update;
  v_variants := coalesce(v_product.variants, '[]');
  if v_reservation.variant_key is null then
    if v_variants <> '[]' then
      raise exception '%', jsonb_build_object('code','ORDER_INVENTORY_UNAVAILABLE',
        'message','The reserved inventory option has changed. Review the order manually.')::text;
    end if;
    v_before := v_product.stock;
  else
    select v.stock into v_before from public.inventory_variant_stock(v_variants) v
    where v.variant_key = v_reservation.variant_key;
    if v_before is null then
      raise exception '%', jsonb_build_object('code','ORDER_INVENTORY_UNAVAILABLE',
        'message','The reserved inventory option could not be found.')::text;
    end if;
    select jsonb_agg(case when item->>'id' = v_reservation.variant_key
        then jsonb_set(item, '{stock}', to_jsonb(v_before + p_delta)) else item end order by ordinal)
      into v_variants
    from jsonb_array_elements(v_variants) with ordinality as variants(item, ordinal);
  end if;

  v_product_after := v_product.stock + p_delta;
  if v_before + p_delta < 0 or v_product_after < 0 then
    raise exception '%', jsonb_build_object('code','OUT_OF_STOCK',
      'message','The selected item is no longer available in the requested quantity.')::text;
  end if;

  insert into public.inventory_movements
    (product_id, order_id, reservation_id, variant_key, movement_type, quantity_delta,
     stock_before, stock_after, idempotency_key, reason, actor_id)
  values (v_product.id, v_reservation.order_id, v_reservation.id, v_reservation.variant_key, p_type,
    p_delta, v_before, v_before + p_delta, p_key, p_reason, p_actor_id);

  v_previous_context := current_setting('circleup.inventory_linked_movement', true);
  perform set_config('circleup.inventory_linked_movement', v_product.id::text, true);
  update public.products
  set stock = v_product_after, variants = v_variants,
    status = case
      when v_product_after = 0 and status in ('AVAILABLE','ACTIVE','PUBLISHED') then 'SOLD_OUT'
      when v_product_after > 0 and status = 'SOLD_OUT' then 'ACTIVE'
      else status end,
    updated_at = clock_timestamp()
  where id = v_product.id;
  perform set_config('circleup.inventory_linked_movement', coalesce(v_previous_context, ''), true);
end;
$$;

revoke all on function public.inventory_variant_stock(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.inventory_log_catalog_adjustment() from public, anon, authenticated, service_role;
revoke all on function public.inventory_apply_order_movement(uuid,integer,text,text,text,text)
  from public, anon, authenticated, service_role;


-- The transaction is retained for database-admin verification and future
-- activation. Customer-facing callers have no executable stock-writing path.
create or replace function public.inventory_process_checkout(
  p_key_hash text,
  p_fingerprint text,
  p_customer_id uuid,
  p_customer jsonb,
  p_shipping_address jsonb,
  p_items jsonb,
  p_payment_method text,
  p_promo_code text default null,
  p_notes text default null,
  p_guest_access_token_hash text default null,
  p_guest_access_expires_at timestamptz default null,
  p_order_number text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing_idem record;
  v_claimed_status text;
  v_idem_claimed boolean := false;
  v_idem_attempt integer := 0;
  v_order_number text;
  v_order_id uuid;
  v_order_inserted boolean := false;
  v_created_at timestamptz;
  v_constraint_name text;
  v_attempt integer;
  v_item record;
  v_serial text;
  v_qty integer;
  v_item_size text;
  v_product record;
  v_product_map jsonb := '{}'::jsonb;
  v_subtotal bigint := 0;
  v_eligible_subtotal bigint := 0;
  v_discount bigint := 0;
  v_delivery_fee bigint := 0;
  v_total_amount bigint := 0;
  v_discounted_subtotal bigint := 0;
  v_coupon record;
  v_coupon_applied boolean := false;
  v_coupon_customer_usage bigint := 0;
  v_variant_key text;
  v_variant jsonb;
  v_variants jsonb;
  v_snapshot jsonb;
  v_order_item_id uuid;
  v_reservation_id uuid;
  v_whatsapp_number text;
  v_whatsapp_verified boolean;
  v_items_json jsonb := '[]'::jsonb;
  v_response_payload jsonb;
begin
  if p_payment_method in ('RAZORPAY','ONLINE_UPI') then
    raise exception '%', jsonb_build_object('code','PAYMENT_PROVIDER_UNAVAILABLE',
      'message','Razorpay checkout is unavailable.')::text;
  end if;
  if p_payment_method is distinct from 'WHATSAPP_UPI' then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','Unsupported checkout payment method.')::text;
  end if;

  -- A manual order is submitted explicitly. The WhatsApp enquiry link never calls this RPC.
  -- Validate contact configuration before any database write.
  select regexp_replace(coalesce(whatsapp_number, ''), '\D', '', 'g'), is_whatsapp_verified
  into v_whatsapp_number, v_whatsapp_verified from public.site_settings limit 1;
  if not coalesce(v_whatsapp_verified, false) or coalesce(v_whatsapp_number, '') !~ '^[1-9][0-9]{9,14}$'
    or v_whatsapp_number in ('919876543210','910000000000','1234567890','9876543210')
    or v_whatsapp_number like '%000000%' then
    raise exception '%', jsonb_build_object('code','PAYMENT_METHOD_UNAVAILABLE',
      'message','The store WhatsApp payment contact has not been verified.')::text;
  end if;

  -- Claim the idempotency key before taking product locks.
  if nullif(trim(p_key_hash), '') is null or nullif(trim(p_fingerprint), '') is null then
    raise exception '%', jsonb_build_object(
      'code', 'IDEMPOTENCY_KEY_REQUIRED',
      'message', 'A valid Idempotency-Key header is required.'
    )::text;
  end if;

  while v_idem_attempt < 3 loop
    v_idem_attempt := v_idem_attempt + 1;

    insert into public.checkout_idempotency_keys (
      key_hash, fingerprint, status, customer_id, order_id, created_at, expires_at
    )
    values (
      p_key_hash, p_fingerprint, 'PROCESSING', p_customer_id, null,
      pg_catalog.now(), pg_catalog.now() + interval '24 hours'
    )
    on conflict (key_hash) do update
    set
      status = 'PROCESSING',
      expires_at = pg_catalog.now() + interval '24 hours'
    where
      public.checkout_idempotency_keys.key_hash = p_key_hash
      and public.checkout_idempotency_keys.fingerprint = p_fingerprint
      and public.checkout_idempotency_keys.status in ('PENDING', 'FAILED')
    returning status into v_claimed_status;

    if found then
      v_idem_claimed := true;
      exit;
    end if;

    select *
    into v_existing_idem
    from public.checkout_idempotency_keys
    where key_hash = p_key_hash
    for update;

    if not found then
      continue;
    end if;

    if v_existing_idem.fingerprint <> p_fingerprint then
      raise exception '%', jsonb_build_object(
        'code', 'IDEMPOTENCY_KEY_REUSED',
        'message', 'An idempotency key cannot be reused for a different checkout request payload.'
      )::text;
    end if;

    if v_existing_idem.status = 'COMMITTED' then
      return v_existing_idem.response_payload;
    end if;

    if v_existing_idem.status = 'PROCESSING' then
      raise exception '%', jsonb_build_object(
        'code', 'CHECKOUT_IN_PROGRESS',
        'message', 'A checkout request with this idempotency key is already in progress.'
      )::text;
    end if;

    update public.checkout_idempotency_keys
    set
      status = 'PROCESSING',
      expires_at = pg_catalog.now() + interval '24 hours'
    where key_hash = p_key_hash
      and fingerprint = p_fingerprint
      and status in ('PENDING', 'FAILED')
    returning status into v_claimed_status;

    if found then
      v_idem_claimed := true;
      exit;
    end if;
  end loop;

  if not v_idem_claimed then
    raise exception '%', jsonb_build_object(
      'code', 'IDEMPOTENCY_KEY_CLAIM_FAILED',
      'message', 'Unable to claim checkout idempotency key. Please retry.'
    )::text;
  end if;

  -- 2. VALIDATE CUSTOMER & ITEMS INPUT
  if p_customer is null or
     p_customer->>'name' is null or length(trim(p_customer->>'name')) = 0 or
     p_customer->>'email' is null or length(trim(p_customer->>'email')) = 0 or
     p_customer->>'phone' is null or length(trim(p_customer->>'phone')) = 0 then
    raise exception '%', jsonb_build_object(
      'code', 'MISSING_CUSTOMER_INFO',
      'message', 'Customer name, email, and phone are strictly required.'
    )::text;
  end if;

  if jsonb_typeof(p_shipping_address) is distinct from 'object'
    or exists (
      select from unnest(array['addressLine','city','state','postalCode']) as fields(name)
      where nullif(trim(p_shipping_address->>name), '') is null
    ) then
    raise exception '%', jsonb_build_object('code','INCOMPLETE_ADDRESS','message','Complete delivery address is required.')::text;
  end if;

  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception '%', jsonb_build_object('code','EMPTY_ORDER_ITEMS','message','Order items are required.')::text;
  end if;
  if jsonb_array_length(p_items) not between 1 and 20 then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','An order must contain one to twenty lines.')::text;
  end if;

  -- Validate every input line before taking inventory locks.
  if exists (
    select from jsonb_array_elements(p_items) as items(item)
    where jsonb_typeof(item) <> 'object'
      or coalesce(trim(item->>'serialNumber'), '') !~ '^[A-Za-z0-9_-]{1,64}$'
      or coalesce(item->>'quantity', '') !~ '^([1-9]|10)$'
      or (item ? 'variantId' and jsonb_typeof(item->'variantId') <> 'null'
        and (jsonb_typeof(item->'variantId') <> 'string' or length(trim(item->>'variantId')) not between 1 and 128))
  ) then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','Invalid checkout item.')::text;
  end if;

  if exists (
    select from jsonb_array_elements(p_items) as items(item)
    group by upper(trim(item->>'serialNumber'))
    having sum((item->>'quantity')::integer) > 10
  ) then
    raise exception '%', jsonb_build_object('code','INVALID_QUANTITY','message','A product can have at most ten units per order.')::text;
  end if;

  -- Lock by the same product UUID order used by cancellation, expiry and returns.
  for v_product in
    select p.* from public.products p
    where p.serial_number in (
      select upper(trim(item->>'serialNumber')) from jsonb_array_elements(p_items) as items(item)
    )
    order by p.id for update
  loop
    if v_product.status not in ('ACTIVE','AVAILABLE','PUBLISHED') or v_product.stock < 1
      or to_jsonb(v_product)->>'deleted_at' is not null then
      raise exception '%', jsonb_build_object('code','OUT_OF_STOCK','message','A requested product is unavailable.')::text;
    end if;
    v_product_map := v_product_map || jsonb_build_object(v_product.serial_number, to_jsonb(v_product));
  end loop;

  for v_item in select item from jsonb_array_elements(p_items) as items(item) loop
    v_serial := upper(trim(v_item.item->>'serialNumber'));
    v_qty := (v_item.item->>'quantity')::integer;
    v_item_size := nullif(trim(v_item.item->>'size'), '');
    v_variant_key := nullif(trim(v_item.item->>'variantId'), '');
    v_snapshot := v_product_map->v_serial;
    if v_snapshot is null then
      raise exception '%', jsonb_build_object('code','PRODUCT_NOT_ORDERABLE','message','A requested product could not be found.')::text;
    end if;
    v_variants := coalesce(nullif(v_snapshot->'variants', 'null'), '[]');
    if v_variants <> '[]' then
      select item into v_variant from jsonb_array_elements(v_variants) as variants(item)
      where item->>'id' = v_variant_key;
      if not found then
        raise exception '%', jsonb_build_object('code','INVALID_VARIANT','message','Select a valid variant for the requested product.')::text;
      end if;
      v_item_size := coalesce(nullif(v_variant->>'size',''), nullif(v_variant->>'label',''));
    elsif v_variant_key is not null then
      -- Catalog readers synthesize UI option IDs for products with only a sizes array.
      if not exists (
        select from jsonb_array_elements_text(
          case when jsonb_array_length(coalesce(nullif(v_snapshot->'sizes', 'null'), '[]')) > 0
            then v_snapshot->'sizes' else '["One Size"]'::jsonb end
        ) with ordinality as sizes(size, ordinal)
        where v_variant_key = v_serial || '-' || (ordinal - 1) || '-' || regexp_replace(lower(size), '[^a-z0-9]', '-', 'g')
          and (v_item_size is null or v_item_size = size)
      ) then
        raise exception '%', jsonb_build_object('code','INVALID_VARIANT','message','The requested variant does not belong to this product.')::text;
      end if;
      v_variant_key := null;
    end if;

    v_subtotal := v_subtotal + ((v_snapshot->>'price')::bigint * v_qty);
    v_items_json := v_items_json || jsonb_build_object(
      'productId', v_snapshot->>'id',
      'serialNumber', v_serial,
      'variantId', v_variant_key,
      'name', v_snapshot->>'name',
      'price', (v_snapshot->>'price')::bigint,
      'quantity', v_qty,
      'size', coalesce(v_item_size, 'One Size'),
      'image', coalesce(v_snapshot->'images'->>0, '')
    );
  end loop;

  -- 5. COUPON VALIDATION (CUSTOMER RESTRICTION, SCHEDULE, LIMITS, APPLICABILITY) & DISCOUNT CALCULATION
  if p_promo_code is not null and trim(p_promo_code) != '' then
    select *
    into v_coupon
    from public.coupons
    where code = upper(trim(p_promo_code))
    for update;

    if not found then
      raise exception '%', jsonb_build_object(
        'code', 'INVALID_COUPON',
        'message', 'Coupon code "' || p_promo_code || '" does not exist.'
      )::text;
    end if;

    if v_coupon.is_active is not true then
      raise exception '%', jsonb_build_object(
        'code', 'COUPON_INACTIVE',
        'message', 'Coupon "' || v_coupon.code || '" is inactive.'
      )::text;
    end if;

    if to_jsonb(v_coupon)->>'assigned_customer_id' is not null then
      if p_customer_id is distinct from (to_jsonb(v_coupon)->>'assigned_customer_id')::uuid then
        raise exception '%', jsonb_build_object(
          'code', 'COUPON_NOT_ELIGIBLE',
          'message', 'Coupon "' || v_coupon.code || '" is restricted to a specific customer account.'
        )::text;
      end if;
    end if;

    if nullif(trim(to_jsonb(v_coupon)->>'assigned_customer_email'), '') is not null then
      if lower(trim(p_customer->>'email')) <> lower(trim(to_jsonb(v_coupon)->>'assigned_customer_email')) then
        raise exception '%', jsonb_build_object(
          'code', 'COUPON_NOT_ELIGIBLE',
          'message', 'Coupon "' || v_coupon.code || '" is restricted to a specific customer account.'
        )::text;
      end if;
    end if;

    if v_coupon.starts_at is not null and v_coupon.starts_at > pg_catalog.now() then
      raise exception '%', jsonb_build_object(
        'code', 'COUPON_NOT_ACTIVE',
        'message', 'Coupon "' || v_coupon.code || '" is not yet active.'
      )::text;
    end if;

    if v_coupon.ends_at is not null and v_coupon.ends_at < pg_catalog.now() then
      raise exception '%', jsonb_build_object(
        'code', 'COUPON_EXPIRED',
        'message', 'Coupon "' || v_coupon.code || '" has expired.'
      )::text;
    end if;

    if v_coupon.usage_limit is not null and v_coupon.usage_count >= v_coupon.usage_limit then
      raise exception '%', jsonb_build_object(
        'code', 'COUPON_MAX_USES_REACHED',
        'message', 'Coupon "' || v_coupon.code || '" has reached its maximum global usage limit.'
      )::text;
    end if;

    if to_jsonb(v_coupon)->>'per_customer_limit' is not null then
      select count(*)
      into v_coupon_customer_usage
      from public.orders as prior_order
      where upper(trim(prior_order.promo_code)) = upper(trim(v_coupon.code))
        and prior_order.status <> 'CANCELLED'
        and (
          (p_customer_id is not null and prior_order.customer_id = p_customer_id)
          or lower(trim(prior_order.customer_email)) = lower(trim(p_customer->>'email'))
        );

      if v_coupon_customer_usage >= (to_jsonb(v_coupon)->>'per_customer_limit')::integer then
        raise exception '%', jsonb_build_object(
          'code', 'COUPON_CUSTOMER_LIMIT_REACHED',
          'message', 'Coupon "' || v_coupon.code || '" has reached its per-customer usage limit.'
        )::text;
      end if;
    end if;

    if v_coupon.min_order_paise is not null and v_subtotal < v_coupon.min_order_paise then
      raise exception '%', jsonb_build_object(
        'code', 'COUPON_MIN_ORDER_UNMET',
        'message', 'Coupon "' || v_coupon.code || '" requires a minimum order subtotal of â‚¹' || (v_coupon.min_order_paise / 100)::text || '.'
      )::text;
    end if;

    v_eligible_subtotal := v_subtotal;
    if to_jsonb(v_coupon)->>'applies_to' = 'SPECIFIC_PRODUCTS' then
      if coalesce(jsonb_array_length(nullif(to_jsonb(v_coupon)->'applicable_product_ids','null')), 0) = 0 then
        raise exception '%', jsonb_build_object(
          'code', 'COUPON_NOT_APPLICABLE',
          'message', 'Coupon "' || v_coupon.code || '" has no eligible products configured.'
        )::text;
      end if;

      select coalesce(sum(((elem->>'price')::bigint) * ((elem->>'quantity')::integer)), 0)
      into v_eligible_subtotal
      from pg_catalog.jsonb_array_elements(v_items_json) as elem
      where (to_jsonb(v_coupon)->'applicable_product_ids') ? (elem->>'productId');

      if v_eligible_subtotal <= 0 then
        raise exception '%', jsonb_build_object(
          'code', 'COUPON_NOT_APPLICABLE',
          'message', 'Coupon "' || v_coupon.code || '" does not apply to the items in your bag.'
        )::text;
      end if;
    elsif coalesce(to_jsonb(v_coupon)->>'applies_to', 'ALL') <> 'ALL' then
      raise exception '%', jsonb_build_object(
        'code', 'COUPON_UNSUPPORTED_SCOPE',
        'message', 'Coupon "' || v_coupon.code || '" uses an unsupported applicability scope.'
      )::text;
    end if;

    if v_coupon.discount_type = 'PERCENTAGE' then
      -- Match couponService.validateCoupon integer truncation division
      v_discount := (v_eligible_subtotal * v_coupon.discount_value) / 100;
      if v_coupon.max_discount_paise is not null and v_discount > v_coupon.max_discount_paise then
        v_discount := v_coupon.max_discount_paise;
      end if;
    elsif v_coupon.discount_type in ('FLAT', 'FIXED') then
      v_discount := v_coupon.discount_value;
    else
      raise exception '%', jsonb_build_object(
        'code', 'UNSUPPORTED_COUPON_TYPE',
        'message', 'Discount type ' || v_coupon.discount_type || ' is not supported.'
      )::text;
    end if;

    if v_discount > v_eligible_subtotal then
      v_discount := v_eligible_subtotal;
    end if;
    if v_discount > v_subtotal then
      v_discount := v_subtotal;
    end if;

    update public.coupons
    set usage_count = usage_count + 1
    where code = v_coupon.code;

    v_coupon_applied := true;
  end if;

  -- 6. SHIPPING & FINAL TOTALS
  v_discounted_subtotal := v_subtotal - v_discount;
  v_delivery_fee := public.calculate_storefront_delivery_fee(
    v_discounted_subtotal,
    pg_catalog.jsonb_array_length(p_items)
  );
  v_total_amount := v_discounted_subtotal + v_delivery_fee;

  -- 7. INSERT ORDER WITH RETRY LOOP ON COLLISION
  v_attempt := 0;
  while v_attempt < 5 loop
    v_attempt := v_attempt + 1;

    if p_order_number is not null and trim(p_order_number) != '' and v_attempt = 1 then
      v_order_number := upper(trim(p_order_number));
    else
      v_order_number := 'ORD-' || to_char(pg_catalog.now(), 'YYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    end if;

    begin
      insert into public.orders (
        order_number, customer_id, customer_name, customer_email, customer_phone,
        total_amount, subtotal, discount_amount, shipping_amount, status, payment_status,
        payment_method, shipping_address, promo_code, notes,
        guest_access_token_hash, guest_access_expires_at, created_at, updated_at
      )
      values (
        v_order_number, p_customer_id, trim(p_customer->>'name'), lower(trim(p_customer->>'email')),
        trim(p_customer->>'phone'), v_total_amount, v_subtotal, v_discount, v_delivery_fee,
        'PENDING', 'PENDING', p_payment_method, p_shipping_address,
        case when p_promo_code is not null and trim(p_promo_code) != '' then upper(trim(p_promo_code)) else null end,
        p_notes, p_guest_access_token_hash, p_guest_access_expires_at, pg_catalog.now(), pg_catalog.now()
      )
      returning id, created_at into v_order_id, v_created_at;

      v_order_inserted := true;
      exit;
    exception when unique_violation then
      get stacked diagnostics v_constraint_name = constraint_name;
      if v_attempt >= 5 then
        raise exception '%', jsonb_build_object(
          'code', 'ORDER_NUMBER_COLLISION',
          'message', 'Failed to allocate unique order number after multiple attempts.'
        )::text;
      end if;
    end;
  end loop;

  -- Stock, order lines, and linked ledger entries all commit together.
  for v_item in select value from jsonb_array_elements(v_items_json) loop
    insert into public.order_items (order_id, product_id, serial_number, name, price, quantity, size, image_url)
    values (
      v_order_id, (v_item.value->>'productId')::uuid, v_item.value->>'serialNumber',
      v_item.value->>'name', (v_item.value->>'price')::bigint,
      (v_item.value->>'quantity')::integer, v_item.value->>'size', v_item.value->>'image'
    ) returning id into v_order_item_id;

    insert into public.inventory_reservations (order_id, order_item_id, product_id, variant_key, quantity)
    values (v_order_id, v_order_item_id, (v_item.value->>'productId')::uuid,
      v_item.value->>'variantId', (v_item.value->>'quantity')::integer)
    returning id into v_reservation_id;

    perform public.inventory_apply_order_movement(v_reservation_id, -(v_item.value->>'quantity')::integer,
      'RESERVE', 'reserve:' || v_reservation_id, 'Checkout reservation', p_customer_id::text);
  end loop;

  -- 8b. RECORD COUPON REDEMPTION AUDIT ENTRY
  if v_coupon_applied and to_regclass('public.coupon_redemptions') is not null then
    insert into public.coupon_redemptions (
      coupon_id, coupon_code, order_id, order_number,
      customer_id, customer_email, customer_name,
      discount_paise, order_total_paise, redeemed_at
    )
    values (
      v_coupon.id, v_coupon.code, v_order_id, v_order_number,
      p_customer_id, lower(trim(p_customer->>'email')), trim(p_customer->>'name'),
      v_discount::integer, v_total_amount::integer, pg_catalog.now()
    )
    on conflict (order_id, upper(coupon_code)) do nothing;
  end if;

  -- 9. ASSEMBLE RESPONSE & COMMIT IDEMPOTENCY
  v_response_payload := pg_catalog.jsonb_build_object(
    'id', v_order_id,
    'orderId', v_order_id,
    'customerId', p_customer_id,
    'customer', jsonb_build_object('name', trim(p_customer->>'name'),
      'email', lower(trim(p_customer->>'email')), 'phone', trim(p_customer->>'phone')),
    'shippingAddress', p_shipping_address,
    'orderNumber', v_order_number,
    'items', v_items_json,
    'subtotal', v_subtotal,
    'discount', v_discount,
    'deliveryFee', v_delivery_fee,
    'totalAmount', v_total_amount,
    'status', 'PENDING',
    'paymentMethod', p_payment_method,
    'paymentStatus', 'PENDING',
    'promoCode', case when p_promo_code is not null and trim(p_promo_code) != '' then upper(trim(p_promo_code)) else null end,
    'notes', p_notes,
    'createdAt', v_created_at
  );

  update public.checkout_idempotency_keys
  set
    status = 'COMMITTED',
    order_id = v_order_id,
    response_payload = v_response_payload,
    expires_at = pg_catalog.now() + interval '7 days'
  where key_hash = p_key_hash;

  return v_response_payload;
end;
$$;

revoke all on function public.inventory_process_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)
  from public, anon, authenticated, service_role;

create or replace function public.process_storefront_checkout(
  p_key_hash text, p_fingerprint text, p_customer_id uuid, p_customer jsonb,
  p_shipping_address jsonb, p_items jsonb, p_payment_method text,
  p_promo_code text default null, p_notes text default null, p_guest_access_token_hash text default null,
  p_guest_access_expires_at timestamptz default null, p_order_number text default null
)
returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  if p_payment_method = 'WHATSAPP_UPI' then
    raise exception '%', jsonb_build_object('code','PAYMENT_METHOD_UNAVAILABLE',
      'message','WhatsApp is available for enquiries only.')::text;
  end if;
  raise exception '%', jsonb_build_object('code','PAYMENT_PROVIDER_UNAVAILABLE',
    'message','Online checkout is unavailable.')::text;
end;
$$;
revoke all on function public.process_storefront_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)
  from public, anon, authenticated;
grant execute on function public.process_storefront_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text) to service_role;

-- Validate every order line and its original debit before restoring any stock.
-- The callers hold the order lock, serializing cancellation, payment and fulfillment.
create or replace function public.inventory_release_order(p_order_id uuid, p_reason text, p_actor_id text)
returns integer language plpgsql set search_path = '' as $$
declare
  v_line public.inventory_reservations%rowtype;
  v_total integer := 0;
begin
  if not exists (select from public.order_items where order_id = p_order_id)
    or exists (
      select from public.order_items i
      left join public.inventory_reservations r on r.order_item_id = i.id
      where i.order_id = p_order_id and (
        r.id is null or r.order_id <> i.order_id or r.product_id is distinct from i.product_id
        or r.quantity <> i.quantity or r.status <> 'HELD' or r.released_at is not null
        or not exists (
          select from public.inventory_movements m where m.reservation_id = r.id
            and m.order_id = r.order_id and m.product_id = r.product_id
            and m.variant_key is not distinct from r.variant_key
            and m.movement_type in ('RESERVE','SALE') and m.quantity_delta = -r.quantity
        )
        or exists (
          select from public.inventory_movements m where m.reservation_id = r.id
            and m.movement_type in ('RELEASE','RETURN')
        )
      )
    ) or exists (
      select from public.inventory_reservations r
      join public.order_items i on i.id = r.order_item_id
      where r.order_id = p_order_id and i.order_id <> p_order_id
    ) then
    return null;
  end if;

  perform 1 from public.products p
  where exists (select from public.inventory_reservations r where r.order_id = p_order_id and r.product_id = p.id)
  order by p.id for update;

  if exists (
    select from public.inventory_reservations r join public.products p on p.id = r.product_id
    where r.order_id = p_order_id
      and case when r.variant_key is null then coalesce(p.variants, '[]') <> '[]'
        else not exists (
          select from public.inventory_variant_stock(p.variants) v where v.variant_key = r.variant_key
        ) end
  ) then
    return null;
  end if;

  for v_line in
    select * from public.inventory_reservations where order_id = p_order_id order by product_id, id
  loop
    perform public.inventory_apply_order_movement(v_line.id, v_line.quantity, 'RELEASE',
      'release:' || v_line.id, p_reason, p_actor_id);
    update public.inventory_reservations
    set status = 'RELEASED', released_at = now(), updated_at = now()
    where id = v_line.id;
    v_total := v_total + v_line.quantity;
  end loop;
  return v_total;
end;
$$;
revoke all on function public.inventory_release_order(uuid,text,text) from public, anon, authenticated, service_role;

create or replace function public.inventory_has_shipped(p_order_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select from public.fulfillments where order_id = p_order_id
      and (shipped_at is not null or delivered_at is not null or status in ('SHIPPED','OUT_FOR_DELIVERY','DELIVERED','RETURNED'))
  );
$$;
revoke all on function public.inventory_has_shipped(uuid) from public, anon, authenticated, service_role;

create or replace function public.inventory_has_unsettled_payment(p_order_id uuid, p_include_capture boolean)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select from public.payment_records p where p.order_id = p_order_id
      and (p.status in ('AUTHORIZED','CREATED') or (p_include_capture and p.status = 'CAPTURED')
        or coalesce((to_jsonb(p)->>'is_unresolved')::boolean, false))
  );
$$;
revoke all on function public.inventory_has_unsettled_payment(uuid,boolean) from public, anon, authenticated, service_role;

-- Fulfillment writers and cancellation serialize on the same order row even
-- when tracking evidence is recorded before the order status changes.
create or replace function public.inventory_guard_fulfillment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
begin
  if new.shipped_at is not null or new.delivered_at is not null
    or new.status in ('SHIPPED','OUT_FOR_DELIVERY','DELIVERED','RETURNED') then
    select status into strict v_status from public.orders where id = new.order_id for update;
    if v_status = 'CANCELLED' then
      raise exception 'A cancelled order cannot be shipped' using errcode = '23514';
    end if;
    update public.inventory_reservations set status = 'CONSUMED', updated_at = now()
    where order_id = new.order_id and status = 'HELD';
  end if;
  return new;
end;
$$;
revoke all on function public.inventory_guard_fulfillment() from public, anon, authenticated, service_role;
drop trigger if exists circleup_inventory_guard_fulfillment on public.fulfillments;
create trigger circleup_inventory_guard_fulfillment
  before insert or update of status, shipped_at, delivered_at on public.fulfillments
  for each row execute function public.inventory_guard_fulfillment();

-- Protect direct status writes as well as RPCs. A cancellation must own an
-- already-recorded release for each line, and must never follow shipment.
create or replace function public.inventory_guard_order_status()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is not distinct from old.status then return new; end if;

  if new.status = 'CANCELLED' then
    if old.status not in ('PENDING','CONFIRMED','PROCESSING','PACKED')
      or public.inventory_has_shipped(old.id)
      or new.payment_status is distinct from old.payment_status
      or not exists (select from public.order_items where order_id = old.id)
      or exists (
        select from public.order_items i
        where i.order_id = old.id and not exists (
          select from public.inventory_reservations r join public.inventory_movements m on m.reservation_id = r.id
          where r.order_item_id = i.id and r.order_id = i.order_id and r.product_id = i.product_id
            and r.quantity = i.quantity and r.status = 'RELEASED' and r.released_at is not null
            and m.order_id = r.order_id and m.product_id = r.product_id
            and m.variant_key is not distinct from r.variant_key
            and m.movement_type = 'RELEASE' and m.quantity_delta = r.quantity
        )
      ) then
      raise exception '%', jsonb_build_object('code','CANCELLATION_REAUTH_REQUIRED',
        'message','Use the authorized cancellation workflow or return review for shipped orders.')::text;
    end if;
  elsif new.status in ('SHIPPED','OUT_FOR_DELIVERY','DELIVERED') then
    if old.status in ('CANCELLED','RETURNED','REFUNDED') then
      raise exception 'A terminal order cannot be shipped' using errcode = '23514';
    end if;
    update public.inventory_reservations set status = 'CONSUMED', updated_at = now()
    where order_id = new.id and status = 'HELD';
  end if;
  return new;
end;
$$;
revoke all on function public.inventory_guard_order_status() from public, anon, authenticated, service_role;
drop trigger if exists circleup_inventory_guard_order_status on public.orders;
create trigger circleup_inventory_guard_order_status before update of status on public.orders
  for each row execute function public.inventory_guard_order_status();

create or replace function public.admin_release_expired_reservations(p_expiry_hours integer default 24)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_hours integer := coalesce(p_expiry_hours, 24);
  v_order_ids uuid[];
  v_order_id uuid;
  v_restored integer;
  v_restored_total integer := 0;
  v_expired integer := 0;
  v_review integer := 0;
begin
  if v_hours not between 1 and 720 then raise exception 'Invalid reservation expiry window' using errcode = '22023'; end if;

  select count(*) into v_review from public.orders o
  where o.status = 'PENDING' and o.payment_status = 'PENDING'
    and o.razorpay_order_id is null and o.razorpay_payment_id is null
    and o.payment_method in ('WHATSAPP_UPI','WHATSAPP_BANK_TRANSFER')
    and not o.is_payment_unresolved and o.amount_paid_paise = 0
    and coalesce(o.is_reservation_held, false) is false
    and o.created_at < now() - make_interval(hours => v_hours)
    and not public.inventory_has_shipped(o.id)
    and not public.inventory_has_unsettled_payment(o.id, true)
    and not exists (select from public.inventory_reservations r where r.order_id = o.id and r.status = 'HELD');

  select array(
    select o.id from public.orders o
    where o.status = 'PENDING' and o.payment_status = 'PENDING'
      and o.razorpay_order_id is null and o.razorpay_payment_id is null
      and o.payment_method in ('WHATSAPP_UPI','WHATSAPP_BANK_TRANSFER')
      and not o.is_payment_unresolved and o.amount_paid_paise = 0
      and coalesce(o.is_reservation_held, false) is false
      and not public.inventory_has_shipped(o.id)
      and not public.inventory_has_unsettled_payment(o.id, true)
      and exists (
        select from public.inventory_reservations r where r.order_id = o.id and r.status = 'HELD'
      )
      and not exists (
        select from public.inventory_reservations r where r.order_id = o.id
          and coalesce(r.expires_at, r.created_at + make_interval(hours => v_hours)) > now()
      )
    order by o.id for update skip locked
  ) into v_order_ids;

  -- Lock the union in UUID order before releasing a batch of orders.
  perform 1 from public.products p
  where exists (
    select from public.inventory_reservations r where r.order_id = any(v_order_ids) and r.product_id = p.id
  ) order by p.id for update;

  foreach v_order_id in array v_order_ids loop
    if public.inventory_has_shipped(v_order_id) or public.inventory_has_unsettled_payment(v_order_id, true) then
      continue;
    end if;
    v_restored := public.inventory_release_order(v_order_id, 'Unpaid reservation expired', null);
    if v_restored is null then
      v_review := v_review + 1;
      continue;
    end if;
    update public.orders set status = 'CANCELLED',
      notes = concat_ws(' | ', nullif(notes, ''), '[EXPIRED_UNPAID_MANUAL_RESERVATION]'), updated_at = now()
    where id = v_order_id;
    v_expired := v_expired + 1;
    v_restored_total := v_restored_total + v_restored;
  end loop;
  return jsonb_build_object('expiredOrdersCount', v_expired, 'restoredItemsCount', v_restored_total,
    'inventoryReviewCount', v_review, 'expiryHours', v_hours);
end;
$$;

create or replace function public.expire_stale_stock_reservations(p_expiry_hours integer default 24)
returns jsonb language sql security definer set search_path = '' as $$
  select public.admin_release_expired_reservations(p_expiry_hours);
$$;

-- This entry point belongs to the disabled Razorpay checkout. It must never
-- release a legacy online order while a provider payment may still settle.
create or replace function public.storefront_cancel_pending_order(
  p_order_number text, p_reason text default 'Checkout dismissed or payment failed'
)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  raise exception '%', jsonb_build_object('code','ONLINE_RESERVATION_RELEASE_DISABLED',
    'message','Use the authorized payment review workflow for pending online orders.')::text;
end;
$$;

-- An explicit hold requires owner authorization and a settled unpaid state.
create or replace function public.admin_authorize_reservation_release(
  p_order_ref text, p_actor_id text, p_reason text, p_cancellation_proof jsonb default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_order public.orders%rowtype;
  v_actor_email text;
  v_actor_id uuid;
  v_restored integer;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  if coalesce(length(trim(p_reason)), 0) not between 10 and 1000
    or nullif(trim(p_order_ref), '') is null then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','A detailed release reason is required.')::text;
  end if;
  begin
    v_actor_id := nullif(trim(p_actor_id), '')::uuid;
  exception when invalid_text_representation then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','A valid owner ID is required.')::text;
  end;
  select email into v_actor_email from public.admin_users where id = v_actor_id and role = 'owner' and is_active for share;
  if not found then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','An active Owner is required.')::text;
  end if;
  select * into v_order from public.orders
  where id::text = lower(trim(p_order_ref)) or order_number = upper(trim(p_order_ref)) for update;
  if not found then
    raise exception '%', jsonb_build_object('code','ORDER_NOT_FOUND','message','Order was not found.')::text;
  end if;
  if v_order.status = 'CANCELLED' and not coalesce(v_order.is_reservation_held, false) then
    return jsonb_build_object('status','ALREADY_CANCELLED','orderNumber',v_order.order_number,'restoredItemsCount',0);
  end if;
  if v_order.status not in ('PENDING','CONFIRMED','PROCESSING','PACKED') or public.inventory_has_shipped(v_order.id) then
    raise exception '%', jsonb_build_object('code','ORDER_CONFLICT','message','Use the return workflow for shipped orders.')::text;
  end if;
  if v_order.razorpay_order_id is not null or v_order.razorpay_payment_id is not null
    or v_order.payment_method in ('RAZORPAY','ONLINE_UPI') then
    raise exception '%', jsonb_build_object('code','ONLINE_RESERVATION_RELEASE_DISABLED','message','Review the online payment before releasing inventory.')::text;
  end if;
  if v_order.payment_status not in ('PENDING','FAILED') or v_order.is_payment_unresolved
    or v_order.amount_paid_paise > 0 or public.inventory_has_unsettled_payment(v_order.id, true) then
    raise exception '%', jsonb_build_object('code','PAYMENT_STATE_NOT_TERMINAL','message','Reconcile payment before releasing this hold.')::text;
  end if;
  v_restored := public.inventory_release_order(v_order.id, trim(p_reason), v_actor_id::text);
  if v_restored is null then
    raise exception '%', jsonb_build_object('code','ORDER_INVENTORY_UNAVAILABLE','message','Review the reservation evidence manually.')::text;
  end if;
  update public.orders set status = 'CANCELLED', is_reservation_held = false, reservation_held_reason = null,
    notes = concat_ws(' | ', nullif(notes, ''), '[MANUAL_RESERVATION_RELEASE]'), updated_at = now()
  where id = v_order.id;
  insert into public.activity_audit_logs
    (actor_id,actor_email,actor_role,table_name,record_id,action,before_state,after_state)
  values (v_actor_id::text,v_actor_email,'owner','orders',v_order.id::text,'ORDER_STATUS_UPDATE',
    jsonb_build_object('status',v_order.status,'paymentStatus',v_order.payment_status),
    jsonb_build_object('orderNumber',v_order.order_number,'status','CANCELLED',
      'releaseAction','MANUAL_RESERVATION_RELEASE','reason',trim(p_reason),'restoredItemsCount',v_restored));
  return jsonb_build_object('status','RELEASED','orderNumber',v_order.order_number,'restoredItemsCount',v_restored);
end;
$$;

-- Keep both scheduled RPC names unavailable to the application and cron HTTP
-- routes. The installer can still rehearse the release transaction locally.
revoke all on function public.admin_release_expired_reservations(integer),
  public.expire_stale_stock_reservations(integer), public.storefront_cancel_pending_order(text,text)
  from public, anon, authenticated, service_role;
revoke all on function public.admin_authorize_reservation_release(text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.admin_authorize_reservation_release(text,text,text,jsonb) to service_role;

-- Legacy admin cancellation overload and pre-Stage 4B status function can
-- contain stock writes based only on order lines. Keep them private.
do $$
declare
  v_signature text;
begin
  foreach v_signature in array array[
    'public.admin_cancel_order(text,text,text,text)',
    'public.admin_update_order_status_before_stage4b(text,text,text,text,text,text,text)',
    'public.storefront_verify_razorpay_payment(text,text,text,text)',
    'public.admin_process_order_refund(text,bigint,text,text,text,text,text,text,text)'
  ] loop
    if to_regprocedure(v_signature) is not null then
      execute format('revoke all on function %s from public, anon, authenticated, service_role', v_signature);
    end if;
  end loop;
end;
$$;


create or replace function public.admin_cancel_order(
  p_order_ref text, p_reason text, p_actor_id uuid, p_ip_address text default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_order public.orders%rowtype;
  v_actor_email text;
  v_old_status text;
  v_outcome text;
  v_refund_required boolean;
  v_has_capture boolean;
  v_items jsonb;
  v_restored integer;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  select email into v_actor_email from public.admin_users
  where id = p_actor_id and role = 'owner' and is_active for share;
  if not found then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','An active Owner is required.')::text;
  end if;
  if p_order_ref is null or coalesce(length(trim(p_reason)),0) not between 1 and 1000 then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','A cancellation reason is required.')::text;
  end if;
  select * into v_order from public.orders
  where id::text = lower(trim(p_order_ref)) or order_number = upper(trim(p_order_ref)) for update;
  if not found then raise exception '%', jsonb_build_object('code','ORDER_NOT_FOUND','message','Order was not found.')::text; end if;

  v_old_status := v_order.status;
  select exists (
    select from public.payment_records where order_id = v_order.id and status = 'CAPTURED'
  ) into v_has_capture;
  v_refund_required := v_order.payment_status in ('PAID','PARTIALLY_REFUNDED')
    or (v_order.payment_status <> 'REFUNDED' and (v_has_capture or v_order.amount_paid_paise > 0));
  if v_old_status = 'CANCELLED' then
    v_outcome := 'CANCELLED';
  elsif v_old_status in ('RETURNED','REFUNDED') then
    raise exception '%', jsonb_build_object('code','ORDER_CONFLICT','message','This order has reached a terminal state.')::text;
  elsif v_old_status in ('SHIPPED','OUT_FOR_DELIVERY','DELIVERED','RETURN_REQUESTED') or public.inventory_has_shipped(v_order.id) then
    v_outcome := 'RETURN_REVIEW';
  elsif v_old_status not in ('PENDING','CONFIRMED','PROCESSING','PACKED') then
    raise exception '%', jsonb_build_object('code','ORDER_CONFLICT','message','This order has reached a terminal state.')::text;
  elsif (to_jsonb(v_order)->>'is_reservation_held')::boolean is true
    or v_order.is_payment_unresolved
    or v_order.razorpay_order_id is not null or v_order.razorpay_payment_id is not null
    or v_order.payment_method in ('RAZORPAY','ONLINE_UPI')
    or public.inventory_has_unsettled_payment(v_order.id, false)
    or ((v_has_capture or v_order.amount_paid_paise > 0) and v_order.payment_status in ('PENDING','FAILED')) then
    v_outcome := 'PAYMENT_REVIEW';
  else
    v_restored := public.inventory_release_order(v_order.id, trim(p_reason), p_actor_id::text);
    if v_restored is null then
      v_outcome := 'INVENTORY_REVIEW';
    else
      update public.orders set status = 'CANCELLED', updated_at = now()
      where id = v_order.id returning * into v_order;
      v_outcome := 'CANCELLED';
    end if;
  end if;

  if v_old_status <> 'CANCELLED' and not exists (
    select from public.activity_audit_logs where table_name = 'Order' and record_id = v_order.id::text
      and action = 'ORDER_STATUS_UPDATE' and after_state->>'cancellationOutcome' = v_outcome
      and after_state->>'status' = v_order.status and after_state->>'paymentStatus' = v_order.payment_status
  ) then
    insert into public.activity_audit_logs
      (actor_id,actor_email,actor_role,table_name,record_id,action,ip_address,before_state,after_state)
    values (p_actor_id::text,v_actor_email,'owner','Order',v_order.id::text,'ORDER_STATUS_UPDATE',p_ip_address,
      jsonb_build_object('status',v_old_status,'paymentStatus',v_order.payment_status),
      jsonb_build_object('orderNumber',v_order.order_number,'status',v_order.status,
        'paymentStatus',v_order.payment_status,'refundRequired',v_refund_required,
        'refundStatus',case when v_refund_required then 'RECONCILIATION_REQUIRED'
          when v_order.payment_status = 'REFUNDED' then 'PREVIOUSLY_REFUNDED'
          when v_order.payment_status in ('PENDING','FAILED') and v_outcome = 'CANCELLED' then 'NOT_REQUIRED'
          else 'PAYMENT_EVIDENCE_UNRECONCILED' end,
        'cancellationOutcome',v_outcome,'reason',trim(p_reason),'restoredItemsCount',coalesce(v_restored,0)));
  end if;
  select coalesce(jsonb_agg(to_jsonb(oi) order by oi.id),'[]') into v_items
    from public.order_items oi where oi.order_id = v_order.id;
  return jsonb_build_object('outcome',v_outcome,'refund_required',v_refund_required,
    'order',to_jsonb(v_order),'order_items',v_items,'restored_items_count',coalesce(v_restored,0));
end;
$$;

revoke all on function public.admin_cancel_order(text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.admin_cancel_order(text,text,uuid,text) to service_role;

do $$
begin
  if to_regprocedure('public.admin_update_order_status_before_inventory(text,text,text,text,text,text,text)') is null then
    alter function public.admin_update_order_status(text,text,text,text,text,text,text)
      rename to admin_update_order_status_before_inventory;
  end if;
end;
$$;
revoke all on function public.admin_update_order_status_before_inventory(text,text,text,text,text,text,text)
  from public, anon, authenticated, service_role;
create or replace function public.admin_update_order_status(
  p_order_ref text, p_new_status text, p_actor_id text, p_actor_email text, p_actor_role text,
  p_ip_address text default null, p_user_agent text default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  if upper(trim(p_new_status)) in ('CANCELLED','RETURNED','REFUNDED') then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','Use the authorized cancellation, return, or refund review workflow.')::text;
  end if;
  return public.admin_update_order_status_before_inventory(
    p_order_ref,p_new_status,p_actor_id,p_actor_email,p_actor_role,p_ip_address,p_user_agent);
end;
$$;

revoke all on function public.admin_update_order_status(text,text,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.admin_update_order_status(text,text,text,text,text,text,text) to service_role;

create or replace function public.admin_record_physical_return_inspection(
  p_order_ref text,
  p_items jsonb, -- Mandatory: [{"orderItemId": "uuid", "quantity": 1, "routingAction": "RESTOCK"}]
  p_tracking_number text,
  p_inspection_status text,
  p_inspection_notes text,
  p_idempotency_key text,
  p_fingerprint text,
  p_actor_id text,
  p_actor_email text,
  p_actor_role text,
  p_ip_address text default null,
  p_user_agent text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_existing_return public.order_returns%rowtype;
  v_return public.order_returns%rowtype;
  v_elem jsonb;
  v_order_item public.order_items%rowtype;
  v_reservation public.inventory_reservations%rowtype;
  v_qty integer;
  v_action text;
  v_returnable integer;
  v_restocked boolean;
  v_return_items jsonb;
  v_derived_role text;
begin
  -- Prevent hanging transactions
  set local lock_timeout = '5s';

  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception '%', jsonb_build_object('code', 'FORBIDDEN', 'message', 'Operation not authorized.')::text using errcode = '42501';
  end if;
  if p_actor_id is null or length(trim(p_actor_id)) = 0 then
    raise exception '%', jsonb_build_object('code', 'VALIDATION_ERROR', 'message', 'Actor ID is required.')::text using errcode = '22023';
  end if;

  -- Authoritatively derive role from admin_users (TASK 4: Do NOT trust caller-supplied p_actor_role)
  select role into v_derived_role
  from public.admin_users
  where id::text = trim(p_actor_id)
    and is_active = true;

  if v_derived_role is null or v_derived_role not in ('admin', 'owner', 'staff') then
    raise exception '%', jsonb_build_object(
      'code', 'FORBIDDEN',
      'message', 'Only active curators or owners may record physical return inspections.'
    )::text using errcode = '42501';
  end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) < 10 then
    raise exception '%', jsonb_build_object('code', 'VALIDATION_ERROR', 'message', 'A valid return idempotency key (>= 10 chars) is required.')::text using errcode = '22023';
  end if;
  if p_fingerprint is null or length(trim(p_fingerprint)) < 10 then
    raise exception '%', jsonb_build_object('code', 'VALIDATION_ERROR', 'message', 'A valid canonical request fingerprint is required.')::text using errcode = '22023';
  end if;

  -- FAIL-CLOSED VALIDATION 1: Inspection status must be strictly PASSED or FAILED
  if p_inspection_status is null or upper(trim(p_inspection_status)) not in ('PASSED', 'FAILED') then
    raise exception '%', jsonb_build_object('code', 'VALIDATION_ERROR', 'message', 'Inspection status is required and must be strictly "PASSED" or "FAILED".')::text using errcode = '22023';
  end if;

  -- FAIL-CLOSED VALIDATION 2: Items cannot be null, empty, or duplicate
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception '%', jsonb_build_object('code', 'EXPLICIT_ITEMS_REQUIRED', 'message', 'Explicit item IDs and return quantities are mandatory for return inspection.')::text using errcode = '22023';
  end if;

  if exists (
    select (elem ->> 'orderItemId')::uuid
    from jsonb_array_elements(p_items) as elem
    group by (elem ->> 'orderItemId')::uuid
    having count(*) > 1
  ) then
    raise exception '%', jsonb_build_object('code', 'DUPLICATE_RETURN_ITEM', 'message', 'The same order item cannot be listed multiple times in a single inspection payload.')::text using errcode = '22023';
  end if;

  -- FAIL-CLOSED VALIDATION 3: Routing actions must be strictly validated per item
  for v_elem in select * from jsonb_array_elements(p_items) loop
    v_action := upper(trim(coalesce(v_elem ->> 'routingAction', '')));
    if v_action not in ('RESTOCK', 'DRY_CLEAN', 'ALTERATION', 'DISCARD') then
      raise exception '%', jsonb_build_object('code', 'VALIDATION_ERROR', 'message', format('Item %s routing action is required and must be strictly "RESTOCK", "DRY_CLEAN", "ALTERATION", or "DISCARD".', v_elem ->> 'orderItemId'))::text using errcode = '22023';
    end if;
  end loop;

  -- UNIVERSAL LOCK ORDER: 1) Lock orders FIRST
  select o.* into v_order
  from public.orders as o
  where o.order_number = upper(trim(p_order_ref)) or o.id::text = trim(p_order_ref)
  for update;

  if not found then
    raise exception '%', jsonb_build_object('code', 'ORDER_NOT_FOUND', 'message', 'Order was not found.')::text using errcode = 'P0002';
  end if;

  -- Check operation idempotency by key
  select * into v_existing_return
  from public.order_returns
  where idempotency_key = trim(p_idempotency_key)
  for update;

  if found then
    if v_existing_return.fingerprint is null
       or length(trim(v_existing_return.fingerprint)) = 0
       or v_existing_return.fingerprint <> trim(p_fingerprint)
       or v_existing_return.order_id <> v_order.id then
      raise exception '%', jsonb_build_object(
        'code', 'IDEMPOTENCY_KEY_COLLISION',
        'message', 'Return idempotency key was previously submitted with a different request fingerprint or lacks a valid fingerprint.'
      )::text using errcode = '22023';
    end if;

    select coalesce(jsonb_agg(to_jsonb(ri)), '[]'::jsonb) into v_return_items
    from public.order_return_items ri where ri.return_id = v_existing_return.id;

    return jsonb_build_object('return', to_jsonb(v_existing_return), 'items', v_return_items, 'order', to_jsonb(v_order));
  end if;

  if v_order.status not in ('SHIPPED','OUT_FOR_DELIVERY','DELIVERED','RETURN_REQUESTED','RETURNED')
    and not public.inventory_has_shipped(v_order.id) then
    raise exception '%', jsonb_build_object('code','ORDER_CONFLICT','message','Only shipped orders can be returned.')::text;
  end if;

  -- UNIVERSAL LOCK ORDER: 2) Lock all affected order_items in ascending UUID order
  perform 1
  from public.order_items
  where id in (
    select distinct (elem ->> 'orderItemId')::uuid
    from jsonb_array_elements(p_items) as elem
  )
  order by id asc
  for update;

  -- UNIVERSAL LOCK ORDER: 3) Lock all affected products in ascending UUID order
  perform 1
  from public.products
  where id in (
    select distinct oi.product_id
    from public.order_items oi
    where oi.id in (
      select distinct (elem ->> 'orderItemId')::uuid
      from jsonb_array_elements(p_items) as elem
    )
  )
  order by id asc
  for update;

  -- Insert return master record
  insert into public.order_returns (
    order_id, tracking_number, inspection_status, inspector_id, inspector_email,
    inspection_notes, idempotency_key, fingerprint
  ) values (
    v_order.id, trim(p_tracking_number), upper(trim(p_inspection_status)),
    p_actor_id, p_actor_email, trim(p_inspection_notes), trim(p_idempotency_key), trim(p_fingerprint)
  )
  returning * into v_return;

  -- Process line items
  for v_elem in select * from jsonb_array_elements(p_items) order by (value ->> 'orderItemId') asc loop
    select * into v_order_item
    from public.order_items
    where id = (v_elem ->> 'orderItemId')::uuid and order_id = v_order.id;

    if not found then
      raise exception '%', jsonb_build_object('code', 'ORDER_ITEM_NOT_FOUND', 'message', 'Specified item does not belong to this order.')::text using errcode = '22023';
    end if;
    if v_order_item.product_id is null then
      raise exception '%', jsonb_build_object('code','ORDER_INVENTORY_UNAVAILABLE',
        'message','The historical order line has no verified product link. Review this return manually.')::text;
    end if;

    v_qty := coalesce((v_elem ->> 'quantity')::integer, 0);
    if v_qty <= 0 then
      raise exception '%', jsonb_build_object('code', 'INVALID_RETURN_QUANTITY', 'message', 'Returned quantity must be greater than zero.')::text using errcode = '22023';
    end if;

    v_action := upper(trim(v_elem ->> 'routingAction'));
    v_returnable := v_order_item.quantity - v_order_item.returned_quantity;

    if v_qty > v_returnable then
      raise exception '%', jsonb_build_object(
        'code', 'RETURN_QUANTITY_EXCEEDS_PURCHASED',
        'message', format('Cannot return %s units for item %s; only %s unreturned units remain.', v_qty, v_order_item.id, v_returnable)
      )::text using errcode = '22023';
    end if;

    -- Cumulative returned quantity consumed regardless of action
    update public.order_items
    set returned_quantity = returned_quantity + v_qty
    where id = v_order_item.id;

    v_restocked := false;
    if v_action = 'RESTOCK' and upper(trim(p_inspection_status)) = 'PASSED' then
      select r.* into v_reservation from public.inventory_reservations r
      where r.order_item_id = v_order_item.id and r.order_id = v_order.id
        and r.product_id = v_order_item.product_id and r.quantity = v_order_item.quantity
        and r.status in ('HELD','CONSUMED') and r.released_at is null
        and exists (
          select from public.inventory_movements m where m.reservation_id = r.id
            and m.order_id = r.order_id and m.product_id = r.product_id
            and m.variant_key is not distinct from r.variant_key
            and m.movement_type in ('RESERVE','SALE') and m.quantity_delta = -r.quantity
        );
      if not found then
        raise exception '%', jsonb_build_object('code','ORDER_INVENTORY_UNAVAILABLE',
          'message','Reservation evidence is missing. Review stock manually before restocking this return.')::text;
      end if;
      perform public.inventory_apply_order_movement(v_reservation.id, v_qty, 'RETURN',
        'return:' || v_return.id || ':' || v_order_item.id, 'Passed physical return inspection', p_actor_id);

      update public.order_items
      set restocked_quantity = restocked_quantity + v_qty
      where id = v_order_item.id;

      v_restocked := true;
    end if;

    insert into public.order_return_items (
      return_id, order_item_id, product_id, quantity, routing_action, stock_restored
    ) values (
      v_return.id, v_order_item.id, v_order_item.product_id, v_qty, v_action, v_restocked
    );
  end loop;

  select coalesce(jsonb_agg(to_jsonb(ri)), '[]'::jsonb) into v_return_items
  from public.order_return_items ri where ri.return_id = v_return.id;

  return jsonb_build_object('return', to_jsonb(v_return), 'items', v_return_items, 'order', to_jsonb(v_order));
end;
$$;

revoke all on function public.admin_record_physical_return_inspection(text,jsonb,text,text,text,text,text,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.admin_record_physical_return_inspection(text,jsonb,text,text,text,text,text,text,text,text,text,text) to service_role;

-- The event cover remains in image_url for older readers. The new column
-- stores the independently ordered gallery.
alter table public.events add column if not exists image_urls text[] not null default '{}';
do $$
begin
  if not exists (
    select from pg_constraint where conrelid = 'public.events'::regclass and conname = 'event_image_urls_limit'
  ) then
    alter table public.events add constraint event_image_urls_limit
      check (cardinality(image_urls) <= 10 and array_position(image_urls, null) is null);
  end if;
end;
$$;
create index if not exists idx_events_image_urls on public.events using gin (image_urls);

-- Preserve the installed financial logic and any production-specific fields.
do $$
begin
  if to_regprocedure('public.admin_get_overview_metrics_before_inventory()') is null then
    alter function public.admin_get_overview_metrics() rename to admin_get_overview_metrics_before_inventory;
  end if;
end;
$$;
revoke all on function public.admin_get_overview_metrics_before_inventory() from public, anon, authenticated, service_role;

create or replace function public.admin_get_overview_metrics()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_metrics jsonb;
  v_low_stock bigint;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  v_metrics := public.admin_get_overview_metrics_before_inventory();
  if jsonb_typeof(v_metrics) is distinct from 'object' then
    raise exception 'The installed CRM overview function must return a JSON object';
  end if;

  select count(*) into v_low_stock from public.products p
    where stock between 1 and 2
      and status not in ('ARCHIVED','DRAFT','RENT','SOLD','SOLD_OUT')
      and coalesce(category, '') not in ('thrifted-treasure','rentals')
      and not coalesce((to_jsonb(p)->'categories') ?| array['thrifted-treasure','rentals'], false)
      and (product_type = 'Fresh Find' or (
        nullif(product_type, '') is null and condition in ('Brand New','New With Tags','New Without Tags')
      ));

  return v_metrics || jsonb_build_object('lowStockCount', v_low_stock);
end;
$$;
revoke all on function public.admin_get_overview_metrics() from public, anon, authenticated;
grant execute on function public.admin_get_overview_metrics() to service_role;

do $postflight$
declare
  v_signature text;
  v_rpc regprocedure;
  v_table text;
begin
  foreach v_signature in array array[
    'public.inventory_process_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)',
    'public.admin_release_expired_reservations(integer)',
    'public.expire_stale_stock_reservations(integer)',
    'public.storefront_cancel_pending_order(text,text)',
    'public.storefront_verify_razorpay_payment(text,text,text,text)',
    'public.admin_process_order_refund(text,bigint,text,text,text,text,text,text,text)',
    'public.admin_update_order_status_before_inventory(text,text,text,text,text,text,text)'
  ] loop
    v_rpc := to_regprocedure(v_signature);
    if v_rpc is not null and (
      has_function_privilege('service_role',v_rpc,'execute')
      or has_function_privilege('anon',v_rpc,'execute')
      or has_function_privilege('authenticated',v_rpc,'execute')
    ) then
      raise exception 'Unexpected application access to %', v_signature;
    end if;
  end loop;

  foreach v_table in array array['payment_records','order_returns','order_return_items','inventory_reservations','inventory_movements'] loop
    if not exists (select from pg_class where oid = to_regclass('public.' || v_table) and relrowsecurity)
      or has_table_privilege('anon','public.' || v_table,'select,insert,update,delete')
      or has_table_privilege('authenticated','public.' || v_table,'select,insert,update,delete')
      or has_table_privilege('service_role','public.' || v_table,'insert,update,delete,truncate')
      or not has_table_privilege('service_role','public.' || v_table,'select') then
      raise exception 'Unexpected ledger security on public.%', v_table;
    end if;
  end loop;
end;
$postflight$;

do $$
begin
  if to_regprocedure('public.admin_cancel_order(text,text,text,text)') is not null then
    execute 'revoke all on function public.admin_cancel_order(text,text,text,text) from public, anon, authenticated, service_role';
    execute 'drop function public.admin_cancel_order(text,text,text,text)';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
