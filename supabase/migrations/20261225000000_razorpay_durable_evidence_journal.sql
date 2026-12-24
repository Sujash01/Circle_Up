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
  binding_outcome text,
  check (case when observation_kind='PAYMENT' then binding_outcome is null
    else binding_outcome is not null and binding_outcome in ('CREATED_UNBOUND','BIND_FAILED','BIND_AMBIGUOUS','RECONCILED') end),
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
-- R-10: Mode-scoped partial indexes for bounded candidate discovery at scale.
create index idx_rzp_evidence_mode_payment_id on public.razorpay_evidence_observations(mode,observed_payment_id)
  where observed_payment_id is not null;
create index idx_rzp_evidence_mode_provider_id on public.razorpay_evidence_observations(mode,observed_provider_order_id)
  where observed_provider_order_id is not null;

-- Observation state is historical. Both RPCs merge current state monotonically:
-- CLAIMED < CONSISTENT_CLAIM < UNRESOLVED < CONFLICT. REJECTED belongs to cases.
create table public.razorpay_claimed_associations (
  id uuid primary key default gen_random_uuid(), mode text not null,
  provider_order_identity_id uuid not null, claimed_order_id uuid not null references public.orders(id) on delete restrict,
  association_state text not null check (association_state in ('CLAIMED','CONSISTENT_CLAIM','CONFLICT','UNRESOLVED')),
  source text not null, first_observation_id uuid not null references public.razorpay_evidence_observations(id) on delete restrict,
  consistent_observation_id uuid references public.razorpay_evidence_observations(id) on delete restrict,
  created_at timestamptz not null default transaction_timestamp(), consistent_at timestamptz,
  foreign key (provider_order_identity_id,mode) references public.razorpay_provider_orders(id,mode) on delete restrict,
  unique (provider_order_identity_id,claimed_order_id,mode)
);
create table public.razorpay_association_state_events (
  id uuid primary key default gen_random_uuid(), association_id uuid not null references public.razorpay_claimed_associations(id) on delete restrict,
  previous_state text check (previous_state is null or previous_state in ('CLAIMED','CONSISTENT_CLAIM','CONFLICT','UNRESOLVED')),
  next_state text not null check (next_state in ('CLAIMED','CONSISTENT_CLAIM','CONFLICT','UNRESOLVED')),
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
  revision bigint not null default 0 check (revision>=0),
  resolution_key text, resolution_code text, resolution_reason text, resolution_evidence jsonb,
  resolution_fingerprint bytea check (resolution_fingerprint is null or octet_length(resolution_fingerprint)=32),
  constraint razorpay_review_resolution_shape check (
    (status='OPEN' and num_nonnulls(resolved_at,resolved_by,resolution_key,resolution_code,
      resolution_reason,resolution_evidence,resolution_fingerprint)=0)
    or (status in ('RESOLVED','REJECTED') and revision>0
      and resolved_at is not null and resolved_by is not null
      and resolution_key is not null and length(resolution_key) between 1 and 200 and resolution_key ~ '[^[:space:]]'
      and resolution_code is not null and resolution_code=case when status='REJECTED' then 'REJECT' else 'ACKNOWLEDGE' end
      and resolution_reason is not null and length(btrim(resolution_reason)) between 10 and 1000
      and resolution_reason ~ '[^[:space:]]'
      and resolution_evidence is not null and jsonb_typeof(resolution_evidence)='object'
      and resolution_fingerprint is not null)),
  updated_at timestamptz not null default transaction_timestamp(), unique(id,order_id,mode)
);
create unique index uq_rzp_review_open_order on public.razorpay_review_cases(order_id,mode) where status='OPEN';
create index idx_rzp_review_status_time on public.razorpay_review_cases(status,opened_at desc);

-- Reasons/evidence are append-only even when one OPEN case already exists.
create table public.razorpay_review_case_events (
  id uuid primary key default gen_random_uuid(), case_id uuid not null references public.razorpay_review_cases(id) on delete restrict,
  reason text not null check (reason in ('BIND_FAILED','BIND_AMBIGUOUS','MULTIPLE_PROVIDER_ORDERS',
    'PAYMENT_ASSOCIATION_CONFLICT','PAYMENT_EVIDENCE_MISMATCH','MULTIPLE_CAPTURES','OBSERVATION_KEY_CONFLICT','ADDITIONAL_EVIDENCE')),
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
  if not found then return c; end if;
  -- Revision counts distinct evidence links. Closing the case freezes it.
  update public.razorpay_review_cases set revision=revision+1,updated_at=now() where id=c;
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
  if current_provider_id is distinct from p_razorpay_order_id and (
      exists(select from public.razorpay_claimed_associations a
        join public.razorpay_provider_orders p on p.id=a.provider_order_identity_id and p.mode=a.mode
        where p.mode=p_mode and p.provider_order_id=p_razorpay_order_id and a.claimed_order_id<>target_order_id)
      or exists(select from public.razorpay_claimed_associations a
        join public.razorpay_provider_orders p on p.id=a.provider_order_identity_id and p.mode=a.mode
        where p.mode=p_mode and a.claimed_order_id=target_order_id and p.provider_order_id<>p_razorpay_order_id)
    ) then
    raise exception 'Provider binding conflicts with durable evidence';
  end if;
  update public.orders set razorpay_order_id=p_razorpay_order_id,razorpay_creation_hash=null,updated_at=now()
  where id=target_order_id and payment_method='RAZORPAY' and razorpay_mode=p_mode and razorpay_payment_id is null
    and not is_reservation_held and (razorpay_order_id is null or razorpay_order_id=p_razorpay_order_id)
    and status='PENDING' and payment_status='PENDING' and not is_payment_unresolved;
  if not found then raise exception 'Provider binding rejected'; end if;
  return true;
end; $$;

-- Called with the claimed order locked. Both storage-key variants share the
-- same logical identity. A hit must return before allocating any new identity.
create function public.razorpay_observation_retry(
  p_mode text,p_key text,p_fingerprint bytea,p_order uuid,p_provider text,
  p_source text,p_amount bigint,p_currency text,p_status text,
  p_receipt text,p_outcome text,p_payment text,p_payment_order text,p_captured boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  e public.razorpay_evidence_observations%rowtype;
  summary text;
  review public.razorpay_review_cases%rowtype;
begin
  select * into e from public.razorpay_evidence_observations
    where mode=p_mode and original_observation_key=p_key and incoming_fingerprint=p_fingerprint;
  if not found then return null; end if;

  if (p_payment is null and e.observation_kind not in ('ORDER','ASSOCIATION_CONFLICT'))
     or (p_payment is not null and e.observation_kind<>'PAYMENT')
     or row(e.claimed_order_id,e.observed_provider_order_id,e.source,e.observed_amount_paise,
            e.observed_currency,e.observed_provider_status,e.observed_receipt,e.binding_outcome,
            e.observed_payment_id,e.observed_payment_order_id,e.observed_captured)
        is distinct from row(p_order,p_provider,p_source,p_amount,p_currency,p_status,p_receipt,
                             p_outcome,p_payment,p_payment_order,p_captured)
     or not exists(select from public.razorpay_provider_orders p
                   where p.id=e.provider_order_identity_id and p.mode=p_mode and p.provider_order_id=p_provider)
     or (p_payment is null and e.payment_identity_id is not null)
     or (p_payment is not null and not exists(select from public.razorpay_payment_identities i
                   where i.id=e.payment_identity_id and i.mode=p_mode and i.payment_id=p_payment)) then
    raise exception 'Observation retry identity mismatch' using errcode='22023';
  end if;

  select a.association_state into summary from public.razorpay_claimed_associations a
    where a.provider_order_identity_id=e.provider_order_identity_id
      and a.claimed_order_id=p_order and a.mode=p_mode;
  select * into review from public.razorpay_review_cases r
    where r.order_id=p_order and r.mode=p_mode
    order by (r.status='OPEN') desc,r.opened_at desc,r.id desc limit 1;
  return jsonb_build_object('recorded',false,'duplicate',true,'observationState',e.association_state,
    'associationState',coalesce(summary,'UNRESOLVED'),'currentAssociationMissing',summary is null,
    'reviewRequired',summary is null or coalesce(review.status='OPEN',false),
    'caseId',review.id,'reviewCaseId',review.id,'reviewRevision',review.revision,
    'reviewCaseStatus',case when summary is null and review.id is null then 'MISSING_ASSOCIATION' else review.status end,
    case when p_payment is null then 'evidenceId' else 'observationId' end,e.id);
end; $$;
revoke all on function public.razorpay_observation_retry(text,text,bytea,uuid,text,text,bigint,text,text,text,text,text,text,boolean)
  from public,anon,authenticated,service_role;

create function public.razorpay_record_order_observation(
  p_mode text,p_order_number text,p_provider_order_id text,p_receipt text,p_amount_paise bigint,
  p_currency text,p_provider_status text,p_source text,p_observation_key text,p_evidence_fingerprint bytea,
  p_binding_outcome text
) returns jsonb language plpgsql security definer set search_path='' as $$
  declare o public.orders%rowtype; po uuid; obs uuid; assoc uuid; c uuid; st text; why text; retry jsonb;
  v_previous_state text;
  candidate_ids uuid[]; candidate uuid;
  sk text; existing public.razorpay_evidence_observations%rowtype; collision boolean:=false;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  if p_mode is null or p_mode not in ('test','live')
    or p_order_number is null or p_order_number !~ '^ORD-[A-Z0-9-]{6,64}$'
    or p_provider_order_id is null or p_provider_order_id !~ '^order_[A-Za-z0-9_]+$'
    or p_amount_paise is null or p_amount_paise<=0
    or p_currency is null or p_currency !~ '^[A-Z]{3}$'
    or p_observation_key is null or length(p_observation_key) not between 1 and 200
    or p_observation_key !~ '[^[:space:]]'
    or p_evidence_fingerprint is null or octet_length(p_evidence_fingerprint)<>32
    or p_provider_status is null or p_provider_status not in ('created','attempted','paid')
    or p_source is null or p_source not in ('CREATE_RESPONSE','RECEIPT_RECONCILIATION','ORDER_ID_RECONCILIATION')
    or p_binding_outcome is null or p_binding_outcome not in ('CREATED_UNBOUND','BIND_FAILED','BIND_AMBIGUOUS','RECONCILED')
    then raise exception 'Invalid provider-order observation' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_mode||':provider-order:'||p_provider_order_id,0));
  select array_agg(distinct id order by id) into candidate_ids from (
    select id from public.orders where order_number=p_order_number
    union select a.claimed_order_id from public.razorpay_claimed_associations a join public.razorpay_provider_orders x
      on x.id=a.provider_order_identity_id and x.mode=a.mode where x.mode=p_mode and x.provider_order_id=p_provider_order_id
    union select id from public.orders where razorpay_order_id=p_provider_order_id
      and razorpay_mode=p_mode and payment_method='RAZORPAY'
  ) candidates;
  perform public.razorpay_lock_orders(candidate_ids);
  if candidate_ids is distinct from (
    select array_agg(distinct id order by id) from (
      select id from public.orders where order_number=p_order_number
      union select a.claimed_order_id from public.razorpay_claimed_associations a join public.razorpay_provider_orders x
        on x.id=a.provider_order_identity_id and x.mode=a.mode where x.mode=p_mode and x.provider_order_id=p_provider_order_id
      union select id from public.orders where razorpay_order_id=p_provider_order_id
        and razorpay_mode=p_mode and payment_method='RAZORPAY'
    ) recheck_candidates
  ) then
    raise exception 'CANDIDATE_SET_CHANGED_RETRY_REQUIRED' using errcode='40001';
  end if;
  select * into strict o from public.orders where order_number=p_order_number;
  if o.payment_method<>'RAZORPAY' or o.razorpay_mode is distinct from p_mode then raise exception 'Order mode mismatch'; end if;
  retry:=public.razorpay_observation_retry(p_mode,p_observation_key,p_evidence_fingerprint,o.id,
    p_provider_order_id,p_source,p_amount_paise,p_currency,p_provider_status,p_receipt,p_binding_outcome,null,null,null);
  if retry is not null then return retry; end if;
  insert into public.razorpay_provider_orders(mode,provider_order_id) values(p_mode,p_provider_order_id)
    on conflict(mode,provider_order_id) do nothing;
  select id into strict po from public.razorpay_provider_orders where mode=p_mode and provider_order_id=p_provider_order_id for update;
  st:='CLAIMED'; why:=null;
  if p_receipt is distinct from right(o.order_number,40) or p_amount_paise<>o.total_amount or p_currency<>'INR' then
    st:='UNRESOLVED'; why:='ORDER_EVIDENCE_MISMATCH';
  elsif o.razorpay_order_id is not null and o.razorpay_order_id<>p_provider_order_id then
    st:='CONFLICT'; why:='AUTHORITATIVE_PROVIDER_ID_CONFLICT';
  elsif exists(select from public.orders other where other.razorpay_order_id=p_provider_order_id
      and other.razorpay_mode=p_mode and other.payment_method='RAZORPAY' and other.id<>o.id) then
    st:='CONFLICT'; why:='AUTHORITATIVE_PROVIDER_ID_CONFLICT';
  elsif exists(select from public.razorpay_claimed_associations a
      join public.razorpay_provider_orders p on p.id=a.provider_order_identity_id and p.mode=a.mode
      where a.mode=p_mode and a.claimed_order_id=o.id and p.provider_order_id<>p_provider_order_id) then
    st:='CONFLICT'; why:='MULTIPLE_PROVIDER_ORDERS';
  elsif p_source in ('CREATE_RESPONSE','ORDER_ID_RECONCILIATION') and p_provider_status in ('created','attempted','paid') then st:='CONSISTENT_CLAIM';
  end if;
  sk:=public.razorpay_observation_storage_key('obs-v1-',p_observation_key,p_evidence_fingerprint);
  insert into public.razorpay_evidence_observations(mode,original_observation_key,storage_key,incoming_fingerprint,
    source,observation_kind,provider_order_identity_id,claimed_order_id,binding_outcome,observed_receipt,observed_provider_order_id,
    observed_amount_paise,observed_currency,observed_provider_status,association_state,association_reason)
  values(p_mode,p_observation_key,sk,p_evidence_fingerprint,p_source,'ORDER',po,o.id,p_binding_outcome,p_receipt,p_provider_order_id,
    p_amount_paise,p_currency,p_provider_status,st,why) on conflict do nothing returning id into obs;
  if obs is null then
    select * into existing from public.razorpay_evidence_observations
      where mode=p_mode and storage_key=sk;
    -- A true retry already returned under the provider lock. A different
    -- provider can race on the same logical key. Reject it atomically.
    if found and existing.incoming_fingerprint=p_evidence_fingerprint
        and existing.original_observation_key=p_observation_key then
      raise exception 'Observation retry identity mismatch' using errcode='22023';
    end if;
    if found and existing.original_observation_key is distinct from p_observation_key then collision:=true; end if;
    sk:=public.razorpay_observation_storage_key('conflict-v1-',p_observation_key,p_evidence_fingerprint);
    insert into public.razorpay_evidence_observations(mode,original_observation_key,storage_key,incoming_fingerprint,
      source,observation_kind,provider_order_identity_id,claimed_order_id,binding_outcome,observed_receipt,observed_provider_order_id,
      observed_amount_paise,observed_currency,observed_provider_status,association_state,association_reason)
    values(p_mode,p_observation_key,sk,p_evidence_fingerprint,p_source,'ASSOCIATION_CONFLICT',po,o.id,p_binding_outcome,p_receipt,
      p_provider_order_id,p_amount_paise,p_currency,p_provider_status,'CONFLICT',case when collision then 'STORAGE_KEY_COLLISION' else 'OBSERVATION_KEY_CONFLICT' end)
    on conflict(mode,original_observation_key,incoming_fingerprint) do nothing returning id into obs;
    if obs is null then
      raise exception 'Observation retry identity mismatch' using errcode='22023';
    end if;
    if collision then raise exception 'Unexpected observation storage-key collision'; end if;
    st:='CONFLICT'; why:='OBSERVATION_KEY_CONFLICT';
  end if;
  select association_state into v_previous_state from public.razorpay_claimed_associations
    where provider_order_identity_id=po and claimed_order_id=o.id and mode=p_mode;
  insert into public.razorpay_claimed_associations(mode,provider_order_identity_id,claimed_order_id,association_state,source,first_observation_id,consistent_observation_id,consistent_at)
    values(p_mode,po,o.id,st,p_source,obs,case when st='CONSISTENT_CLAIM' then obs end,case when st='CONSISTENT_CLAIM' then now() end)
    on conflict(provider_order_identity_id,claimed_order_id,mode) do update set
      association_state=case
        when 'CONFLICT' in (excluded.association_state,public.razorpay_claimed_associations.association_state) then 'CONFLICT'
        when 'UNRESOLVED' in (excluded.association_state,public.razorpay_claimed_associations.association_state) then 'UNRESOLVED'
        when 'CONSISTENT_CLAIM' in (excluded.association_state,public.razorpay_claimed_associations.association_state) then 'CONSISTENT_CLAIM'
        else 'CLAIMED' end,
      consistent_observation_id=coalesce(excluded.consistent_observation_id,public.razorpay_claimed_associations.consistent_observation_id),
      consistent_at=coalesce(excluded.consistent_at,public.razorpay_claimed_associations.consistent_at);
  select id into strict assoc from public.razorpay_claimed_associations where provider_order_identity_id=po and claimed_order_id=o.id and mode=p_mode;
  select association_state into st from public.razorpay_claimed_associations where id=assoc;
  if v_previous_state is distinct from st then
    insert into public.razorpay_association_state_events(association_id,previous_state,next_state,observation_id)
      values(assoc,v_previous_state,st,obs);
  end if;
  if exists(select from public.razorpay_claimed_associations where provider_order_identity_id=po and mode=p_mode and claimed_order_id<>o.id)
     or exists(select from public.orders other where other.razorpay_order_id=p_provider_order_id
       and other.razorpay_mode=p_mode and other.payment_method='RAZORPAY' and other.id<>o.id)
     or exists(select from public.razorpay_claimed_associations a
       join public.razorpay_provider_orders p on p.id=a.provider_order_identity_id and p.mode=a.mode
       where a.mode=p_mode and a.claimed_order_id=o.id and p.provider_order_id<>p_provider_order_id) then
    st:='CONFLICT'; why:='MULTIPLE_PROVIDER_ORDERS';
    -- All candidate order rows are already locked in UUID order. Record a durable
    -- transition for every affected summary (same provider or same order with multiple providers).
    with prior as materialized (
      select id,association_state from public.razorpay_claimed_associations
      where mode=p_mode and (provider_order_identity_id=po or claimed_order_id=o.id)
        and association_state<>'CONFLICT'
      order by claimed_order_id,provider_order_identity_id for update
    ), changed as (
      update public.razorpay_claimed_associations a set association_state='CONFLICT'
      from prior p where a.id=p.id
      returning a.id,p.association_state as previous_state
    )
    insert into public.razorpay_association_state_events(association_id,previous_state,next_state,observation_id)
      select changed.id,changed.previous_state,'CONFLICT',obs from changed;
    for candidate in select affected_order_id from (
      select claimed_order_id as affected_order_id from public.razorpay_claimed_associations
        where provider_order_identity_id=po and mode=p_mode
      union select id from public.orders where razorpay_order_id=p_provider_order_id
        and razorpay_mode=p_mode and payment_method='RAZORPAY'
      union select o.id
    ) affected_orders order by affected_order_id loop
      c:=public.razorpay_open_review(candidate,p_mode,'MULTIPLE_PROVIDER_ORDERS',obs,p_evidence_fingerprint);
    end loop;
  end if;
  if st in ('CONFLICT','UNRESOLVED') or p_binding_outcome in ('BIND_FAILED','BIND_AMBIGUOUS') then
    c:=public.razorpay_open_review(o.id,p_mode,case
      when why='OBSERVATION_KEY_CONFLICT' then 'OBSERVATION_KEY_CONFLICT'
      when why='MULTIPLE_PROVIDER_ORDERS' then 'MULTIPLE_PROVIDER_ORDERS'
      when st='CONFLICT' then 'PAYMENT_ASSOCIATION_CONFLICT' when st='UNRESOLVED' then 'PAYMENT_EVIDENCE_MISMATCH'
      when p_binding_outcome='BIND_FAILED' then 'BIND_FAILED' else 'BIND_AMBIGUOUS' end,obs,p_evidence_fingerprint);
  elsif exists(select from public.razorpay_review_cases r
               where r.order_id=o.id and r.mode=p_mode and r.status='OPEN') then
    -- Even corroborating evidence changes what the owner is reviewing.
    c:=public.razorpay_open_review(o.id,p_mode,'ADDITIONAL_EVIDENCE',obs,p_evidence_fingerprint);
  end if;
  return jsonb_build_object('recorded',true,'duplicate',false,
    'reviewRevision',(select revision from public.razorpay_review_cases where id=c),
    'associationState',st,'reviewRequired',c is not null,'evidenceId',obs,'caseId',c);
end; $$;

create function public.razorpay_record_payment_observation(
  p_mode text,p_order_number text,p_provider_order_id text,p_payment_id text,p_payment_order_id text,
  p_amount_paise bigint,p_currency text,p_provider_status text,p_captured boolean,p_source text,
  p_observation_key text,p_evidence_fingerprint bytea
) returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype; po uuid; pi uuid; obs uuid; c uuid; candidate uuid; st text:='CLAIMED'; why text; retry jsonb;
  candidate_ids uuid[]; v_previous_state text; current_case_id uuid;
  sk text; existing public.razorpay_evidence_observations%rowtype; storage_collision boolean:=false; multiple_captures boolean:=false;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  if p_mode is null or p_mode not in ('test','live')
    or p_order_number is null or p_order_number !~ '^ORD-[A-Z0-9-]{6,64}$'
    or p_provider_order_id is null or p_provider_order_id !~ '^order_[A-Za-z0-9_]+$'
    or p_amount_paise is null or p_amount_paise<=0
    or p_currency is null or p_currency !~ '^[A-Z]{3}$'
    or p_observation_key is null or length(p_observation_key) not between 1 and 200
    or p_observation_key !~ '[^[:space:]]'
    or p_evidence_fingerprint is null or octet_length(p_evidence_fingerprint)<>32
    or p_payment_id is null or p_payment_id !~ '^pay_[A-Za-z0-9_]+$'
    or p_payment_order_id is null or p_payment_order_id !~ '^order_[A-Za-z0-9_]+$'
    or p_captured is null
    or p_provider_status is null or p_provider_status not in ('created','authorized','captured','refunded','failed')
    or p_source is null or p_source not in ('CAPTURE_RECONCILIATION','BROWSER_VERIFICATION','SIGNED_WEBHOOK')
    then raise exception 'Invalid payment observation' using errcode='22023'; end if;
  if p_payment_order_id is distinct from p_provider_order_id then
    perform pg_advisory_xact_lock(hashtextextended(p_mode||':provider-order:'||least(p_provider_order_id,p_payment_order_id),0));
    perform pg_advisory_xact_lock(hashtextextended(p_mode||':provider-order:'||greatest(p_provider_order_id,p_payment_order_id),0));
  else
    perform pg_advisory_xact_lock(hashtextextended(p_mode||':provider-order:'||p_provider_order_id,0));
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_mode||':payment:'||p_payment_id,0));
  select array_agg(distinct id order by id) into candidate_ids from (
    select id from public.orders where order_number=p_order_number
     union select id from public.orders where razorpay_order_id=p_provider_order_id
       and razorpay_mode=p_mode and payment_method='RAZORPAY'
     union select id from public.orders
       where p_payment_order_id is distinct from p_provider_order_id
         and razorpay_order_id=p_payment_order_id
         and razorpay_mode=p_mode and payment_method='RAZORPAY'
         and (p_captured is true or p_provider_status in ('authorized','captured','refunded'))
     union select e.claimed_order_id from public.razorpay_evidence_observations e
       where e.mode=p_mode and (e.observed_payment_id=p_payment_id or e.observed_provider_order_id=p_provider_order_id)
    union select a.claimed_order_id from public.razorpay_evidence_observations e
      join public.razorpay_claimed_associations a on a.provider_order_identity_id=e.provider_order_identity_id and a.mode=e.mode
       where e.mode=p_mode and (e.observed_payment_id=p_payment_id or e.observed_provider_order_id=p_provider_order_id)
  ) candidates;
  perform public.razorpay_lock_orders(candidate_ids);
  if candidate_ids is distinct from (
    select array_agg(distinct id order by id) from (
      select id from public.orders where order_number=p_order_number
       union select id from public.orders where razorpay_order_id=p_provider_order_id
         and razorpay_mode=p_mode and payment_method='RAZORPAY'
       union select id from public.orders
         where p_payment_order_id is distinct from p_provider_order_id
           and razorpay_order_id=p_payment_order_id
           and razorpay_mode=p_mode and payment_method='RAZORPAY'
           and (p_captured is true or p_provider_status in ('authorized','captured','refunded'))
       union select e.claimed_order_id from public.razorpay_evidence_observations e
         where e.mode=p_mode and (e.observed_payment_id=p_payment_id or e.observed_provider_order_id=p_provider_order_id)
      union select a.claimed_order_id from public.razorpay_evidence_observations e
        join public.razorpay_claimed_associations a on a.provider_order_identity_id=e.provider_order_identity_id and a.mode=e.mode
         where e.mode=p_mode and (e.observed_payment_id=p_payment_id or e.observed_provider_order_id=p_provider_order_id)
    ) recheck_candidates
  ) then
    raise exception 'CANDIDATE_SET_CHANGED_RETRY_REQUIRED' using errcode='40001';
  end if;
  select * into strict o from public.orders where order_number=p_order_number;
  if o.payment_method<>'RAZORPAY' or o.razorpay_mode is distinct from p_mode then raise exception 'Order mode mismatch'; end if;
  retry:=public.razorpay_observation_retry(p_mode,p_observation_key,p_evidence_fingerprint,o.id,
    p_provider_order_id,p_source,p_amount_paise,p_currency,p_provider_status,null,null,p_payment_id,p_payment_order_id,p_captured);
  if retry is not null then return retry; end if;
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
     or exists(select from public.orders other where other.razorpay_order_id=p_provider_order_id
       and other.razorpay_mode=p_mode and other.payment_method='RAZORPAY' and other.id<>o.id) then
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
    -- A true retry already returned under the provider lock. A different
    -- provider can race on the same logical key. Reject it atomically.
    if found and existing.incoming_fingerprint=p_evidence_fingerprint
        and existing.original_observation_key=p_observation_key then
      raise exception 'Observation retry identity mismatch' using errcode='22023';
    end if;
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
      raise exception 'Observation retry identity mismatch' using errcode='22023';
    end if;
    if storage_collision then raise exception 'Unexpected payment observation storage-key collision'; end if;
    st:='CONFLICT'; why:='OBSERVATION_KEY_CONFLICT';
  end if;
  if exists(select from public.razorpay_evidence_observations where payment_identity_id=pi and id<>obs
      and (observed_provider_order_id is distinct from p_provider_order_id or claimed_order_id<>o.id)) then st:='CONFLICT'; why:='PAYMENT_ASSOCIATION_CONFLICT'; end if;
  select association_state into v_previous_state from public.razorpay_claimed_associations
    where provider_order_identity_id=po and claimed_order_id=o.id and mode=p_mode;
  insert into public.razorpay_claimed_associations(mode,provider_order_identity_id,claimed_order_id,association_state,
    source,first_observation_id,consistent_observation_id,consistent_at)
  values(p_mode,po,o.id,st,p_source,obs,case when st='CONSISTENT_CLAIM' then obs end,case when st='CONSISTENT_CLAIM' then now() end)
  on conflict(provider_order_identity_id,claimed_order_id,mode) do update set
    association_state=case
      when 'CONFLICT' in (excluded.association_state,public.razorpay_claimed_associations.association_state) then 'CONFLICT'
      when 'UNRESOLVED' in (excluded.association_state,public.razorpay_claimed_associations.association_state) then 'UNRESOLVED'
      when 'CONSISTENT_CLAIM' in (excluded.association_state,public.razorpay_claimed_associations.association_state) then 'CONSISTENT_CLAIM'
      else 'CLAIMED' end,
    consistent_observation_id=coalesce(excluded.consistent_observation_id,public.razorpay_claimed_associations.consistent_observation_id),
    consistent_at=coalesce(excluded.consistent_at,public.razorpay_claimed_associations.consistent_at);
  select association_state into st from public.razorpay_claimed_associations
    where provider_order_identity_id=po and claimed_order_id=o.id and mode=p_mode;
  if v_previous_state is distinct from st then
    insert into public.razorpay_association_state_events(association_id,previous_state,next_state,observation_id)
      select id,v_previous_state,st,obs from public.razorpay_claimed_associations
      where provider_order_identity_id=po and claimed_order_id=o.id and mode=p_mode;
  end if;
  if st='CONFLICT' then
    with prior as materialized (
      -- The same payment can identify a different provider order. Include those
      -- providers, but do not taint unrelated associations of a candidate order.
      select a.id,a.association_state from public.razorpay_claimed_associations a
      where a.mode=p_mode and a.claimed_order_id=any(candidate_ids)
        and (a.provider_order_identity_id=po or exists (
          select from public.razorpay_evidence_observations e
          where e.mode=p_mode and e.payment_identity_id=pi
            and e.provider_order_identity_id=a.provider_order_identity_id))
        and a.association_state<>'CONFLICT'
      order by a.claimed_order_id,a.provider_order_identity_id for update of a
    ), changed as (
      update public.razorpay_claimed_associations a set association_state='CONFLICT'
      from prior p where a.id=p.id returning a.id,p.association_state
    )
    insert into public.razorpay_association_state_events(association_id,previous_state,next_state,observation_id)
      select changed.id,changed.association_state,'CONFLICT',obs from changed;
  end if;
  if st in ('CONFLICT','UNRESOLVED') then
    for candidate in select u.order_id from unnest(candidate_ids) as u(order_id) order by u.order_id loop
      current_case_id:=public.razorpay_open_review(candidate,p_mode,case when why='MULTIPLE_CAPTURES' then 'MULTIPLE_CAPTURES'
      when why='PAYMENT_ASSOCIATION_CONFLICT' then 'PAYMENT_ASSOCIATION_CONFLICT'
      when why='OBSERVATION_KEY_CONFLICT' then 'OBSERVATION_KEY_CONFLICT' else 'PAYMENT_EVIDENCE_MISMATCH' end,obs,p_evidence_fingerprint);
      -- Report the caller's case regardless of the UUID ordering of affected orders.
      if candidate=o.id then c:=current_case_id; end if;
    end loop;
  elsif exists(select from public.razorpay_review_cases r
               where r.order_id=o.id and r.mode=p_mode and r.status='OPEN') then
    -- Even corroborating evidence changes what the owner is reviewing.
    c:=public.razorpay_open_review(o.id,p_mode,'ADDITIONAL_EVIDENCE',obs,p_evidence_fingerprint);
  end if;
  return jsonb_build_object('recorded',true,'duplicate',false,
    'reviewRevision',(select revision from public.razorpay_review_cases where id=c),
    'associationState',st,'reviewRequired',c is not null,'observationId',obs,'caseId',c);
end; $$;

-- Fresh replay only. Never install beside an unversioned resolver.
do $resolution_signature$
begin
  if exists(select from pg_proc where pronamespace='public'::regnamespace
            and proname='razorpay_resolve_review_case') then
    raise exception 'Existing review resolver requires a reviewed forward migration';
  end if;
end;
$resolution_signature$;

create function public.razorpay_resolve_review_case(
  p_case_id uuid,p_actor_id uuid,p_resolution_key text,p_resolution_code text,p_resolution_reason text,
  p_resolution_evidence jsonb,p_resolution_fingerprint bytea,p_reviewed_revision bigint
) returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.razorpay_review_cases%rowtype; email_value text;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  if p_case_id is null or p_actor_id is null or p_reviewed_revision is null or p_reviewed_revision<1
    or p_resolution_key is null or length(p_resolution_key) not between 1 and 200
    or p_resolution_key !~ '[^[:space:]]'
    or p_resolution_code is null or p_resolution_code not in ('ACKNOWLEDGE','REJECT')
    or p_resolution_reason is null or length(btrim(p_resolution_reason)) not between 10 and 1000
    or p_resolution_reason !~ '[^[:space:]]'
    or p_resolution_evidence is null or jsonb_typeof(p_resolution_evidence)<>'object'
    or p_resolution_fingerprint is null or octet_length(p_resolution_fingerprint)<>32
    then raise exception 'Invalid resolution' using errcode='22023'; end if;
  select email into email_value from public.admin_users where id=p_actor_id and role='owner' and is_active for share;
  if not found then raise exception 'An active Owner is required' using errcode='42501'; end if;
  select * into strict c from public.razorpay_review_cases where id=p_case_id;
  perform public.razorpay_lock_orders(array[c.order_id]);
  select * into strict c from public.razorpay_review_cases where id=p_case_id for update;
  if c.status in ('RESOLVED','REJECTED') then
    if row(c.resolved_by,c.resolution_code,c.resolution_key,c.resolution_fingerprint,
           c.resolution_reason,c.resolution_evidence,c.revision)
       is not distinct from row(p_actor_id,p_resolution_code,p_resolution_key,p_resolution_fingerprint,
           p_resolution_reason,p_resolution_evidence,p_reviewed_revision) then
      return jsonb_build_object('resolved',true,'duplicate',true,'caseId',c.id,
        'status',c.status,'reviewRevision',c.revision);
    end if;
    raise exception 'Review case has a conflicting resolution' using errcode='P0001';
  end if;
  if c.revision<>p_reviewed_revision then
    raise exception 'REVIEW_REFRESH_REQUIRED' using errcode='P0001';
  end if;
  update public.razorpay_review_cases set status=case when p_resolution_code='REJECT' then 'REJECTED' else 'RESOLVED' end,
    resolved_at=now(),resolved_by=p_actor_id,resolution_key=p_resolution_key,resolution_code=p_resolution_code,
    resolution_reason=p_resolution_reason,resolution_evidence=p_resolution_evidence,
    resolution_fingerprint=p_resolution_fingerprint,updated_at=now() where id=c.id returning * into c;
  insert into public.activity_audit_logs(actor_id,actor_role,actor_email,table_name,record_id,action,after_state)
    values(p_actor_id::text,'owner',email_value,'RazorpayReview',c.id::text,'STATUS_CHANGE',
      jsonb_build_object('status',c.status,'code',p_resolution_code,'reason',p_resolution_reason,'reviewRevision',c.revision,
        'evidence',p_resolution_evidence,'resolutionKey',p_resolution_key));
  return jsonb_build_object('resolved',true,'duplicate',false,'caseId',c.id,'status',c.status,'reviewRevision',c.revision);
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
    where oid='public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea,bigint)'::regprocedure;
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

-- Batch 2.2T.2: Hold provenance model (foundation for F-02/F-03) and F-01 review-marker preservation.
-- Hold rows are immutable identities; lifecycle changes append to razorpay_order_hold_events.
-- No owner-clearance or manual release RPC is introduced in this batch (scheduled for Batch 2.2T.3).
create table public.razorpay_order_holds (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  mode text not null check (mode in ('test','live')),
  hold_category text not null check (hold_category in ('GATEWAY_REVIEW','JOURNAL_REVIEW','ASSOCIATION_CONFLICT','BINDING_REVIEW','UNKNOWN_LEGACY')),
  source_operation text not null check (source_operation in ('CHECKOUT_FLAG_REVIEW','OPEN_REVIEW_CASE','ORDER_OBSERVATION','PAYMENT_OBSERVATION','LEGACY_MARKER')),
  source_key text not null check (length(source_key) between 1 and 200 and source_key ~ '[^[:space:]]'),
  source_case_id uuid references public.razorpay_review_cases(id) on delete restrict,
  source_observation_id uuid references public.razorpay_evidence_observations(id) on delete restrict,
  original_reason text not null check (length(btrim(original_reason)) between 1 and 200),
  opened_at timestamptz not null default transaction_timestamp(),
  initial_evidence_revision bigint not null default 1 check (initial_evidence_revision >= 1),
  unique (order_id, source_key)
);
create index idx_rzp_holds_order_mode on public.razorpay_order_holds(order_id, mode, opened_at desc);

create table public.razorpay_order_hold_events (
  id uuid primary key default gen_random_uuid(),
  event_seq bigint generated always as identity not null,
  hold_id uuid not null references public.razorpay_order_holds(id) on delete restrict,
  event_type text not null check (event_type in ('OPENED','REFRESHED','CLEARED_FOR_FULFILLMENT','CLEARED_FOR_RELEASE')),
  source_operation text not null check (length(btrim(source_operation)) between 1 and 100),
  source_observation_id uuid references public.razorpay_evidence_observations(id) on delete restrict,
  evidence_revision bigint not null check (evidence_revision >= 1),
  reason text not null check (length(btrim(reason)) between 1 and 1000),
  actor_id uuid references public.admin_users(id) on delete restrict,
  clearance_key text check (clearance_key is null or (length(clearance_key) between 1 and 200 and clearance_key ~ '[^[:space:]]')),
  clearance_fingerprint bytea check (clearance_fingerprint is null or octet_length(clearance_fingerprint)=32),
  clearance_evidence jsonb check (clearance_evidence is null or jsonb_typeof(clearance_evidence)='object'),
  created_at timestamptz not null default transaction_timestamp(),
  check (
    (event_type in ('OPENED','REFRESHED')
      and num_nonnulls(actor_id,clearance_key,clearance_fingerprint,clearance_evidence)=0)
    or (event_type in ('CLEARED_FOR_FULFILLMENT','CLEARED_FOR_RELEASE')
      and actor_id is not null and clearance_key is not null
      and clearance_fingerprint is not null and clearance_evidence is not null)
  )
);
create unique index uq_rzp_hold_events_lifecycle on public.razorpay_order_hold_events(hold_id, event_type, evidence_revision)
  where event_type in ('OPENED','REFRESHED');
create unique index uq_rzp_hold_events_clearance_key on public.razorpay_order_hold_events(hold_id, clearance_key)
  where clearance_key is not null;
create index idx_rzp_hold_events_hold_time on public.razorpay_order_hold_events(hold_id, event_seq desc);

alter table public.razorpay_order_holds enable row level security;
alter table public.razorpay_order_hold_events enable row level security;
revoke all on public.razorpay_order_holds, public.razorpay_order_hold_events
  from public, anon, authenticated, service_role;

-- Backfill any pre-existing orders with razorpay_review_reason as UNKNOWN_LEGACY holds.
-- Ambiguous/unknown provenance is never classified as safe automatically.
insert into public.razorpay_order_holds(
  order_id, mode, hold_category, source_operation, source_key, original_reason, initial_evidence_revision
)
select o.id,
  coalesce(o.razorpay_mode, 'live'),
  'UNKNOWN_LEGACY',
  'LEGACY_MARKER',
  'legacy-marker:' || coalesce(o.razorpay_mode, 'unknown') || ':' || o.razorpay_review_reason,
  o.razorpay_review_reason,
  1
from public.orders o
where o.razorpay_review_reason is not null
  and o.payment_method = 'RAZORPAY'
on conflict (order_id, source_key) do nothing;

insert into public.razorpay_order_hold_events(
  hold_id, event_type, source_operation, evidence_revision, reason
)
select h.id, 'OPENED', 'LEGACY_MARKER', 1, h.original_reason
from public.razorpay_order_holds h
where h.source_operation = 'LEGACY_MARKER'
on conflict (hold_id, event_type, evidence_revision) where event_type in ('OPENED','REFRESHED') do nothing;

create function public.razorpay_record_order_hold(
  p_order_id uuid,
  p_mode text,
  p_hold_category text,
  p_source_operation text,
  p_source_key text,
  p_source_case_id uuid,
  p_source_observation_id uuid,
  p_reason text,
  p_evidence_revision bigint default 1
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  v_hold_id uuid;
  v_inserted boolean := false;
  v_rev bigint := greatest(coalesce(p_evidence_revision, 1), 1);
begin
  insert into public.razorpay_order_holds(
    order_id, mode, hold_category, source_operation, source_key,
    source_case_id, source_observation_id, original_reason, initial_evidence_revision
  ) values (
    p_order_id, p_mode, p_hold_category, p_source_operation, p_source_key,
    p_source_case_id, p_source_observation_id, p_reason, v_rev
  )
  on conflict (order_id, source_key) do nothing
  returning id into v_hold_id;

  if v_hold_id is not null then
    v_inserted := true;
  else
    select id into strict v_hold_id
    from public.razorpay_order_holds
    where order_id = p_order_id and source_key = p_source_key;
  end if;

  if v_inserted then
    insert into public.razorpay_order_hold_events(
      hold_id, event_type, source_operation, source_observation_id, evidence_revision, reason
    ) values (
      v_hold_id, 'OPENED', p_source_operation, p_source_observation_id, v_rev, p_reason
    )
    on conflict (hold_id, event_type, evidence_revision) where event_type in ('OPENED','REFRESHED') do nothing;
  else
    insert into public.razorpay_order_hold_events(
      hold_id, event_type, source_operation, source_observation_id, evidence_revision, reason
    ) values (
      v_hold_id, 'REFRESHED', p_source_operation, p_source_observation_id, v_rev, p_reason
    )
    on conflict (hold_id, event_type, evidence_revision) where event_type in ('OPENED','REFRESHED') do nothing;
  end if;

  return v_hold_id;
end;
$$;

create function public.razorpay_order_hold_revision(p_order_id uuid)
returns bigint language sql stable security definer set search_path='' as $$
  select coalesce(max(e.event_seq), 0)::bigint
  from public.razorpay_order_holds h
  join public.razorpay_order_hold_events e on e.hold_id = h.id
  where h.order_id = p_order_id;
$$;

create function public.razorpay_active_hold_ids(p_order_id uuid, p_mode text default null)
returns uuid[] language sql stable security definer set search_path='' as $$
  select coalesce(array_agg(h.id order by h.id), '{}'::uuid[])
  from public.razorpay_order_holds h
  where h.order_id = p_order_id
    and (p_mode is null or h.mode = p_mode)
    and coalesce((
      select e.event_type
      from public.razorpay_order_hold_events e
      where e.hold_id = h.id
      order by e.event_seq desc
      limit 1
    ), 'OPENED') not in ('CLEARED_FOR_FULFILLMENT', 'CLEARED_FOR_RELEASE');
$$;

create function public.razorpay_has_active_hold(p_order_id uuid, p_mode text default null)
returns boolean language sql stable security definer set search_path='' as $$
  select cardinality(public.razorpay_active_hold_ids(p_order_id, p_mode)) > 0;
$$;

create function public.razorpay_all_holds_cleared_for(p_order_id uuid, p_event_type text)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.razorpay_order_holds h where h.order_id = p_order_id)
    and not exists(
      select 1 from public.razorpay_order_holds h
      where h.order_id = p_order_id
        and coalesce((
          select e.event_type
          from public.razorpay_order_hold_events e
          where e.hold_id = h.id
          order by e.event_seq desc
          limit 1
        ), 'OPENED') is distinct from p_event_type
    );
$$;

-- Override razorpay_open_review to atomically record/refresh hold provenance alongside the review case.
create or replace function public.razorpay_open_review(p_order_id uuid,p_mode text,p_reason text,p_observation_id uuid,p_fingerprint bytea)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  c uuid;
  v_rev bigint;
  v_cat text;
begin
  insert into public.razorpay_review_cases(order_id,mode) values(p_order_id,p_mode)
    on conflict (order_id,mode) where status='OPEN' do nothing;
  select id into strict c from public.razorpay_review_cases where order_id=p_order_id and mode=p_mode and status='OPEN' for update;
  insert into public.razorpay_review_case_events(case_id,reason,evidence_observation_id,evidence_fingerprint)
    values(c,p_reason,p_observation_id,p_fingerprint) on conflict do nothing;
  if not found then return c; end if;
  -- Revision counts distinct evidence links. Closing the case freezes it.
  update public.razorpay_review_cases set revision=revision+1,updated_at=now() where id=c returning revision into v_rev;
  update public.orders set razorpay_review_reason='UNCERTAIN',updated_at=now()
    where id=p_order_id and razorpay_mode=p_mode and payment_method='RAZORPAY';
  if not found then raise exception 'Review order mode or payment method mismatch'; end if;
  v_cat := case
    when p_reason in ('MULTIPLE_PROVIDER_ORDERS','PAYMENT_ASSOCIATION_CONFLICT') then 'ASSOCIATION_CONFLICT'
    when p_reason in ('BIND_FAILED','BIND_AMBIGUOUS') then 'BINDING_REVIEW'
    else 'JOURNAL_REVIEW'
  end;
  perform public.razorpay_record_order_hold(
    p_order_id, p_mode, v_cat, 'OPEN_REVIEW_CASE', 'review-case:' || c::text,
    c, p_observation_id, p_reason, v_rev
  );
  return c;
end; $$;

-- Override checkout_flag_razorpay_review to lock orders FOR UPDATE and record GATEWAY_REVIEW hold atomically.
create or replace function public.checkout_flag_razorpay_review(p_mode text,p_order_number text,p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_order_id uuid;
begin
  if p_mode is null or p_mode not in ('test','live') or nullif(btrim(p_order_number),'') is null
    or p_reason is null or p_reason not in ('UNCERTAIN','ABANDONED') then raise exception 'Invalid review request'; end if;
  select id into v_order_id from public.orders
    where order_number=p_order_number and razorpay_mode=p_mode and payment_method='RAZORPAY'
    for update;
  if not found then raise exception 'Payment review target is not eligible'; end if;
  update public.orders set razorpay_review_reason=p_reason,razorpay_creation_hash=null,updated_at=now()
    where id=v_order_id and razorpay_mode=p_mode and payment_method='RAZORPAY'
      and status='PENDING' and payment_status='PENDING' and razorpay_payment_id is null;
  if not found then raise exception 'Payment review target is not eligible'; end if;
  perform public.razorpay_record_order_hold(
    v_order_id, p_mode, 'GATEWAY_REVIEW', 'CHECKOUT_FLAG_REVIEW',
    'gateway-flag:' || p_mode || ':' || p_reason, null, null, p_reason, 1
  );
  return true;
end;
$$;
revoke all on function public.checkout_flag_razorpay_review(text,text,text) from public,anon,authenticated;
grant execute on function public.checkout_flag_razorpay_review(text,text,text) to service_role;

-- Batch 2.2T: Authoritative financial reconciliation (R-04) and reservation protection (R-14).
-- Internal helpers are revoked from public, anon, authenticated, and service_role.
create function public.razorpay_has_open_review(p_order_id uuid,p_mode text default null)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from public.razorpay_review_cases r
    where r.order_id=p_order_id
      and (p_mode is null or r.mode=p_mode)
      and r.status='OPEN'
  );
$$;

create function public.razorpay_order_has_blocking_association(p_order_id uuid,p_mode text default null)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from public.razorpay_claimed_associations a
    where a.claimed_order_id=p_order_id
      and (p_mode is null or a.mode=p_mode)
      and a.association_state in ('CONFLICT','UNRESOLVED')
  );
$$;

create function public.razorpay_order_has_blocking_release_evidence(p_order_id uuid,p_mode text)
returns boolean language sql stable security definer set search_path='' as $$
  -- Order-wide fail-closed safeguard for open reviews and active holds (see F-04 documentation).
  select public.razorpay_has_open_review(p_order_id,null)
    or public.razorpay_has_active_hold(p_order_id,null)
    or exists(
      select 1 from public.razorpay_claimed_associations a
      where a.claimed_order_id=p_order_id
        and a.mode=p_mode
        and a.association_state in ('CLAIMED','CONSISTENT_CLAIM','UNRESOLVED','CONFLICT')
    )
    or exists(
      select 1 from public.razorpay_evidence_observations e
      where e.claimed_order_id=p_order_id
        and e.mode=p_mode
        and (
          e.observation_kind in ('PAYMENT','ASSOCIATION_CONFLICT')
          or (e.observation_kind='ORDER' and (
            e.binding_outcome in ('CREATED_UNBOUND','BIND_FAILED','BIND_AMBIGUOUS','RECONCILED')
            or e.association_state in ('CLAIMED','CONSISTENT_CLAIM','UNRESOLVED','CONFLICT')
            or e.observed_provider_status in ('created','attempted','paid')
          ))
          or coalesce(e.observed_captured,false) is true
        )
    );
$$;

-- An unassigned capture is a review item, never an accepted payment.
create function public.razorpay_has_capture_exception(o public.orders)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from public.razorpay_capture_exceptions x where x.mode=o.razorpay_mode
    and (x.claimed_number=o.order_number or x.provider_order_id=o.razorpay_order_id
      or x.payment_id=o.razorpay_payment_id or exists(
        select from public.razorpay_evidence_observations e
        where e.claimed_order_id=o.id and e.mode=x.mode and
          (x.provider_order_id in (e.observed_provider_order_id,e.observed_payment_order_id)
           or e.observed_payment_id=x.payment_id))))
$$;
revoke all on function public.razorpay_has_capture_exception(public.orders) from public,anon,authenticated,service_role;

-- R-04: Surface durable journal reviews, active holds, and blocking associations in the CRM
-- financial summary without clearing independent holds or gateway markers.
do $reconciliation_summary$
declare
  src text := pg_get_functiondef('public.admin_get_order_financial_summary(uuid)'::regprocedure);
  marker text := 'coalesce(v_order.is_payment_unresolved,false) or v_unresolved > 0 or v_order.razorpay_review_reason is not null';
  customer_marker text := E'    ''customerName'',v_order.customer_name,';
  extra_fields text := $fields$    'openReviewCaseCount',(select count(*)::integer from public.razorpay_review_cases r where r.order_id = v_order.id and r.status = 'OPEN'),
    'activeHoldCount',cardinality(public.razorpay_active_hold_ids(v_order.id)),
    'activeHoldIds',to_jsonb(public.razorpay_active_hold_ids(v_order.id)),
    'holdRevision',public.razorpay_order_hold_revision(v_order.id),
    'hasActiveHold',public.razorpay_has_active_hold(v_order.id),
    'hasOpenJournalReview',public.razorpay_has_open_review(v_order.id),
    'hasBlockingAssociation',(public.razorpay_order_has_blocking_association(v_order.id) and not public.razorpay_all_holds_cleared_for(v_order.id,'CLEARED_FOR_FULFILLMENT')),
    'gatewayReviewReason',v_order.razorpay_review_reason,
    'isPaymentUnresolved',coalesce(v_order.is_payment_unresolved,false),
    'isReservationHeld',coalesce(v_order.is_reservation_held,false),
    'reservationHeldReason',v_order.reservation_held_reason,
    'hasCaptureException',public.razorpay_has_capture_exception(v_order),
    'fulfillmentBlocked',
      (coalesce(v_order.is_payment_unresolved,false)
       or coalesce(v_order.is_reservation_held,false)
       or v_order.reservation_held_reason is not null
       or public.razorpay_has_capture_exception(v_order)
       or public.razorpay_has_active_hold(v_order.id)
       or public.razorpay_has_open_review(v_order.id)
       or (v_order.razorpay_review_reason is not null and not public.razorpay_all_holds_cleared_for(v_order.id,'CLEARED_FOR_FULFILLMENT'))
       or (public.razorpay_order_has_blocking_association(v_order.id) and not public.razorpay_all_holds_cleared_for(v_order.id,'CLEARED_FOR_FULFILLMENT'))),
    'customerName',v_order.customer_name,$fields$;
begin
  src := replace(src,chr(13),'');
  customer_marker := replace(customer_marker,chr(13),'');
  extra_fields := replace(extra_fields,chr(13),'');
  if strpos(src,marker)=0 or strpos(src,customer_marker)=0 then
    raise exception 'Unexpected admin_get_order_financial_summary definition for R-04 reconciliation';
  end if;
  src := replace(src,marker,marker
    ||' or public.razorpay_has_capture_exception(v_order)'
    ||' or public.razorpay_has_active_hold(v_order.id)'
    ||' or public.razorpay_has_open_review(v_order.id)'
    ||' or public.razorpay_order_has_blocking_association(v_order.id)');
  src := replace(src,customer_marker,extra_fields);
  if strpos(src,'hasOpenJournalReview')=0 or strpos(src,'hasActiveHold')=0 or strpos(src,'fulfillmentBlocked')=0 then
    raise exception 'Could not safely apply R-04 financial reconciliation summary update';
  end if;
  execute src;
end;
$reconciliation_summary$;

-- F-01 & R-04: Verified capture remains recordable when reviews/holds exist,
-- and must NEVER automatically clear razorpay_review_reason (UNCERTAIN, ABANDONED, or legacy).
do $capture_preserve_review$
declare
  src text := pg_get_functiondef('public.checkout_record_razorpay(text,text,text,bigint,text,text,text,text)'::regprocedure);
  clear_marker text := 'amount_paid_paise=p_amount,razorpay_review_reason=null,updated_at=now()';
  clear_replacement text := 'amount_paid_paise=p_amount,razorpay_review_reason=coalesce(razorpay_review_reason,case when public.razorpay_has_open_review(o.id) or public.razorpay_has_active_hold(o.id) then ''UNCERTAIN'' else null end),updated_at=now()';
  fresh_return_marker text := 'return jsonb_build_object(''fresh'',fresh,''order'',jsonb_build_object(';
  fresh_return_replacement text := 'return jsonb_build_object(''fresh'',fresh,''requiresReview'',(public.razorpay_has_open_review(o.id) or public.razorpay_has_active_hold(o.id) or o.razorpay_review_reason is not null),''order'',jsonb_build_object(';
  dup_return_marker text := 'return jsonb_build_object(''fresh'',false,''order'',jsonb_build_object(';
  dup_return_replacement text := 'return jsonb_build_object(''fresh'',false,''requiresReview'',(public.razorpay_has_open_review(o.id) or public.razorpay_has_active_hold(o.id) or o.razorpay_review_reason is not null),''order'',jsonb_build_object(';
begin
  src := replace(src,chr(13),'');
  if strpos(src,clear_marker)=0
    or strpos(src,fresh_return_marker)=0
    or strpos(src,dup_return_marker)=0 then
    raise exception 'Unexpected checkout_record_razorpay definition for F-01 review preservation';
  end if;
  src := replace(src,clear_marker,clear_replacement);
  src := replace(src,fresh_return_marker,fresh_return_replacement);
  src := replace(src,dup_return_marker,dup_return_replacement);
  if strpos(src,'razorpay_review_reason=null')>0
    or strpos(src,'public.razorpay_has_active_hold(o.id)')=0 then
    raise exception 'Could not safely apply F-01 capture review-preservation update';
  end if;
  execute src;
end;
$capture_preserve_review$;

-- R-04: Fulfillment eligibility requires verified payment evidence plus absence
-- of active holds, open journal reviews, gateway review markers, inventory holds, and
-- unresolved/conflicting durable associations. ACKNOWLEDGE/REJECT never clear these.
create or replace function public.inventory_fulfillment_payment_verified(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders%rowtype;
  v_payment_count integer;
  v_verified_amount bigint;
begin
  select * into o from public.orders where id=p_order_id for update;
  if not found or o.payment_status is distinct from 'PAID'
    or o.total_amount <= 0 or o.amount_paid_paise is distinct from o.total_amount
    or coalesce(o.is_payment_unresolved,false)
    or coalesce(o.is_reservation_held,false)
    or o.reservation_held_reason is not null
    or public.razorpay_has_active_hold(o.id)
    or public.razorpay_has_open_review(o.id)
    or (o.razorpay_review_reason is not null and not public.razorpay_all_holds_cleared_for(o.id,'CLEARED_FOR_FULFILLMENT'))
    or (public.razorpay_order_has_blocking_association(o.id) and not public.razorpay_all_holds_cleared_for(o.id,'CLEARED_FOR_FULFILLMENT'))
    or public.razorpay_has_capture_exception(o)
    or public.inventory_has_unsettled_payment(o.id,false)
    or exists(select from public.refunds where order_id=o.id
      and status in ('REQUESTED','APPROVED','PENDING_SETTLEMENT','COMPLETED','PENDING','PROCESSED')) then
    return false;
  end if;

  if o.payment_method='RAZORPAY' then
    if o.razorpay_mode is null or o.razorpay_mode not in ('test','live')
      or o.razorpay_order_id is null or o.razorpay_payment_id is null then
      return false;
    end if;
    select count(*) into v_payment_count from public.payment_records
      where order_id=o.id and status in ('CAPTURED','REFUNDED');
    if v_payment_count<>1 or not exists(
      select from public.payment_records pr where pr.order_id=o.id
        and pr.payment_id=o.razorpay_payment_id and pr.gateway_order_id=o.razorpay_order_id
        and pr.payment_method='RAZORPAY' and pr.amount_paise=o.total_amount
        and pr.currency='INR' and pr.status='CAPTURED'
        and pr.evidence_class='GATEWAY_VERIFIED' and not pr.is_unresolved
    ) then
      return false;
    end if;
    return true;
  end if;

  if o.payment_method not in ('WHATSAPP_UPI','WHATSAPP_BANK_TRANSFER','CASH_ON_DELIVERY')
    or o.razorpay_order_id is not null or o.razorpay_payment_id is not null then
    return false;
  end if;
  select count(*),coalesce(sum(pr.amount_paise),0) into v_payment_count,v_verified_amount
    from public.payment_records pr where pr.order_id=o.id
      and pr.payment_method=o.payment_method and pr.currency='INR'
      and pr.status='CAPTURED' and pr.evidence_class='ADMIN_ATTESTED'
      and not pr.is_unresolved;
  if v_payment_count=0 or v_verified_amount<>o.total_amount
    or exists(select from public.payment_records pr where pr.order_id=o.id
      and pr.status in ('CAPTURED','REFUNDED')
      and not (pr.payment_method=o.payment_method and pr.currency='INR'
        and pr.status='CAPTURED' and pr.evidence_class='ADMIN_ATTESTED'
        and not pr.is_unresolved)) then
    return false;
  end if;
  return true;
end;
$$;

-- R-14: Re-evaluate durable journal evidence and active holds while holding the internal order row lock.
-- Preserves all existing auth-rejection, token, binding, payment, and coupon protections.
create or replace function public.checkout_release_denied_creation(
  p_mode text,p_order_number text,p_creation_token uuid,p_receipt text,p_rejection text,p_matching_orders integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  o public.orders;
begin
  if p_mode is null or p_mode not in ('test','live') or nullif(btrim(p_order_number),'') is null
    or p_creation_token is null or p_receipt is distinct from right(p_order_number,40)
    or p_rejection is distinct from 'AUTHENTICATION_FAILED' or p_matching_orders is distinct from 0
    then raise exception 'Invalid rejection evidence'; end if;
  select * into strict o from public.orders where order_number=p_order_number for update;
  if o.payment_method <> 'RAZORPAY' or o.status <> 'PENDING' or o.payment_status <> 'PENDING'
    or o.razorpay_mode is distinct from p_mode or o.razorpay_review_reason is not null
    or o.razorpay_creation_hash is distinct from sha256(convert_to(p_creation_token::text,'UTF8'))
    or o.is_reservation_held is not false or o.reservation_held_reason is not null
    or public.coupon_order_has_unpaid_evidence(o) is not true
    or o.razorpay_order_id is not null or o.razorpay_payment_id is not null
    or exists(select from public.payment_records where order_id=o.id)
    or exists(select from public.order_cancellation_reconciliations where order_id=o.id)
    or exists(select from public.razorpay_capture_exceptions x where x.mode=p_mode and x.claimed_number=o.order_number)
    or public.razorpay_order_has_blocking_release_evidence(o.id,p_mode) then
    raise exception 'Cannot release this payment reservation';
  end if;
  if public.inventory_release_order(o.id,'Provider rejected order creation','razorpay') is null then
    raise exception 'Inventory requires review';
  end if;
  -- The cancellation trigger restores only a matching, previously debited coupon.
  update public.orders set status='CANCELLED', razorpay_creation_hash=null, updated_at=now() where id=o.id;
  if (o.promo_code is not null and not exists(select from public.coupon_redemptions
        where order_id=o.id and redemption_status='RESTORED' and restored_at is not null))
    or exists(select from public.coupon_redemption_reviews where order_id=o.id)
    then raise exception 'Coupon restoration requires review'; end if;
  return true;
end;
$$;

-- Batch 2.2T.3 (F-02): Audited owner clearance for verified paid-order fulfillment recovery.
-- Historical observations, associations, review decisions, and orders.razorpay_review_reason stay immutable.
create function public.razorpay_owner_clear_fulfillment(
  p_order_id uuid,
  p_mode text,
  p_actor_id uuid,
  p_hold_ids uuid[],
  p_reviewed_revision bigint,
  p_clearance_key text,
  p_clearance_reason text,
  p_clearance_evidence jsonb,
  p_clearance_fingerprint bytea
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  o public.orders%rowtype;
  v_email text;
  v_sorted_holds uuid[];
  v_active_holds uuid[];
  v_current_rev bigint;
  v_dup_count integer;
  v_matching_dup integer;
  v_payment_count integer;
  v_hold_id uuid;
  v_distinct_captured integer;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  if p_order_id is null or p_mode is null or p_mode not in ('test','live')
    or p_actor_id is null
    or p_hold_ids is null or cardinality(p_hold_ids) = 0
    or array_ndims(p_hold_ids) is distinct from 1
    or cardinality(p_hold_ids) <> (select count(distinct x) from unnest(p_hold_ids) x)
    or p_reviewed_revision is null or p_reviewed_revision < 1
    or p_clearance_key is null or length(p_clearance_key) not between 1 and 200
    or p_clearance_key !~ '[^[:space:]]'
    or p_clearance_reason is null or length(btrim(p_clearance_reason)) not between 10 and 1000
    or p_clearance_reason !~ '[^[:space:]]'
    or p_clearance_evidence is null or jsonb_typeof(p_clearance_evidence) <> 'object'
    or p_clearance_fingerprint is null or octet_length(p_clearance_fingerprint) <> 32 then
    raise exception 'Invalid fulfillment clearance parameters' using errcode = '22023';
  end if;

  select email into v_email from public.admin_users where id = p_actor_id and role = 'owner' and is_active for share;
  if not found then raise exception 'An active Owner is required' using errcode = '42501'; end if;

  select * into o from public.orders where id = p_order_id and payment_method = 'RAZORPAY' for update;
  if not found or o.razorpay_mode is distinct from p_mode then
    raise exception 'Clearance target order not found or mode mismatch' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct x order by x), '{}'::uuid[]) into v_sorted_holds
  from unnest(p_hold_ids) as x where x is not null;

  -- Check idempotent retry on clearance_key for this order.
  select count(*), count(*) filter (
      where e.event_type = 'CLEARED_FOR_FULFILLMENT'
        and e.actor_id = p_actor_id
        and e.clearance_fingerprint = p_clearance_fingerprint
        and e.reason = p_clearance_reason
        and e.clearance_evidence = p_clearance_evidence
        and e.evidence_revision = p_reviewed_revision
    )
    into v_dup_count, v_matching_dup
  from public.razorpay_order_hold_events e
  join public.razorpay_order_holds h on h.id = e.hold_id
  where h.order_id = o.id and e.clearance_key = p_clearance_key;

  if v_dup_count > 0 then
    if v_dup_count = v_matching_dup and v_dup_count = cardinality(v_sorted_holds)
       and not exists (
         select 1 from unnest(v_sorted_holds) as tid
         where not exists (
           select 1 from public.razorpay_order_hold_events e2
           where e2.hold_id = tid and e2.clearance_key = p_clearance_key
         )
       ) then
      return jsonb_build_object(
        'cleared', true, 'duplicate', true, 'orderId', o.id,
        'scope', 'CLEARED_FOR_FULFILLMENT', 'clearanceKey', p_clearance_key,
        'clearedHoldCount', v_dup_count, 'reviewedRevision', p_reviewed_revision
      );
    end if;
    raise exception 'Clearance key has a conflicting decision' using errcode = 'P0001';
  end if;

  v_current_rev := public.razorpay_order_hold_revision(o.id);
  v_active_holds := public.razorpay_active_hold_ids(o.id, null);
  if v_current_rev is distinct from p_reviewed_revision
     or v_active_holds is distinct from v_sorted_holds then
    raise exception 'REVIEW_REFRESH_REQUIRED' using errcode = 'P0001';
  end if;

  if public.razorpay_has_open_review(o.id, null) then
    raise exception 'Open journal review must be closed before fulfillment clearance' using errcode = 'P0001';
  end if;

  -- Enforce all payment, refund, and independent hold requirements.
  if o.payment_status is distinct from 'PAID'
    or o.total_amount <= 0 or o.amount_paid_paise is distinct from o.total_amount
    or coalesce(o.is_payment_unresolved, false)
    or coalesce(o.is_reservation_held, false)
    or o.reservation_held_reason is not null
    or o.razorpay_order_id is null or o.razorpay_payment_id is null
    or public.razorpay_has_capture_exception(o)
    or public.inventory_has_unsettled_payment(o.id, false)
    or exists(select 1 from public.refunds where order_id = o.id
      and status in ('REQUESTED','APPROVED','PENDING_SETTLEMENT','COMPLETED','PENDING','PROCESSED')) then
    raise exception 'Order does not satisfy verified payment and hold prerequisites for fulfillment clearance' using errcode = 'P0001';
  end if;

  select count(*) into v_payment_count from public.payment_records where order_id = o.id and status in ('CAPTURED','REFUNDED');
  if v_payment_count <> 1 or not exists (
    select 1 from public.payment_records pr
    where pr.order_id = o.id and pr.payment_id = o.razorpay_payment_id
      and pr.gateway_order_id = o.razorpay_order_id and pr.payment_method = 'RAZORPAY'
      and pr.amount_paise = o.total_amount and pr.currency = 'INR'
      and pr.status = 'CAPTURED' and pr.evidence_class = 'GATEWAY_VERIFIED'
      and not pr.is_unresolved
  ) then
    raise exception 'Authoritative verified capture record is required for fulfillment clearance' using errcode = 'P0001';
  end if;

  select count(distinct e.observed_payment_id) into v_distinct_captured
  from public.razorpay_evidence_observations e
  where e.mode = p_mode and e.claimed_order_id = o.id
    and e.observed_provider_status = 'captured' and e.observed_captured is true
    and e.observed_payment_id is not null;
  if v_distinct_captured > 1 then
    raise exception 'Unresolved competing captured payments block fulfillment clearance' using errcode = 'P0001';
  end if;

  foreach v_hold_id in array v_sorted_holds loop
    insert into public.razorpay_order_hold_events(
      hold_id, event_type, source_operation, evidence_revision, reason,
      actor_id, clearance_key, clearance_fingerprint, clearance_evidence
    ) values (
      v_hold_id, 'CLEARED_FOR_FULFILLMENT', 'OWNER_CLEAR_FULFILLMENT', p_reviewed_revision,
      p_clearance_reason, p_actor_id, p_clearance_key, p_clearance_fingerprint, p_clearance_evidence
    );
  end loop;

  insert into public.activity_audit_logs(actor_id,actor_role,actor_email,table_name,record_id,action,after_state)
  values(p_actor_id::text,'owner',v_email,'RazorpayHoldClearance',o.id::text,'STATUS_CHANGE',
    jsonb_build_object(
      'scope','CLEARED_FOR_FULFILLMENT','mode',p_mode,'holdIds',to_jsonb(v_sorted_holds),
      'reviewedRevision',p_reviewed_revision,'clearanceKey',p_clearance_key,
      'reason',p_clearance_reason,'evidence',p_clearance_evidence
    ));

  return jsonb_build_object(
    'cleared', true, 'duplicate', false, 'orderId', o.id,
    'scope', 'CLEARED_FOR_FULFILLMENT', 'clearanceKey', p_clearance_key,
    'clearedHoldCount', cardinality(v_sorted_holds), 'reviewedRevision', p_reviewed_revision
  );
end;
$$;

-- W-01..06. Trace both claimed and returned provider IDs, including shared
-- payment identities. UNION visits each node once even with cyclic claims.
create function public.razorpay_release_component(p_order_id uuid,p_mode text)
returns text[] language sql stable security definer set search_path='' as $$
  with recursive links as materialized (
    select distinct 'o:'||claimed_order_id as a, unnest(array[observed_provider_order_id,
      observed_payment_order_id,observed_payment_id]) as b
      from public.razorpay_evidence_observations where mode=p_mode
    union select 'o:'||id,unnest(array[razorpay_order_id,razorpay_payment_id])
      from public.orders where razorpay_mode=p_mode
    union select provider_order_id,payment_id from public.checkout_gateway_events where mode=p_mode
    union select provider_order_id,payment_id from public.razorpay_capture_exceptions where mode=p_mode
    union select 'o:'||o.id,x.provider_order_id from public.razorpay_capture_exceptions x
      join public.orders o on o.order_number=x.claimed_number and o.razorpay_mode=x.mode where x.mode=p_mode
    union select 'o:'||p.order_id,unnest(array[p.gateway_order_id,p.payment_id])
      from public.payment_records p join public.orders o on o.id=p.order_id where o.razorpay_mode=p_mode
  ), edges as (
    select a,b from links where a is not null and b is not null
    union all select b,a from links where a is not null and b is not null
  ), nodes(k) as (
    select 'o:'||p_order_id
    union select e.b from nodes n join edges e on e.a=n.k
  )
  select array_agg(k order by k) from nodes
$$;
revoke all on function public.razorpay_release_component(uuid,text) from public,anon,authenticated,service_role;

-- Existing provider observations cannot prove closure. Preserve the owner
-- review contract but reject every release until a supported proof exists.
create function public.razorpay_owner_release_unpaid_order(
  p_order_id uuid,
  p_mode text,
  p_actor_id uuid,
  p_hold_ids uuid[],
  p_reviewed_revision bigint,
  p_clearance_key text,
  p_clearance_reason text,
  p_clearance_evidence jsonb,
  p_clearance_fingerprint bytea
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  o public.orders%rowtype;
  v_email text;
  v_sorted_holds uuid[];
  v_active_holds uuid[];
  v_current_rev bigint;
  component text[];
  identity_key text;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  if p_order_id is null or p_mode is null or p_mode not in ('test','live')
    or p_actor_id is null
    or p_hold_ids is null or cardinality(p_hold_ids) = 0
    or array_ndims(p_hold_ids) is distinct from 1
    or cardinality(p_hold_ids) <> (select count(distinct x) from unnest(p_hold_ids) x)
    or p_reviewed_revision is null or p_reviewed_revision < 1
    or p_clearance_key is null or length(p_clearance_key) not between 1 and 200
    or p_clearance_key !~ '[^[:space:]]'
    or p_clearance_reason is null or length(btrim(p_clearance_reason)) not between 10 and 1000
    or p_clearance_reason !~ '[^[:space:]]'
    or p_clearance_evidence is null or jsonb_typeof(p_clearance_evidence) <> 'object'
    or p_clearance_fingerprint is null or octet_length(p_clearance_fingerprint) <> 32 then
    raise exception 'Invalid release clearance parameters' using errcode = '22023';
  end if;

  select email into v_email from public.admin_users where id = p_actor_id and role = 'owner' and is_active for share;
  if not found then raise exception 'An active Owner is required' using errcode = '42501'; end if;

  component := public.razorpay_release_component(p_order_id,p_mode);
  -- The component is sorted. Take provider locks before payment locks,
  -- matching both observation RPCs, then verify discovery after row locking.
  foreach identity_key in array component loop
    if starts_with(identity_key,'order_') then
      perform pg_advisory_xact_lock(hashtextextended(p_mode||':provider-order:'||identity_key,0));
    end if;
  end loop;
  foreach identity_key in array component loop
    if starts_with(identity_key,'pay_') then
      perform pg_advisory_xact_lock(hashtextextended(p_mode||':payment:'||identity_key,0));
    end if;
  end loop;
  perform public.razorpay_lock_orders(array(
    select substr(k,3)::uuid from unnest(component) k where k like 'o:%'
      and exists(select from public.orders where id=substr(k,3)::uuid)
  ));
  if component is distinct from public.razorpay_release_component(p_order_id,p_mode) then
    raise exception 'CANDIDATE_SET_CHANGED_RETRY_REQUIRED' using errcode='40001';
  end if;
  select * into o from public.orders where id = p_order_id and payment_method = 'RAZORPAY' for update;
  if not found or o.razorpay_mode is distinct from p_mode then
    raise exception 'Release target order not found or mode mismatch' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct x order by x), '{}'::uuid[]) into v_sorted_holds
  from unnest(p_hold_ids) as x where x is not null;

  v_current_rev := public.razorpay_order_hold_revision(o.id);
  v_active_holds := public.razorpay_active_hold_ids(o.id, null);
  if v_current_rev is distinct from p_reviewed_revision
     or v_active_holds is distinct from v_sorted_holds then
    raise exception 'REVIEW_REFRESH_REQUIRED' using errcode = 'P0001';
  end if;

  if public.razorpay_has_open_review(o.id, null) then
    raise exception 'Open journal review must be closed before release authorization' using errcode = 'P0001';
  end if;

  if o.status <> 'PENDING' or o.payment_status <> 'PENDING'
    or o.amount_paid_paise <> 0 or o.razorpay_payment_id is not null
    or coalesce(o.is_payment_unresolved, false)
    or coalesce(o.is_reservation_held, false)
    or o.reservation_held_reason is not null
    or exists (select 1 from public.payment_records where order_id = o.id)
    or exists (select 1 from public.order_cancellation_reconciliations where order_id = o.id) then
    raise exception 'Order is not eligible for unpaid reservation release' using errcode = 'P0001';
  end if;

  if exists (
    select from public.razorpay_evidence_observations e where e.mode=p_mode
      and ('o:'||e.claimed_order_id)=any(component)
      and (e.payment_identity_id is not null or e.observed_captured
        or e.observed_provider_status in ('attempted','authorized','captured','refunded','paid'))
  ) or exists (
    select from public.checkout_gateway_events g where g.mode=p_mode
      and (g.provider_order_id=any(component) or g.payment_id=any(component))
  ) or exists (
    select from public.razorpay_capture_exceptions x where x.mode=p_mode
      and (x.provider_order_id=any(component) or x.payment_id=any(component))
  ) or exists (
    select from public.payment_records pr where ('o:'||pr.order_id)=any(component)
  ) then
    raise exception 'PAYMENT_ACTIVITY_REQUIRES_REVIEW';
  end if;

  if o.razorpay_order_id is null or cardinality(component)<>2
    or exists (
      select from public.razorpay_evidence_observations e
      where e.claimed_order_id=o.id and e.mode=p_mode and (
        e.observed_provider_order_id is distinct from o.razorpay_order_id
        or e.observed_receipt is distinct from right(o.order_number,40)
        or e.observed_currency is distinct from 'INR'
        or e.observed_amount_paise is distinct from o.total_amount
        or e.observed_at > clock_timestamp()))
    or not exists (
      select from public.razorpay_evidence_observations e
      where e.claimed_order_id=o.id and e.mode=p_mode and e.observation_kind='ORDER' and e.observed_provider_status='created'
        and e.source in ('ORDER_ID_RECONCILIATION','RECEIPT_RECONCILIATION')
        and e.observed_at between clock_timestamp()-interval '15 minutes' and clock_timestamp()
    ) then
    raise exception 'DEFINITIVE_NON_PAYMENT_EVIDENCE_REQUIRED';
  end if;
  -- observed_at is ingestion time only. No trusted provider verification
  -- timestamp or irreversible order-closure proof is available in this contract.
  raise exception 'PROVIDER_CLOSURE_UNVERIFIED';
end;
$$;

revoke all on function public.razorpay_record_order_hold(uuid,text,text,text,text,uuid,uuid,text,bigint),
  public.razorpay_order_hold_revision(uuid),
  public.razorpay_active_hold_ids(uuid,text),
  public.razorpay_all_holds_cleared_for(uuid,text),
  public.razorpay_has_active_hold(uuid,text),
  public.razorpay_has_open_review(uuid,text),
  public.razorpay_order_has_blocking_association(uuid,text),
  public.razorpay_order_has_blocking_release_evidence(uuid,text),
  public.inventory_fulfillment_payment_verified(uuid)
  from public,anon,authenticated,service_role;
revoke all on function public.razorpay_owner_clear_fulfillment(uuid,text,uuid,uuid[],bigint,text,text,jsonb,bytea),
  public.razorpay_owner_release_unpaid_order(uuid,text,uuid,uuid[],bigint,text,text,jsonb,bytea)
  from public,anon,authenticated;
grant execute on function public.razorpay_owner_clear_fulfillment(uuid,text,uuid,uuid[],bigint,text,text,jsonb,bytea),
  public.razorpay_owner_release_unpaid_order(uuid,text,uuid,uuid[],bigint,text,text,jsonb,bytea)
  to service_role;
revoke all on function public.checkout_release_denied_creation(text,text,uuid,text,text,integer)
  from public,anon,authenticated;
grant execute on function public.checkout_release_denied_creation(text,text,uuid,text,text,integer)
  to service_role;

revoke all on function public.razorpay_observation_storage_key(text,text,bytea),
  public.razorpay_open_review(uuid,text,text,uuid,bytea),
  public.razorpay_record_order_observation(text,text,text,text,bigint,text,text,text,text,bytea,text),
  public.razorpay_record_payment_observation(text,text,text,text,text,bigint,text,text,boolean,text,text,bytea),
  public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea,bigint) from public,anon,authenticated;
revoke all on function public.razorpay_preflight_column_matches(regclass,text,regtype,boolean),
  public.razorpay_preflight_constraint_matches(regclass,text,text),
  public.razorpay_preflight_owner_table_access(oid,regclass,text),
  public.razorpay_preflight_owner_column_access(oid,regclass,text,text),
  public.razorpay_preflight_owner_ready(oid,text) from public,anon,authenticated,service_role;
revoke all on function public.razorpay_observation_storage_key(text,text,bytea),
  public.razorpay_open_review(uuid,text,text,uuid,bytea),public.razorpay_lock_orders(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.razorpay_record_order_observation(text,text,text,text,bigint,text,text,text,text,bytea,text),
  public.razorpay_record_payment_observation(text,text,text,text,text,bigint,text,text,boolean,text,text,bytea),
  public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea,bigint) to service_role;

-- Superseded by checkout_bind_razorpay, which serializes against the journal.
revoke all on function public.storefront_attach_razorpay_order_id(text,text)
  from public,anon,authenticated,service_role;

commit;
