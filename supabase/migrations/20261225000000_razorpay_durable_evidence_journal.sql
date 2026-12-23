begin;

-- Additive, forward-only evidence journal. Evidence does not bind an order or accept payment.
-- Global lock order: transaction advisory provider/payment identity lock; sorted orders UUID;
-- provider identity rows; payment identity rows; observations; associations; review case; audit.
create function public.razorpay_preflight_column_matches(p_table regclass,p_column text,p_type regtype,p_not_null boolean)
returns boolean language sql stable set search_path='' as $$
  select exists(select from pg_catalog.pg_attribute a where a.attrelid=p_table and a.attname=p_column
    and a.atttypid=p_type and a.attnotnull=p_not_null and a.attnum>0 and not a.attisdropped)
$$;

create function public.razorpay_preflight_constraint_matches(p_table regclass,p_name text,p_expected text)
returns boolean language sql stable set search_path='' as $$
  select exists(select from pg_catalog.pg_constraint c where c.conrelid=p_table and c.conname=p_name
    and c.contype='c' and lower(pg_catalog.pg_get_constraintdef(c.oid))=p_expected)
$$;

do $preflight$
declare actual_index text; expected_index record;
begin
  if (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role')) <> 3
    or to_regclass('public.orders') is null or to_regclass('public.admin_users') is null
    or to_regclass('public.activity_audit_logs') is null
    or to_regprocedure('public.checkout_bind_razorpay(text,text,text)') is null
    or to_regprocedure('public.checkout_record_razorpay(text,text,text,bigint,text,text,text,text)') is null then
    raise exception 'Durable Razorpay evidence prerequisites are missing';
  end if;
  perform id,order_number,total_amount,payment_method,payment_status,razorpay_mode,
    razorpay_order_id,razorpay_payment_id,razorpay_review_reason,is_payment_unresolved,is_reservation_held
    from public.orders limit 0;
  perform id,role,is_active,email from public.admin_users limit 0;
  perform actor_id,actor_role,actor_email,table_name,record_id,action,after_state
    from public.activity_audit_logs limit 0;
  if exists(select from (values
      ('orders','id','uuid',true),('orders','order_number','text',true),('orders','total_amount','bigint',true),
      ('orders','payment_method','text',true),('orders','payment_status','text',true),('orders','razorpay_mode','text',false),
      ('orders','razorpay_order_id','text',false),('orders','razorpay_payment_id','text',false),
      ('orders','razorpay_review_reason','text',false),('orders','is_payment_unresolved','boolean',true),
      ('orders','is_reservation_held','boolean',true),('payment_records','payment_id','text',true),
      ('payment_records','order_id','uuid',true),('admin_users','id','uuid',true),('admin_users','role','text',true),
      ('admin_users','is_active','boolean',true),('admin_users','email','text',true),
      ('activity_audit_logs','actor_id','text',true),('activity_audit_logs','actor_role','text',true),
      ('activity_audit_logs','actor_email','text',false),('activity_audit_logs','table_name','text',true),
      ('activity_audit_logs','record_id','text',true),('activity_audit_logs','action','text',true),
      ('activity_audit_logs','after_state','jsonb',false)
    ) expected(table_name,column_name,type_name,not_null)
    where not public.razorpay_preflight_column_matches(to_regclass('public.'||expected.table_name),
      expected.column_name,to_regtype(expected.type_name),expected.not_null)) then
    raise exception 'Razorpay dependency column type/nullability contract is incompatible';
  end if;
  if not exists(select from pg_proc where oid='public.checkout_bind_razorpay(text,text,text)'::regprocedure
      and proargtypes='25 25 25'::oidvector and prorettype='boolean'::regtype
      and prosecdef and proconfig @> array['search_path=""']::text[])
    or not exists(select from pg_proc where oid='public.checkout_record_razorpay(text,text,text,bigint,text,text,text,text)'::regprocedure
      and proargtypes='25 25 25 20 25 25 25 25'::oidvector and prorettype='jsonb'::regtype
      and prosecdef and proconfig @> array['search_path=""']::text[])
    or not has_function_privilege('service_role','public.checkout_bind_razorpay(text,text,text)','execute')
    or not has_function_privilege('service_role','public.checkout_record_razorpay(text,text,text,bigint,text,text,text,text)','execute')
    or has_function_privilege('anon','public.checkout_bind_razorpay(text,text,text)','execute')
    or has_function_privilege('authenticated','public.checkout_bind_razorpay(text,text,text)','execute')
    or has_function_privilege('anon','public.checkout_record_razorpay(text,text,text,bigint,text,text,text,text)','execute')
    or has_function_privilege('authenticated','public.checkout_record_razorpay(text,text,text,bigint,text,text,text,text)','execute') then
    raise exception 'Razorpay dependency RPC signature, security, or grants are incompatible';
  end if;
  for expected_index in select * from (values
    ('uq_orders_razorpay_order_id','CREATE UNIQUE INDEX uq_orders_razorpay_order_id ON public.orders USING btree (razorpay_order_id) WHERE (razorpay_order_id IS NOT NULL)'),
    ('uq_orders_razorpay_payment_id','CREATE UNIQUE INDEX uq_orders_razorpay_payment_id ON public.orders USING btree (razorpay_payment_id) WHERE (razorpay_payment_id IS NOT NULL)'),
    ('uq_payment_records_payment_id','CREATE UNIQUE INDEX uq_payment_records_payment_id ON public.payment_records USING btree (payment_id)')
  ) as required(index_name,index_definition) loop
    select pg_get_indexdef(to_regclass('public.'||expected_index.index_name)) into actual_index;
    if actual_index is distinct from expected_index.index_definition then
      raise exception 'Razorpay dependency index % has an incompatible definition',expected_index.index_name;
    end if;
  end loop;
  if not (select relrowsecurity from pg_class where oid='public.orders'::regclass)
    or not (select relrowsecurity from pg_class where oid='public.payment_records'::regclass)
    or not (select relrowsecurity from pg_class where oid='public.admin_users'::regclass)
    or not (select relrowsecurity from pg_class where oid='public.activity_audit_logs'::regclass)
    or has_table_privilege('service_role','public.payment_records','insert')
    or has_table_privilege('service_role','public.payment_records','update')
    or has_table_privilege('service_role','public.payment_records','delete') then
    raise exception 'Razorpay dependency table RLS or direct-write privileges are incompatible';
  end if;
  if not exists(select from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
      where i.indrelid='public.orders'::regclass and a.attname='order_number'
        and i.indisunique and i.indisvalid and i.indisready and i.indnkeyatts=1 and i.indpred is null)
    or not public.razorpay_preflight_constraint_matches('public.orders'::regclass,'orders_total_amount_check','check ((total_amount >= 0))')
    or not public.razorpay_preflight_constraint_matches('public.orders'::regclass,'chk_orders_razorpay_mode',
      'check (((razorpay_mode is null) or (razorpay_mode = any (array[''test''::text, ''live''::text]))))')
    or not public.razorpay_preflight_constraint_matches('public.admin_users'::regclass,'admin_users_role_check',
      'check ((role = any (array[''owner''::text, ''staff''::text])))')
    or not public.razorpay_preflight_constraint_matches('public.activity_audit_logs'::regclass,'activity_audit_logs_actor_role_check',
      'check ((actor_role = any (array[''owner''::text, ''admin''::text, ''staff''::text, ''system''::text])))')
    or not public.razorpay_preflight_constraint_matches('public.activity_audit_logs'::regclass,'activity_audit_logs_action_check',
      'check ((action = any (array[''insert''::text, ''update''::text, ''delete''::text, ''status_change''::text, ''order_fulfilled''::text, ''order_refunded''::text, ''order_payment_verified''::text, ''order_status_update''::text, ''admin_login''::text, ''admin_logout''::text, ''change_password''::text, ''login''::text, ''logout''::text, ''admin_user_create''::text, ''admin_user_update''::text, ''admin_user_delete''::text, ''user_create''::text, ''user_update''::text, ''user_delete''::text, ''product_create''::text, ''product_update''::text, ''product_duplicate''::text, ''product_soft_delete''::text, ''product_restore''::text, ''product_permanent_delete''::text, ''product_bulk_publish''::text, ''product_bulk_unpublish''::text, ''product_bulk_archive''::text, ''product_bulk_changecategory''::text, ''product_bulk_delete''::text, ''coupon_create''::text, ''coupon_update''::text, ''coupon_delete''::text, ''event_create''::text, ''event_update''::text, ''event_delete''::text, ''rental_create''::text, ''rental_update''::text, ''rental_delete''::text, ''rental_booking_update''::text, ''settings_update''::text, ''media_upload''::text, ''media_delete''::text])))') then
    raise exception 'Razorpay dependency uniqueness or amount/mode constraints are incompatible';
  end if;
end;
$preflight$;

create table public.razorpay_provider_orders (
  id uuid primary key default gen_random_uuid(),
  mode text not null check (mode in ('test','live')),
  provider_order_id text not null check (provider_order_id ~ '^order_[A-Za-z0-9_]+$'),
  first_seen_at timestamptz not null default transaction_timestamp(),
  unique (mode,provider_order_id), unique (id,mode)
);

create table public.razorpay_payment_identities (
  id uuid primary key default gen_random_uuid(),
  mode text not null check (mode in ('test','live')),
  payment_id text not null check (payment_id ~ '^pay_[A-Za-z0-9_]+$'),
  first_seen_at timestamptz not null default transaction_timestamp(),
  unique (mode,payment_id), unique (id,mode)
);

create table public.razorpay_evidence_observations (
  id uuid primary key default gen_random_uuid(),
  mode text not null check (mode in ('test','live')),
  original_observation_key text not null check (length(original_observation_key) between 1 and 200),
  storage_key text not null check (storage_key ~ '^(obs-v1-|conflict-v1-)[0-9a-f]{64}$'),
  incoming_fingerprint bytea not null check (octet_length(incoming_fingerprint)=32),
  source text not null check (source in ('CREATE_RESPONSE','RECEIPT_RECONCILIATION','ORDER_ID_RECONCILIATION',
    'CAPTURE_RECONCILIATION','BROWSER_VERIFICATION','SIGNED_WEBHOOK')),
  observation_kind text not null check (observation_kind in ('ORDER','PAYMENT','ASSOCIATION_CONFLICT')),
  provider_order_identity_id uuid,
  payment_identity_id uuid,
  claimed_order_id uuid not null references public.orders(id) on delete restrict,
  observed_receipt text,
  observed_provider_order_id text,
  observed_payment_id text,
  observed_payment_order_id text,
  observed_amount_paise bigint check (observed_amount_paise is null or observed_amount_paise > 0),
  observed_currency text,
  observed_provider_status text,
  observed_captured boolean,
  association_state text not null check (association_state in ('CLAIMED','CONSISTENT_CLAIM','CONFLICT','UNRESOLVED')),
  association_reason text,
  observed_at timestamptz not null default transaction_timestamp(),
  foreign key (provider_order_identity_id,mode)
    references public.razorpay_provider_orders(id,mode) on delete restrict,
  foreign key (payment_identity_id,mode)
    references public.razorpay_payment_identities(id,mode) on delete restrict,
  check ((observation_kind='ORDER' and provider_order_identity_id is not null and payment_identity_id is null)
      or (observation_kind='PAYMENT' and payment_identity_id is not null)
      or observation_kind='ASSOCIATION_CONFLICT'),
  unique (mode,storage_key),
  unique (mode,original_observation_key,incoming_fingerprint)
);
create index idx_rzp_evidence_order_time on public.razorpay_evidence_observations(claimed_order_id,observed_at desc);
create index idx_rzp_evidence_provider_time on public.razorpay_evidence_observations(provider_order_identity_id,observed_at desc);
create index idx_rzp_evidence_payment_time on public.razorpay_evidence_observations(payment_identity_id,observed_at desc);

create table public.razorpay_claimed_associations (
  id uuid primary key default gen_random_uuid(), mode text not null,
  provider_order_identity_id uuid not null, claimed_order_id uuid not null references public.orders(id) on delete restrict,
  association_state text not null check (association_state in ('CLAIMED','CONSISTENT_CLAIM','CONFLICT','REJECTED')),
  source text not null, first_observation_id uuid not null references public.razorpay_evidence_observations(id) on delete restrict,
  consistent_observation_id uuid references public.razorpay_evidence_observations(id) on delete restrict,
  created_at timestamptz not null default transaction_timestamp(), consistent_at timestamptz,
  foreign key (provider_order_identity_id,mode) references public.razorpay_provider_orders(id,mode) on delete restrict,
  unique (provider_order_identity_id,claimed_order_id,mode)
);
create table public.razorpay_association_state_events (
  id uuid primary key default gen_random_uuid(), association_id uuid not null references public.razorpay_claimed_associations(id) on delete restrict,
  previous_state text check (previous_state is null or previous_state in ('CLAIMED','CONSISTENT_CLAIM','CONFLICT','REJECTED')),
  next_state text not null check (next_state in ('CLAIMED','CONSISTENT_CLAIM','CONFLICT','REJECTED')),
  observation_id uuid not null references public.razorpay_evidence_observations(id) on delete restrict,
  created_at timestamptz not null default transaction_timestamp()
);
create index idx_rzp_assoc_order on public.razorpay_claimed_associations(claimed_order_id,association_state);
create index idx_rzp_assoc_provider on public.razorpay_claimed_associations(provider_order_identity_id,mode);

create table public.razorpay_review_cases (
  id uuid primary key default gen_random_uuid(), order_id uuid not null references public.orders(id) on delete restrict,
  mode text not null check (mode in ('test','live')),
  status text not null default 'OPEN' check (status in ('OPEN','RESOLVED','REJECTED')),
  opened_at timestamptz not null default transaction_timestamp(), resolved_at timestamptz,
  resolved_by uuid references public.admin_users(id) on delete restrict,
  resolution_key text, resolution_code text, resolution_reason text, resolution_evidence jsonb,
  resolution_fingerprint bytea check (resolution_fingerprint is null or octet_length(resolution_fingerprint)=32),
  updated_at timestamptz not null default transaction_timestamp(), unique(id,order_id,mode)
);
create unique index uq_rzp_review_open_order on public.razorpay_review_cases(order_id,mode) where status='OPEN';
create index idx_rzp_review_status_time on public.razorpay_review_cases(status,opened_at desc);

-- Reasons/evidence are append-only even when one OPEN case already exists.
create table public.razorpay_review_case_events (
  id uuid primary key default gen_random_uuid(), case_id uuid not null references public.razorpay_review_cases(id) on delete restrict,
  reason text not null check (reason in ('BIND_FAILED','BIND_AMBIGUOUS','MULTIPLE_PROVIDER_ORDERS',
    'PAYMENT_ASSOCIATION_CONFLICT','PAYMENT_EVIDENCE_MISMATCH','MULTIPLE_CAPTURES','OBSERVATION_KEY_CONFLICT')),
  evidence_observation_id uuid not null references public.razorpay_evidence_observations(id) on delete restrict,
  evidence_fingerprint bytea not null check (octet_length(evidence_fingerprint)=32),
  created_at timestamptz not null default transaction_timestamp(),
  -- One link per evidence observation; distinct observations remain independently visible
  -- even when their fingerprint and reason happen to match.
  unique(case_id,reason,evidence_observation_id)
);

alter table public.razorpay_provider_orders enable row level security;
alter table public.razorpay_payment_identities enable row level security;
alter table public.razorpay_evidence_observations enable row level security;
alter table public.razorpay_claimed_associations enable row level security;
alter table public.razorpay_association_state_events enable row level security;
alter table public.razorpay_review_cases enable row level security;
alter table public.razorpay_review_case_events enable row level security;
revoke all on public.razorpay_provider_orders,public.razorpay_payment_identities,
  public.razorpay_evidence_observations,public.razorpay_claimed_associations,public.razorpay_association_state_events,
  public.razorpay_review_cases,public.razorpay_review_case_events from public,anon,authenticated,service_role;

create function public.razorpay_observation_storage_key(p_prefix text,p_original text,p_fingerprint bytea)
returns text language plpgsql immutable strict security definer set search_path='' as $$
begin
  if p_prefix not in ('obs-v1-','conflict-v1-') or length(p_original) not between 1 and 200
    or octet_length(p_fingerprint)<>32 then raise exception 'Invalid observation key material'; end if;
  if p_prefix='obs-v1-' then
    return p_prefix||encode(sha256(convert_to('circleup-razorpay-observation-v1','UTF8')||decode('00','hex')
      ||int4send(octet_length(convert_to(p_original,'UTF8')))||convert_to(p_original,'UTF8')),'hex');
  end if;
  return p_prefix||encode(sha256(convert_to('circleup-razorpay-observation-conflict-v1','UTF8')||decode('00','hex')
    ||int4send(octet_length(convert_to(p_original,'UTF8')))||convert_to(p_original,'UTF8')||p_fingerprint),'hex');
end; $$;

create function public.razorpay_open_review(p_order_id uuid,p_mode text,p_reason text,p_observation_id uuid,p_fingerprint bytea)
returns uuid language plpgsql security definer set search_path='' as $$
declare c uuid;
begin
  insert into public.razorpay_review_cases(order_id,mode) values(p_order_id,p_mode)
    on conflict (order_id,mode) where status='OPEN' do nothing;
  select id into strict c from public.razorpay_review_cases where order_id=p_order_id and mode=p_mode and status='OPEN' for update;
  insert into public.razorpay_review_case_events(case_id,reason,evidence_observation_id,evidence_fingerprint)
    values(c,p_reason,p_observation_id,p_fingerprint) on conflict do nothing;
  update public.orders set razorpay_review_reason='UNCERTAIN',updated_at=now()
    where id=p_order_id and razorpay_mode=p_mode and payment_method='RAZORPAY';
  if not found then raise exception 'Review order mode or payment method mismatch'; end if;
  return c;
end; $$;

create function public.razorpay_lock_orders(p_ids uuid[])
returns void language plpgsql security definer set search_path='' as $$
declare item uuid; found_ids uuid[];
begin
  for item in select distinct x from unnest(coalesce(p_ids,'{}'::uuid[])) x where x is not null order by x loop
    perform 1 from public.orders where id=item for update;
  end loop;
  select coalesce(array_agg(id order by id),'{}'::uuid[]) into found_ids
    from public.orders where id=any(coalesce(p_ids,'{}'::uuid[]));
  if found_ids is distinct from (select coalesce(array_agg(distinct x order by x),'{}'::uuid[]) from unnest(coalesce(p_ids,'{}'::uuid[])) x where x is not null) then
    raise exception 'Order candidate set changed; retry evidence operation';
  end if;
end; $$;

-- Replace the checkout binding body in this forward migration so it uses exactly
-- the same provider-scoped advisory key as both evidence RPCs. Provider lock is
-- always acquired before the order row lock/update.
create or replace function public.checkout_bind_razorpay(p_mode text,p_order_number text,p_razorpay_order_id text)
returns boolean language plpgsql security definer set search_path='' as $$
declare target_order_id uuid; current_provider_id text;
begin
  if p_mode is null or p_mode not in ('test','live') or nullif(btrim(p_order_number),'') is null
    or coalesce(p_razorpay_order_id,'') !~ '^order_[A-Za-z0-9_]+$' then raise exception 'Invalid binding'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_mode||':provider-order:'||p_razorpay_order_id,0));
  select id,razorpay_order_id into target_order_id,current_provider_id from public.orders
    where order_number=p_order_number and payment_method='RAZORPAY' and razorpay_mode=p_mode for update;
  if not found then raise exception 'Provider binding rejected'; end if;
  if current_provider_id is distinct from p_razorpay_order_id and exists(select from public.razorpay_claimed_associations a
      join public.razorpay_provider_orders p on p.id=a.provider_order_identity_id and p.mode=a.mode
      where p.mode=p_mode and p.provider_order_id=p_razorpay_order_id and a.claimed_order_id<>target_order_id) then
    raise exception 'Provider binding conflicts with durable evidence';
  end if;
  update public.orders set razorpay_order_id=p_razorpay_order_id,razorpay_creation_hash=null,updated_at=now()
  where id=target_order_id and payment_method='RAZORPAY' and razorpay_mode=p_mode and razorpay_payment_id is null
    and not is_reservation_held and (razorpay_order_id is null or razorpay_order_id=p_razorpay_order_id)
    and status='PENDING' and payment_status='PENDING' and not is_payment_unresolved;
  if not found then raise exception 'Provider binding rejected'; end if;
  return true;
end; $$;

create function public.razorpay_record_order_observation(
  p_mode text,p_order_number text,p_provider_order_id text,p_receipt text,p_amount_paise bigint,
  p_currency text,p_provider_status text,p_source text,p_observation_key text,p_evidence_fingerprint bytea,
  p_binding_outcome text
) returns jsonb language plpgsql security definer set search_path='' as $$
  declare o public.orders%rowtype; po uuid; obs uuid; assoc uuid; c uuid; st text; why text; duplicate_observation boolean:=false;
  previous_state text; current_state text; current_case_id uuid; current_case_status text;
  candidate_ids uuid[]; candidate uuid;
  sk text; existing public.razorpay_evidence_observations%rowtype; collision boolean:=false;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  if p_mode not in ('test','live') or p_provider_order_id !~ '^order_[A-Za-z0-9_]+$'
    or p_order_number !~ '^ORD-[A-Z0-9-]{6,64}$' or p_amount_paise<=0
    or p_currency is null or p_source not in ('CREATE_RESPONSE','RECEIPT_RECONCILIATION','ORDER_ID_RECONCILIATION')
    or p_binding_outcome not in ('CREATED_UNBOUND','BIND_FAILED','BIND_AMBIGUOUS','RECONCILED')
    or p_observation_key is null or length(p_observation_key) not between 1 and 200
    or octet_length(p_evidence_fingerprint)<>32 then raise exception 'Invalid provider-order observation'; end if;
  -- Serialize the provider identity before discovering and locking the full order set.
  perform pg_advisory_xact_lock(hashtextextended(p_mode||':provider-order:'||p_provider_order_id,0));
  select array_agg(distinct id order by id) into candidate_ids from (
    select id from public.orders where order_number=p_order_number
    union select a.claimed_order_id from public.razorpay_claimed_associations a join public.razorpay_provider_orders x
      on x.id=a.provider_order_identity_id and x.mode=a.mode where x.mode=p_mode and x.provider_order_id=p_provider_order_id
    union select id from public.orders where razorpay_order_id=p_provider_order_id
  ) candidates;
  perform public.razorpay_lock_orders(candidate_ids);
  select * into strict o from public.orders where order_number=p_order_number;
  if o.payment_method<>'RAZORPAY' or o.razorpay_mode is distinct from p_mode then raise exception 'Order mode mismatch'; end if;
  insert into public.razorpay_provider_orders(mode,provider_order_id) values(p_mode,p_provider_order_id)
    on conflict(mode,provider_order_id) do nothing;
  select id into strict po from public.razorpay_provider_orders where mode=p_mode and provider_order_id=p_provider_order_id for update;
  st:='CLAIMED'; why:=null;
  if p_receipt is distinct from right(o.order_number,40) or p_amount_paise<>o.total_amount or p_currency<>'INR' then
    st:='UNRESOLVED'; why:='ORDER_EVIDENCE_MISMATCH';
  elsif o.razorpay_order_id is not null and o.razorpay_order_id<>p_provider_order_id then
    st:='CONFLICT'; why:='AUTHORITATIVE_PROVIDER_ID_CONFLICT';
  elsif exists(select from public.orders other where other.razorpay_order_id=p_provider_order_id and other.id<>o.id) then
    st:='CONFLICT'; why:='AUTHORITATIVE_PROVIDER_ID_CONFLICT';
  elsif p_source in ('CREATE_RESPONSE','ORDER_ID_RECONCILIATION') and p_provider_status in ('created','attempted','paid') then st:='CONSISTENT_CLAIM';
  end if;
  sk:=public.razorpay_observation_storage_key('obs-v1-',p_observation_key,p_evidence_fingerprint);
  insert into public.razorpay_evidence_observations(mode,original_observation_key,storage_key,incoming_fingerprint,
    source,observation_kind,provider_order_identity_id,claimed_order_id,observed_receipt,observed_provider_order_id,
    observed_amount_paise,observed_currency,observed_provider_status,association_state,association_reason)
  values(p_mode,p_observation_key,sk,p_evidence_fingerprint,p_source,'ORDER',po,o.id,p_receipt,p_provider_order_id,
    p_amount_paise,p_currency,p_provider_status,st,why) on conflict do nothing returning id into obs;
  if obs is null then
    select * into existing from public.razorpay_evidence_observations
      where mode=p_mode and storage_key=sk;
    if found and existing.original_observation_key=p_observation_key and existing.incoming_fingerprint=p_evidence_fingerprint then
      select a.association_state into current_state from public.razorpay_claimed_associations a
        where a.provider_order_identity_id=existing.provider_order_identity_id
          and a.claimed_order_id=existing.claimed_order_id and a.mode=p_mode;
      select id,status into current_case_id,current_case_status from public.razorpay_review_cases
        where order_id=existing.claimed_order_id and mode=p_mode
        order by (status='OPEN') desc,opened_at desc,id desc limit 1;
      if current_state is null and current_case_id is null then current_case_status:='MISSING_ASSOCIATION'; end if;
      return jsonb_build_object('recorded',false,'duplicate',true,'observationState',existing.association_state,
        'associationState',coalesce(current_state,'UNRESOLVED'),'reviewRequired',current_state is null or coalesce(current_case_status='OPEN',false),
        'currentAssociationMissing',current_state is null,'reviewCaseId',current_case_id,
        'reviewCaseStatus',current_case_status,'evidenceId',existing.id);
    end if;
    -- Same original key with a different fingerprint is an expected conflict,
    -- not a hash collision. Only a different original key proves storage collision.
    if found and existing.original_observation_key is distinct from p_observation_key then collision:=true; end if;
    sk:=public.razorpay_observation_storage_key('conflict-v1-',p_observation_key,p_evidence_fingerprint);
    insert into public.razorpay_evidence_observations(mode,original_observation_key,storage_key,incoming_fingerprint,
      source,observation_kind,provider_order_identity_id,claimed_order_id,observed_receipt,observed_provider_order_id,
      observed_amount_paise,observed_currency,observed_provider_status,association_state,association_reason)
    values(p_mode,p_observation_key,sk,p_evidence_fingerprint,p_source,'ASSOCIATION_CONFLICT',po,o.id,p_receipt,
      p_provider_order_id,p_amount_paise,p_currency,p_provider_status,'CONFLICT',case when collision then 'STORAGE_KEY_COLLISION' else 'OBSERVATION_KEY_CONFLICT' end)
    on conflict(mode,original_observation_key,incoming_fingerprint) do nothing returning id into obs;
    if obs is null then
      select id into strict obs from public.razorpay_evidence_observations where mode=p_mode
        and original_observation_key=p_observation_key and incoming_fingerprint=p_evidence_fingerprint;
      duplicate_observation:=true;
    end if;
    if collision then raise exception 'Unexpected observation storage-key collision'; end if;
    st:='CONFLICT'; why:='OBSERVATION_KEY_CONFLICT';
  end if;
  select association_state into previous_state from public.razorpay_claimed_associations
    where provider_order_identity_id=po and claimed_order_id=o.id and mode=p_mode;
  insert into public.razorpay_claimed_associations(mode,provider_order_identity_id,claimed_order_id,association_state,source,first_observation_id,consistent_observation_id,consistent_at)
    values(p_mode,po,o.id,st,p_source,obs,case when st='CONSISTENT_CLAIM' then obs end,case when st='CONSISTENT_CLAIM' then now() end)
    on conflict(provider_order_identity_id,claimed_order_id,mode) do update set
      association_state=case when excluded.association_state='CONFLICT' then 'CONFLICT'
        when public.razorpay_claimed_associations.association_state='CONFLICT' then 'CONFLICT'
        when excluded.association_state='CONSISTENT_CLAIM' then 'CONSISTENT_CLAIM' else public.razorpay_claimed_associations.association_state end,
      consistent_observation_id=coalesce(excluded.consistent_observation_id,public.razorpay_claimed_associations.consistent_observation_id),
      consistent_at=coalesce(excluded.consistent_at,public.razorpay_claimed_associations.consistent_at);
  select id into strict assoc from public.razorpay_claimed_associations where provider_order_identity_id=po and claimed_order_id=o.id and mode=p_mode;
  select association_state into st from public.razorpay_claimed_associations where id=assoc;
  if previous_state is distinct from st then
    insert into public.razorpay_association_state_events(association_id,previous_state,next_state,observation_id)
      values(assoc,previous_state,st,obs);
  end if;
  if exists(select from public.razorpay_claimed_associations where provider_order_identity_id=po and mode=p_mode and claimed_order_id<>o.id)
     or exists(select from public.orders other where other.razorpay_order_id=p_provider_order_id and other.id<>o.id) then
    st:='CONFLICT'; why:='MULTIPLE_PROVIDER_ORDERS';
    -- All candidate order rows are already locked in UUID order. Record a durable
    -- transition for each summary that was not already conflicted.
    with prior as materialized (
      select id,association_state from public.razorpay_claimed_associations
      where provider_order_identity_id=po and mode=p_mode and association_state<>'CONFLICT'
      order by claimed_order_id for update
    ), changed as (
      update public.razorpay_claimed_associations a set association_state='CONFLICT'
      from prior p where a.id=p.id
      returning a.id,p.association_state as previous_state
    )
    insert into public.razorpay_association_state_events(association_id,previous_state,next_state,observation_id)
      select id,previous_state,'CONFLICT',obs from changed;
    for candidate in select affected_order_id from (
      select claimed_order_id as affected_order_id from public.razorpay_claimed_associations
        where provider_order_identity_id=po and mode=p_mode
      union select id from public.orders where razorpay_order_id=p_provider_order_id
    ) affected_orders order by affected_order_id loop
      c:=public.razorpay_open_review(candidate,p_mode,'MULTIPLE_PROVIDER_ORDERS',obs,p_evidence_fingerprint);
    end loop;
  end if;
  if st in ('CONFLICT','UNRESOLVED') or p_binding_outcome in ('BIND_FAILED','BIND_AMBIGUOUS') then
    c:=public.razorpay_open_review(o.id,p_mode,case when why='MULTIPLE_PROVIDER_ORDERS' then 'MULTIPLE_PROVIDER_ORDERS'
      when st='CONFLICT' then 'PAYMENT_ASSOCIATION_CONFLICT' when st='UNRESOLVED' then 'PAYMENT_EVIDENCE_MISMATCH'
      when p_binding_outcome='BIND_FAILED' then 'BIND_FAILED' else 'BIND_AMBIGUOUS' end,obs,p_evidence_fingerprint);
  end if;
  return jsonb_build_object('recorded',not duplicate_observation,'duplicate',duplicate_observation,
    'associationState',st,'reviewRequired',c is not null,'evidenceId',obs,'caseId',c);
end; $$;

create function public.razorpay_record_payment_observation(
  p_mode text,p_order_number text,p_provider_order_id text,p_payment_id text,p_payment_order_id text,
  p_amount_paise bigint,p_currency text,p_provider_status text,p_captured boolean,p_source text,
  p_observation_key text,p_evidence_fingerprint bytea
) returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype; po uuid; pi uuid; obs uuid; c uuid; candidate uuid; st text:='CLAIMED'; why text; duplicate_observation boolean:=false;
  candidate_ids uuid[]; previous_state text; current_state text; current_case_id uuid; current_case_status text;
  sk text; existing public.razorpay_evidence_observations%rowtype; storage_collision boolean:=false; multiple_captures boolean:=false;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  if p_mode not in ('test','live') or p_payment_id !~ '^pay_[A-Za-z0-9_]+$' or p_provider_order_id !~ '^order_[A-Za-z0-9_]+$'
    or p_order_number !~ '^ORD-[A-Z0-9-]{6,64}$' or p_amount_paise<=0 or p_currency is null
    or p_source not in ('CAPTURE_RECONCILIATION','BROWSER_VERIFICATION','SIGNED_WEBHOOK')
    or p_observation_key is null or length(p_observation_key) not between 1 and 200 or octet_length(p_evidence_fingerprint)<>32
    then raise exception 'Invalid payment observation'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_mode||':provider-order:'||p_provider_order_id,0));
  perform pg_advisory_xact_lock(hashtextextended(p_mode||':payment:'||p_payment_id,0));
  select array_agg(distinct id order by id) into candidate_ids from (
    select id from public.orders where order_number=p_order_number
     union select id from public.orders where razorpay_order_id=p_provider_order_id
       and razorpay_mode=p_mode and payment_method='RAZORPAY'
     union select e.claimed_order_id from public.razorpay_evidence_observations e
       where e.mode=p_mode and (e.observed_payment_id=p_payment_id or e.observed_provider_order_id=p_provider_order_id)
    union select a.claimed_order_id from public.razorpay_evidence_observations e
      join public.razorpay_claimed_associations a on a.provider_order_identity_id=e.provider_order_identity_id and a.mode=e.mode
       where e.mode=p_mode and (e.observed_payment_id=p_payment_id or e.observed_provider_order_id=p_provider_order_id)
  ) candidates;
  perform public.razorpay_lock_orders(candidate_ids);
  select * into strict o from public.orders where order_number=p_order_number;
  if o.payment_method<>'RAZORPAY' or o.razorpay_mode is distinct from p_mode then raise exception 'Order mode mismatch'; end if;
  insert into public.razorpay_provider_orders(mode,provider_order_id) values(p_mode,p_provider_order_id) on conflict do nothing;
  select id into strict po from public.razorpay_provider_orders where mode=p_mode and provider_order_id=p_provider_order_id for update;
  insert into public.razorpay_payment_identities(mode,payment_id) values(p_mode,p_payment_id) on conflict do nothing;
  select id into strict pi from public.razorpay_payment_identities where mode=p_mode and payment_id=p_payment_id for update;
  select exists(select from public.razorpay_evidence_observations e
    where e.mode=p_mode and e.provider_order_identity_id=po and e.claimed_order_id=o.id
      and e.payment_identity_id is not null and e.payment_identity_id<>pi
      and e.observed_provider_status='captured' and e.observed_captured is true
      and e.observed_payment_order_id=p_provider_order_id and e.observed_amount_paise=o.total_amount
      and e.observed_currency='INR') into multiple_captures;
  if p_payment_order_id is distinct from p_provider_order_id or p_amount_paise<>o.total_amount or p_currency<>'INR' or p_provider_status<>'captured' or p_captured is distinct from true then
    st:='UNRESOLVED'; why:='PAYMENT_EVIDENCE_MISMATCH';
  elsif o.razorpay_order_id is distinct from p_provider_order_id then st:='CONFLICT'; why:='PAYMENT_ASSOCIATION_CONFLICT';
  elsif exists(select from public.razorpay_claimed_associations a where a.provider_order_identity_id=po
      and a.mode=p_mode and a.claimed_order_id<>o.id)
     or exists(select from public.orders other where other.razorpay_order_id=p_provider_order_id and other.id<>o.id) then
    st:='CONFLICT'; why:='PAYMENT_ASSOCIATION_CONFLICT';
  elsif o.razorpay_payment_id is not null and o.razorpay_payment_id<>p_payment_id then st:='CONFLICT'; why:='MULTIPLE_CAPTURES';
  elsif multiple_captures then st:='CONFLICT'; why:='MULTIPLE_CAPTURES';
  elsif p_provider_status='captured' and p_captured is true then st:='CONSISTENT_CLAIM'; why:='DATABASE_CONSISTENCY_ONLY_BACKEND_AUTHENTICITY_UNVERIFIED';
  else st:='UNRESOLVED'; why:='PAYMENT_STATUS_UNVERIFIED'; end if;
  sk:=public.razorpay_observation_storage_key('obs-v1-',p_observation_key,p_evidence_fingerprint);
  insert into public.razorpay_evidence_observations(mode,original_observation_key,storage_key,incoming_fingerprint,source,
    observation_kind,provider_order_identity_id,payment_identity_id,claimed_order_id,observed_provider_order_id,
    observed_payment_id,observed_payment_order_id,observed_amount_paise,observed_currency,observed_provider_status,
    observed_captured,association_state,association_reason)
  values(p_mode,p_observation_key,sk,p_evidence_fingerprint,p_source,'PAYMENT',po,pi,o.id,p_provider_order_id,
    p_payment_id,p_payment_order_id,p_amount_paise,p_currency,p_provider_status,p_captured,st,why)
  on conflict do nothing returning id into obs;
  if obs is null then
    select * into existing from public.razorpay_evidence_observations where mode=p_mode and storage_key=sk;
    if found and existing.original_observation_key=p_observation_key and existing.incoming_fingerprint=p_evidence_fingerprint then
      select a.association_state into current_state from public.razorpay_claimed_associations a
        where a.provider_order_identity_id=existing.provider_order_identity_id
          and a.claimed_order_id=existing.claimed_order_id and a.mode=p_mode;
      select id,status into current_case_id,current_case_status from public.razorpay_review_cases
        where order_id=existing.claimed_order_id and mode=p_mode
        order by (status='OPEN') desc,opened_at desc,id desc limit 1;
      if current_state is null and current_case_id is null then current_case_status:='MISSING_ASSOCIATION'; end if;
      return jsonb_build_object('recorded',false,'duplicate',true,'observationState',existing.association_state,
        'associationState',coalesce(current_state,'UNRESOLVED'),'reviewRequired',current_state is null or coalesce(current_case_status='OPEN',false),
        'currentAssociationMissing',current_state is null,'reviewCaseId',current_case_id,
        'reviewCaseStatus',current_case_status,'observationId',existing.id);
    end if;
    -- Same original key with another fingerprint is the journal's expected conflict path.
    if found and existing.original_observation_key is distinct from p_observation_key then storage_collision:=true; end if;
    sk:=public.razorpay_observation_storage_key('conflict-v1-',p_observation_key,p_evidence_fingerprint);
    insert into public.razorpay_evidence_observations(mode,original_observation_key,storage_key,incoming_fingerprint,source,
      observation_kind,provider_order_identity_id,payment_identity_id,claimed_order_id,observed_provider_order_id,
      observed_payment_id,observed_payment_order_id,observed_amount_paise,observed_currency,observed_provider_status,
      observed_captured,association_state,association_reason)
    values(p_mode,p_observation_key,sk,p_evidence_fingerprint,p_source,'PAYMENT',po,pi,o.id,p_provider_order_id,
      p_payment_id,p_payment_order_id,p_amount_paise,p_currency,p_provider_status,p_captured,'CONFLICT','OBSERVATION_KEY_CONFLICT')
    on conflict(mode,original_observation_key,incoming_fingerprint) do nothing returning id into obs;
    if obs is null then
      select id into strict obs from public.razorpay_evidence_observations where mode=p_mode and original_observation_key=p_observation_key and incoming_fingerprint=p_evidence_fingerprint;
      duplicate_observation:=true;
    end if;
    if storage_collision then raise exception 'Unexpected payment observation storage-key collision'; end if;
    st:='CONFLICT'; why:='OBSERVATION_KEY_CONFLICT';
  end if;
  if exists(select from public.razorpay_evidence_observations where payment_identity_id=pi and id<>obs
      and (observed_provider_order_id is distinct from p_provider_order_id or claimed_order_id<>o.id)) then st:='CONFLICT'; why:='PAYMENT_ASSOCIATION_CONFLICT'; end if;
  select association_state into previous_state from public.razorpay_claimed_associations
    where provider_order_identity_id=po and claimed_order_id=o.id and mode=p_mode;
  insert into public.razorpay_claimed_associations(mode,provider_order_identity_id,claimed_order_id,association_state,
    source,first_observation_id,consistent_observation_id,consistent_at)
  values(p_mode,po,o.id,st,p_source,obs,case when st='CONSISTENT_CLAIM' then obs end,case when st='CONSISTENT_CLAIM' then now() end)
  on conflict(provider_order_identity_id,claimed_order_id,mode) do update set
    association_state=case when excluded.association_state in ('CONFLICT','UNRESOLVED') then excluded.association_state
      when public.razorpay_claimed_associations.association_state in ('CONFLICT','UNRESOLVED') then public.razorpay_claimed_associations.association_state
      else excluded.association_state end,
    consistent_observation_id=coalesce(excluded.consistent_observation_id,public.razorpay_claimed_associations.consistent_observation_id),
    consistent_at=coalesce(excluded.consistent_at,public.razorpay_claimed_associations.consistent_at);
  select association_state into st from public.razorpay_claimed_associations
    where provider_order_identity_id=po and claimed_order_id=o.id and mode=p_mode;
  if previous_state is distinct from st then
    insert into public.razorpay_association_state_events(association_id,previous_state,next_state,observation_id)
      select id,previous_state,st,obs from public.razorpay_claimed_associations
      where provider_order_identity_id=po and claimed_order_id=o.id and mode=p_mode;
  end if;
  if st='CONFLICT' then
    with prior as materialized (
      select id,association_state from public.razorpay_claimed_associations
      where provider_order_identity_id=po and mode=p_mode and claimed_order_id=any(candidate_ids)
        and association_state<>'CONFLICT'
      order by claimed_order_id for update
    ), changed as (
      update public.razorpay_claimed_associations a set association_state='CONFLICT'
      from prior p where a.id=p.id returning a.id,p.association_state
    )
    insert into public.razorpay_association_state_events(association_id,previous_state,next_state,observation_id)
      select id,association_state,'CONFLICT',obs from changed;
  end if;
  if st in ('CONFLICT','UNRESOLVED') then
    for candidate in select u.order_id from unnest(candidate_ids) as u(order_id) order by u.order_id loop
      c:=public.razorpay_open_review(candidate,p_mode,case when why='MULTIPLE_CAPTURES' then 'MULTIPLE_CAPTURES'
      when why='PAYMENT_ASSOCIATION_CONFLICT' then 'PAYMENT_ASSOCIATION_CONFLICT'
      when why='OBSERVATION_KEY_CONFLICT' then 'OBSERVATION_KEY_CONFLICT' else 'PAYMENT_EVIDENCE_MISMATCH' end,obs,p_evidence_fingerprint);
    end loop;
  end if;
  return jsonb_build_object('recorded',not duplicate_observation,'duplicate',duplicate_observation,
    'associationState',st,'reviewRequired',c is not null,'observationId',obs,'caseId',c);
end; $$;

create function public.razorpay_resolve_review_case(
  p_case_id uuid,p_actor_id uuid,p_resolution_key text,p_resolution_code text,p_resolution_reason text,
  p_resolution_evidence jsonb,p_resolution_fingerprint bytea
) returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.razorpay_review_cases%rowtype; email_value text;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  select email into email_value from public.admin_users where id=p_actor_id and role='owner' and is_active for share;
  if not found then raise exception 'An active Owner is required'; end if;
  if p_resolution_key is null or length(p_resolution_key) not between 1 and 200
    or p_resolution_code not in ('ACKNOWLEDGE','REJECT')
    or p_resolution_reason is null or length(btrim(p_resolution_reason)) not between 10 and 1000
    or p_resolution_evidence is null or jsonb_typeof(p_resolution_evidence)<>'object' or octet_length(p_resolution_fingerprint)<>32
    then raise exception 'Invalid resolution'; end if;
  select * into strict c from public.razorpay_review_cases where id=p_case_id;
  perform public.razorpay_lock_orders(array[c.order_id]);
  select * into strict c from public.razorpay_review_cases where id=p_case_id for update;
  if c.status in ('RESOLVED','REJECTED') then
    if c.resolution_key=p_resolution_key and c.resolution_fingerprint=p_resolution_fingerprint then
      return jsonb_build_object('resolved',true,'duplicate',true,'caseId',c.id);
    end if;
    raise exception 'Review case has a conflicting resolution';
  end if;
  update public.razorpay_review_cases set status=case when p_resolution_code='REJECT' then 'REJECTED' else 'RESOLVED' end,
    resolved_at=now(),resolved_by=p_actor_id,resolution_key=p_resolution_key,resolution_code=p_resolution_code,
    resolution_reason=btrim(p_resolution_reason),resolution_evidence=p_resolution_evidence,
    resolution_fingerprint=p_resolution_fingerprint,updated_at=now() where id=c.id returning * into c;
  insert into public.activity_audit_logs(actor_id,actor_role,actor_email,table_name,record_id,action,after_state)
    values(p_actor_id::text,'owner',email_value,'RazorpayReview',c.id::text,'STATUS_CHANGE',
      jsonb_build_object('status',c.status,'code',p_resolution_code,'reason',btrim(p_resolution_reason),
        'evidence',p_resolution_evidence,'resolutionKey',p_resolution_key));
  return jsonb_build_object('resolved',true,'duplicate',false,'caseId',c.id,'status',c.status);
end; $$;

create function public.razorpay_preflight_owner_table_access(p_owner oid,p_table regclass,p_privilege text)
returns boolean language sql stable set search_path='' as $$
  select pg_catalog.has_table_privilege(p_owner,p_table,p_privilege) and (
    not c.relrowsecurity or (c.relowner=p_owner and not c.relforcerowsecurity)
    or exists(select from pg_catalog.pg_roles r where r.oid=p_owner and r.rolbypassrls)
  ) from pg_catalog.pg_class c where c.oid=p_table
$$;

create function public.razorpay_preflight_owner_column_access(p_owner oid,p_table regclass,p_column text,p_privilege text)
returns boolean language sql stable set search_path='' as $$
  select pg_catalog.has_column_privilege(p_owner,p_table,p_column,p_privilege) and (
    not c.relrowsecurity or (c.relowner=p_owner and not c.relforcerowsecurity)
    or exists(select from pg_catalog.pg_roles r where r.oid=p_owner and r.rolbypassrls)
  ) from pg_catalog.pg_class c where c.oid=p_table
$$;

create function public.razorpay_preflight_owner_ready(p_owner oid,p_contract text)
returns boolean language plpgsql stable set search_path='' as $$
begin
  if p_contract='binding' then
    return public.razorpay_preflight_owner_table_access(p_owner,'public.orders'::regclass,'select')
      and public.razorpay_preflight_owner_table_access(p_owner,'public.orders'::regclass,'update')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.orders'::regclass,'id','select')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.orders'::regclass,'order_number','select')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.orders'::regclass,'razorpay_order_id','select')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.orders'::regclass,'razorpay_order_id','update')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.orders'::regclass,'razorpay_creation_hash','update')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.orders'::regclass,'updated_at','update')
      and public.razorpay_preflight_owner_table_access(p_owner,'public.razorpay_provider_orders'::regclass,'select')
      and public.razorpay_preflight_owner_table_access(p_owner,'public.razorpay_claimed_associations'::regclass,'select');
  elsif p_contract='resolution' then
    return public.razorpay_preflight_owner_table_access(p_owner,'public.admin_users'::regclass,'select')
      and public.razorpay_preflight_owner_table_access(p_owner,'public.admin_users'::regclass,'update')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.admin_users'::regclass,'id','select')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.admin_users'::regclass,'email','select')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.admin_users'::regclass,'role','select')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.admin_users'::regclass,'is_active','select')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.admin_users'::regclass,'id','update')
      and public.razorpay_preflight_owner_table_access(p_owner,'public.razorpay_review_cases'::regclass,'select')
      and public.razorpay_preflight_owner_table_access(p_owner,'public.razorpay_review_cases'::regclass,'update')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.razorpay_review_cases'::regclass,'id','select')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.razorpay_review_cases'::regclass,'status','update')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.razorpay_review_cases'::regclass,'resolved_by','update')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.razorpay_review_cases'::regclass,'resolution_key','update')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.razorpay_review_cases'::regclass,'resolution_code','update')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.razorpay_review_cases'::regclass,'resolution_reason','update')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.razorpay_review_cases'::regclass,'resolution_evidence','update')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.razorpay_review_cases'::regclass,'resolution_fingerprint','update')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.razorpay_review_cases'::regclass,'updated_at','update')
      and public.razorpay_preflight_owner_table_access(p_owner,'public.activity_audit_logs'::regclass,'insert')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.activity_audit_logs'::regclass,'actor_id','insert')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.activity_audit_logs'::regclass,'actor_role','insert')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.activity_audit_logs'::regclass,'actor_email','insert')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.activity_audit_logs'::regclass,'table_name','insert')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.activity_audit_logs'::regclass,'record_id','insert')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.activity_audit_logs'::regclass,'action','insert')
      and public.razorpay_preflight_owner_column_access(p_owner,'public.activity_audit_logs'::regclass,'after_state','insert')
      and pg_catalog.has_function_privilege(p_owner,'public.razorpay_lock_orders(uuid[])','execute');
  elsif p_contract='order_lock_helper' then
    return public.razorpay_preflight_owner_table_access(p_owner,'public.orders'::regclass,'select')
      and public.razorpay_preflight_owner_table_access(p_owner,'public.orders'::regclass,'update');
  end if;
  return false;
end; $$;

do $owner_preflight$
declare binding_owner oid; resolution_owner oid; lock_owner oid;
begin
  select proowner into strict binding_owner from pg_catalog.pg_proc
    where oid='public.checkout_bind_razorpay(text,text,text)'::regprocedure;
  select proowner into strict resolution_owner from pg_catalog.pg_proc
    where oid='public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea)'::regprocedure;
  select proowner into strict lock_owner from pg_catalog.pg_proc
    where oid='public.razorpay_lock_orders(uuid[])'::regprocedure;
  -- This validates effective owner/ACL/RLS access at migration time only.
  -- Later ownership, ACL, role-membership, or RLS-policy changes can invalidate it.
  if not public.razorpay_preflight_owner_ready(binding_owner,'binding')
     or not public.razorpay_preflight_owner_ready(resolution_owner,'resolution')
     or not public.razorpay_preflight_owner_ready(lock_owner,'order_lock_helper') then
    raise exception 'Preserved Razorpay function owner lacks required effective table/RLS privileges';
  end if;
end;
$owner_preflight$;

revoke all on function public.razorpay_observation_storage_key(text,text,bytea),
  public.razorpay_open_review(uuid,text,text,uuid,bytea),
  public.razorpay_record_order_observation(text,text,text,text,bigint,text,text,text,text,bytea,text),
  public.razorpay_record_payment_observation(text,text,text,text,text,bigint,text,text,boolean,text,text,bytea),
  public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea) from public,anon,authenticated;
revoke all on function public.razorpay_preflight_column_matches(regclass,text,regtype,boolean),
  public.razorpay_preflight_constraint_matches(regclass,text,text),
  public.razorpay_preflight_owner_table_access(oid,regclass,text),
  public.razorpay_preflight_owner_column_access(oid,regclass,text,text),
  public.razorpay_preflight_owner_ready(oid,text) from public,anon,authenticated,service_role;
revoke all on function public.razorpay_observation_storage_key(text,text,bytea),
  public.razorpay_open_review(uuid,text,text,uuid,bytea),public.razorpay_lock_orders(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.razorpay_record_order_observation(text,text,text,text,bigint,text,text,text,text,bytea,text),
  public.razorpay_record_payment_observation(text,text,text,text,text,bigint,text,text,boolean,text,text,bytea),
  public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea) to service_role;

commit;
