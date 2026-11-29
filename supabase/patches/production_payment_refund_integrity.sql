begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

do $$
begin
  if to_regclass('public.orders') is null
    or to_regclass('public.payment_records') is null
    or to_regclass('public.refunds') is null
    or to_regclass('public.order_returns') is null
    or to_regclass('public.order_return_items') is null
    or to_regclass('public.order_items') is null
    or to_regclass('public.admin_users') is null
    or to_regclass('public.activity_audit_logs') is null then
    raise exception 'Payment/refund integrity prerequisites are missing; no changes were applied.';
  end if;
end;
$$;

alter table public.refunds
  add column if not exists payment_record_id uuid references public.payment_records(id) on delete restrict,
  add column if not exists razorpay_payment_id text,
  add column if not exists razorpay_refund_id text,
  add column if not exists idempotency_key text,
  add column if not exists provider_status text,
  add column if not exists error_message text,
  add column if not exists settlement_evidence jsonb,
  add column if not exists is_unresolved boolean not null default false,
  add column if not exists retry_count integer not null default 0,
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists approved_by text,
  add column if not exists requested_by text,
  add column if not exists requested_at timestamptz,
  add column if not exists approval_reason text,
  add column if not exists rejected_by text,
  add column if not exists rejection_reason text,
  add column if not exists settled_by text,
  add column if not exists settlement_reference text,
  add column if not exists settlement_reason text,
  add column if not exists settled_at timestamptz,
  add column if not exists source_return_id uuid references public.order_returns(id) on delete restrict;

alter table public.refunds drop constraint if exists refunds_order_id_fkey;
alter table public.refunds add constraint refunds_order_id_fkey
  foreign key (order_id) references public.orders(id) on delete restrict not valid;
alter table public.refunds validate constraint refunds_order_id_fkey;

do $$
declare
  v_constraint record;
begin
  for v_constraint in
    select conname
    from pg_constraint
    where conrelid = 'public.orders'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%payment_status%'
  loop
    execute format('alter table public.orders drop constraint %I',v_constraint.conname);
  end loop;
end;
$$;
alter table public.orders add constraint chk_orders_payment_status_financial_lifecycle
  check (payment_status in (
    'PENDING','PARTIALLY_PAID','PAID','FAILED','PARTIALLY_REFUNDED','REFUNDED'
  )) not valid;
alter table public.orders validate constraint chk_orders_payment_status_financial_lifecycle;

create unique index if not exists uq_refunds_razorpay_refund_id
  on public.refunds (razorpay_refund_id) where razorpay_refund_id is not null;

do $$
begin
  if exists (
    select 1
    from public.refunds
    where nullif(regexp_replace(btrim(settlement_reference), '[[:space:]]+', '', 'g'), '') is not null
    group by upper(regexp_replace(btrim(settlement_reference), '[[:space:]]+', '', 'g'))
    having count(*) > 1
  ) then
    raise exception 'Duplicate normalized settlement references exist; reconcile them before applying the financial patch.';
  end if;
end;
$$;
create unique index if not exists uq_refunds_settlement_reference_normalized
  on public.refunds (
    (upper(regexp_replace(btrim(settlement_reference), '[[:space:]]+', '', 'g')))
  )
  where nullif(regexp_replace(btrim(settlement_reference), '[[:space:]]+', '', 'g'), '') is not null;

alter table public.payment_records enable row level security;
revoke all on public.payment_records from public, anon, authenticated, service_role;
grant select on public.payment_records to service_role;
alter table public.refunds enable row level security;
revoke all on public.refunds from public, anon, authenticated, service_role;
grant select on public.refunds to service_role;

alter table public.refunds drop constraint if exists refunds_status_check;
alter table public.refunds add constraint refunds_status_check
  check (status in (
    'REQUESTED', 'APPROVED', 'PENDING_SETTLEMENT', 'COMPLETED',
    'FAILED', 'REJECTED', 'PENDING', 'PROCESSED'
  )) not valid;
alter table public.refunds validate constraint refunds_status_check;

alter table public.refunds drop constraint if exists chk_refunds_completed_requires_evidence;
create or replace function public.fn_has_meaningful_json_object(p_value jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_value jsonb;
begin
  if p_value is null or jsonb_typeof(p_value) <> 'object' or p_value = '{}'::jsonb then
    return false;
  end if;
  for v_value in select value from jsonb_each(p_value)
  loop
    if v_value not in ('null'::jsonb, '""'::jsonb, '{}'::jsonb, '[]'::jsonb) then
      return true;
    end if;
  end loop;
  return false;
end;
$$;
revoke all on function public.fn_has_meaningful_json_object(jsonb) from public, anon, authenticated, service_role;
alter table public.refunds add constraint chk_refunds_completed_requires_evidence
  check (
    status <> 'COMPLETED'
    or (
      nullif(btrim(settlement_reference), '') is not null
      and public.fn_has_meaningful_json_object(settlement_evidence)
    )
  ) not valid;
alter table public.refunds validate constraint chk_refunds_completed_requires_evidence;

alter table public.order_items
  add column if not exists discount_amount_paise bigint;

alter table public.order_items
  drop constraint if exists chk_order_items_discount_amount_paise;
alter table public.order_items
  add constraint chk_order_items_discount_amount_paise
  check (
    discount_amount_paise is null
    or (
      discount_amount_paise >= 0
      and discount_amount_paise <= price::numeric * quantity
    )
  ) not valid;
alter table public.order_items
  validate constraint chk_order_items_discount_amount_paise;

create or replace function public.fn_protect_order_item_discount_evidence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.discount_amount_paise is not null then
      raise exception '%', jsonb_build_object(
        'code','ORDER_ITEM_DISCOUNT_EVIDENCE_IMMUTABLE',
        'message','An order item with recorded discount evidence cannot be deleted.'
      )::text using errcode = '22023';
    end if;
    return old;
  end if;

  if old.discount_amount_paise is not null then
    if new.discount_amount_paise is distinct from old.discount_amount_paise
      or new.price is distinct from old.price
      or new.quantity is distinct from old.quantity then
      raise exception '%', jsonb_build_object(
        'code','ORDER_ITEM_DISCOUNT_EVIDENCE_IMMUTABLE',
        'message','Recorded line discount, price, and quantity are immutable.'
      )::text using errcode = '22023';
    end if;
  elsif new.discount_amount_paise is not null and pg_catalog.pg_trigger_depth() < 2 then
    raise exception '%', jsonb_build_object(
      'code','ORDER_ITEM_DISCOUNT_EVIDENCE_IMMUTABLE',
      'message','Per-item discount evidence can only be recorded by the checkout allocation trigger.'
    )::text using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.fn_protect_order_item_discount_evidence()
  from public, anon, authenticated, service_role;
drop trigger if exists trg_protect_order_item_discount_evidence on public.order_items;
create trigger trg_protect_order_item_discount_evidence
  before update or delete on public.order_items
  for each row execute function public.fn_protect_order_item_discount_evidence();

create or replace function public.fn_protect_order_discount_evidence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (
    new.subtotal is distinct from old.subtotal
    or new.discount_amount is distinct from old.discount_amount
    or new.total_amount is distinct from old.total_amount
    or new.promo_code is distinct from old.promo_code
  ) and exists (
    select 1 from public.order_items oi
    where oi.order_id = old.id and oi.discount_amount_paise is not null
  ) then
    raise exception '%', jsonb_build_object(
      'code','ORDER_DISCOUNT_EVIDENCE_IMMUTABLE',
      'message','Order totals and coupon scope cannot change after per-item discount evidence is recorded.'
    )::text using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.fn_protect_order_discount_evidence()
  from public, anon, authenticated, service_role;
drop trigger if exists trg_protect_order_discount_evidence on public.orders;
create trigger trg_protect_order_discount_evidence
  before update of subtotal, discount_amount, total_amount, promo_code on public.orders
  for each row execute function public.fn_protect_order_discount_evidence();

create or replace function public.fn_allocate_order_item_discount_evidence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_applies_to text := 'ALL';
  v_applicable_products jsonb := '[]'::jsonb;
  v_line_count bigint;
  v_allocated_count bigint;
  v_line_gross numeric;
  v_eligible_subtotal numeric;
  v_allocated_discount numeric;
begin
  select * into v_order from public.orders where id = new.id for update;
  if not found then
    raise exception 'Discount allocation order disappeared before commit.';
  end if;

  select count(*), coalesce(sum(oi.price::numeric * oi.quantity),0),
    count(*) filter (where oi.discount_amount_paise is not null),
    coalesce(sum(oi.discount_amount_paise),0)
  into v_line_count, v_line_gross, v_allocated_count, v_allocated_discount
  from public.order_items oi where oi.order_id = v_order.id;

  if v_line_count = 0 then
    if v_order.discount_amount <> 0 then
      raise exception '%', jsonb_build_object(
        'code','DISCOUNT_ALLOCATION_EVIDENCE_UNAVAILABLE',
        'message','An order discount cannot be recorded without immutable order item lines.'
      )::text using errcode = '22023';
    end if;
    return new;
  end if;

  if v_line_gross <> v_order.subtotal then
    raise exception '%', jsonb_build_object(
      'code','DISCOUNT_ALLOCATION_EVIDENCE_UNAVAILABLE',
      'message','Order item totals do not match the recorded subtotal; checkout was rolled back.'
    )::text using errcode = '22023';
  end if;

  if v_allocated_count > 0 then
    if v_allocated_count = v_line_count and v_allocated_discount = v_order.discount_amount then
      return new;
    end if;
    raise exception '%', jsonb_build_object(
      'code','DISCOUNT_ALLOCATION_EVIDENCE_UNAVAILABLE',
      'message','Order item discount evidence is incomplete or inconsistent.'
    )::text using errcode = '22023';
  end if;

  if v_order.discount_amount > 0 then
    if nullif(btrim(v_order.promo_code),'') is null then
      raise exception '%', jsonb_build_object(
        'code','DISCOUNT_ALLOCATION_EVIDENCE_UNAVAILABLE',
        'message','The order discount has no persisted coupon scope; checkout was rolled back.'
      )::text using errcode = '22023';
    end if;

    select coalesce(to_jsonb(c)->>'applies_to','ALL'),
      coalesce(to_jsonb(c)->'applicable_product_ids','[]'::jsonb)
    into v_applies_to, v_applicable_products
    from public.coupons c
    where upper(c.code) = upper(btrim(v_order.promo_code))
    for update;
    if not found then
      raise exception '%', jsonb_build_object(
        'code','DISCOUNT_ALLOCATION_EVIDENCE_UNAVAILABLE',
        'message','The order coupon scope is unavailable; checkout was rolled back.'
      )::text using errcode = '22023';
    end if;
    if v_applies_to not in ('ALL','SPECIFIC_PRODUCTS')
      or (v_applies_to = 'SPECIFIC_PRODUCTS'
        and jsonb_typeof(v_applicable_products) <> 'array') then
      raise exception '%', jsonb_build_object(
        'code','DISCOUNT_ALLOCATION_EVIDENCE_UNAVAILABLE',
        'message','The order coupon scope cannot be safely allocated; checkout was rolled back.'
      )::text using errcode = '22023';
    end if;
  end if;

  select coalesce(sum(oi.price::numeric * oi.quantity),0)
  into v_eligible_subtotal
  from public.order_items oi
  where oi.order_id = v_order.id
    and (
      v_order.discount_amount = 0
      or v_applies_to = 'ALL'
      or v_applicable_products ? oi.product_id::text
    );
  if v_order.discount_amount > v_eligible_subtotal then
    raise exception '%', jsonb_build_object(
      'code','DISCOUNT_ALLOCATION_EVIDENCE_UNAVAILABLE',
      'message','The recorded order discount exceeds its eligible item subtotal; checkout was rolled back.'
    )::text using errcode = '22023';
  end if;

  with line_shares as (
    select oi.id,
      (oi.price::numeric * oi.quantity) as gross_paise,
      (
        v_order.discount_amount = 0
        or v_applies_to = 'ALL'
        or v_applicable_products ? oi.product_id::text
      ) as is_eligible
    from public.order_items oi
    where oi.order_id = v_order.id
  ),
  exact_shares as (
    select id, is_eligible,
      case
        when is_eligible and v_order.discount_amount > 0
          then v_order.discount_amount::numeric * gross_paise / v_eligible_subtotal
        else 0::numeric
      end as exact_paise
    from line_shares
  ),
  floored_shares as (
    select id, is_eligible, exact_paise,
      floor(exact_paise)::bigint as base_paise
    from exact_shares
  ),
  ranked_shares as (
    select id, is_eligible, base_paise,
      row_number() over (
        order by case when is_eligible then exact_paise - base_paise else -1 end desc, id
      ) as remainder_rank,
      sum(base_paise) over () as base_total
    from floored_shares
  )
  update public.order_items oi
  set discount_amount_paise = r.base_paise
    + case
        when r.is_eligible
          and r.remainder_rank <= v_order.discount_amount - r.base_total then 1
        else 0
      end
  from ranked_shares r
  where oi.id = r.id;

  return new;
end;
$$;
revoke all on function public.fn_allocate_order_item_discount_evidence()
  from public, anon, authenticated, service_role;
drop trigger if exists trg_orders_allocate_item_discount_evidence on public.orders;
create constraint trigger trg_orders_allocate_item_discount_evidence
  after insert on public.orders
  deferrable initially deferred
  for each row execute function public.fn_allocate_order_item_discount_evidence();

create or replace function public.fn_order_return_discount_eligibility(p_return_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_return public.order_returns%rowtype;
  v_order public.orders%rowtype;
  v_order_items_gross numeric;
  v_line_discount_total numeric;
  v_has_missing_discount_evidence boolean;
  v_has_over_returned_quantity boolean;
  v_eligible_amount bigint;
begin
  select * into v_return from public.order_returns where id = p_return_id;
  if not found then
    return jsonb_build_object(
      'eligibleAmountPaise',null,
      'manualReconciliationRequired',true
    );
  end if;
  select * into v_order from public.orders where id = v_return.order_id;
  if not found then
    return jsonb_build_object(
      'eligibleAmountPaise',null,
      'manualReconciliationRequired',true
    );
  end if;

  select coalesce(sum(oi.price::numeric * oi.quantity),0),
    coalesce(sum(oi.discount_amount_paise),0),
    coalesce(bool_or(oi.discount_amount_paise is null),false)
  into v_order_items_gross,v_line_discount_total,v_has_missing_discount_evidence
  from public.order_items oi
  where oi.order_id = v_order.id;

  if v_order_items_gross <> coalesce(v_order.subtotal,0)
    or (
      v_order.discount_amount > 0
      and (
        v_has_missing_discount_evidence
        or v_line_discount_total <> v_order.discount_amount
      )
    )
    or (
      not v_has_missing_discount_evidence
      and v_line_discount_total <> v_order.discount_amount
    ) then
    return jsonb_build_object(
      'eligibleAmountPaise',null,
      'manualReconciliationRequired',true
    );
  end if;

  select exists (
    select 1
    from public.order_return_items ri
    join public.order_items oi on oi.id = ri.order_item_id
    cross join lateral (
      select coalesce(sum(prior_ri.quantity),0)::bigint as units_before
      from public.order_returns prior_return
      join public.order_return_items prior_ri on prior_ri.return_id = prior_return.id
      where prior_ri.order_item_id = oi.id
        and (prior_return.created_at,prior_return.id) < (v_return.created_at,v_return.id)
    ) prior
    where ri.return_id = v_return.id
      and prior.units_before + ri.quantity > oi.quantity
  ) into v_has_over_returned_quantity;
  if v_has_over_returned_quantity then
    return jsonb_build_object(
      'eligibleAmountPaise',null,
      'manualReconciliationRequired',true
    );
  end if;

  select coalesce(sum(
    floor(
      (
        oi.price::numeric * oi.quantity
        - coalesce(oi.discount_amount_paise,0)
      ) / oi.quantity
    )::bigint * ri.quantity
    + greatest(
      0,
      least(
        prior.units_before + ri.quantity,
        mod(
          oi.price::numeric * oi.quantity - coalesce(oi.discount_amount_paise,0),
          oi.quantity
        )::bigint
      )
      - least(
        prior.units_before,
        mod(
          oi.price::numeric * oi.quantity - coalesce(oi.discount_amount_paise,0),
          oi.quantity
        )::bigint
      )
    )
  ),0)::bigint
  into v_eligible_amount
  from public.order_return_items ri
  join public.order_items oi on oi.id = ri.order_item_id
  cross join lateral (
    select coalesce(sum(prior_ri.quantity),0)::bigint as units_before
    from public.order_returns prior_return
    join public.order_return_items prior_ri on prior_ri.return_id = prior_return.id
    where prior_ri.order_item_id = oi.id
      and (prior_return.created_at,prior_return.id) < (v_return.created_at,v_return.id)
  ) prior
  where ri.return_id = v_return.id;

  return jsonb_build_object(
    'eligibleAmountPaise',coalesce(v_eligible_amount,0),
    'manualReconciliationRequired',false
  );
end;
$$;
revoke all on function public.fn_order_return_discount_eligibility(uuid)
  from public, anon, authenticated, service_role;

create unique index if not exists uq_refunds_idempotency_key
  on public.refunds (idempotency_key) where idempotency_key is not null;
create index if not exists idx_refunds_source_return_id
  on public.refunds (source_return_id) where source_return_id is not null;
create index if not exists idx_payment_records_order_status
  on public.payment_records (order_id, status, is_unresolved);

create or replace function public.fn_enforce_payment_status_transitions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status is distinct from old.status and not (
    (old.status = 'CREATED' and new.status in ('AUTHORIZED', 'CAPTURED', 'FAILED'))
    or (old.status = 'AUTHORIZED' and new.status in ('CAPTURED', 'FAILED'))
    or (old.status = 'CAPTURED' and new.status = 'REFUNDED')
  ) then
    raise exception '%', jsonb_build_object(
      'code', 'INVALID_PAYMENT_TRANSITION',
      'message', format('Payment cannot transition from %s to %s.', old.status, new.status)
    )::text using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_payment_status_transitions on public.payment_records;
create trigger trg_payment_status_transitions
  before update of status on public.payment_records
  for each row execute function public.fn_enforce_payment_status_transitions();
revoke all on function public.fn_enforce_payment_status_transitions() from public, anon, authenticated, service_role;

create or replace function public.fn_enforce_refund_transitions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status is distinct from old.status and not (
    (old.status in ('REQUESTED', 'PENDING') and new.status in ('APPROVED', 'REJECTED'))
    or (old.status = 'APPROVED' and new.status in ('PENDING_SETTLEMENT', 'REJECTED'))
    or (old.status = 'PENDING_SETTLEMENT' and new.status in ('COMPLETED', 'FAILED'))
    or (old.status = 'FAILED' and new.status = 'PENDING_SETTLEMENT')
    or (old.status in ('REQUESTED','APPROVED','PENDING') and new.status = 'PROCESSED'
        and new.razorpay_refund_id is not null)
  ) then
    raise exception '%', jsonb_build_object(
      'code', 'INVALID_REFUND_TRANSITION',
      'message', format('Refund cannot transition from %s to %s.', old.status, new.status)
    )::text using errcode = '22023';
  end if;
  if old.status in ('COMPLETED', 'PROCESSED', 'REJECTED') and new.status is distinct from old.status then
    raise exception '%', jsonb_build_object(
      'code', 'REFUND_TERMINAL_STATE',
      'message', 'Completed, processed, and rejected refunds are terminal.'
    )::text using errcode = '22023';
  end if;
  if new.amount_paise is distinct from old.amount_paise
    or new.order_id is distinct from old.order_id
    or new.idempotency_key is distinct from old.idempotency_key
    or new.source_return_id is distinct from old.source_return_id
    or new.payment_record_id is distinct from old.payment_record_id then
    raise exception '%', jsonb_build_object(
      'code', 'REFUND_IDENTITY_IMMUTABLE',
      'message', 'Refund amount, order, idempotency key, payment, and return linkage are immutable.'
    )::text using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_refund_transitions on public.refunds;
create trigger trg_refund_transitions
  before update on public.refunds
  for each row execute function public.fn_enforce_refund_transitions();
revoke all on function public.fn_enforce_refund_transitions() from public, anon, authenticated, service_role;

create or replace function public.admin_verify_order_payment(
  p_order_ref text,
  p_utr_number text,
  p_payment_proof_url text,
  p_confirmed_amount_paise bigint,
  p_bank_statement_confirmed boolean,
  p_verification_reason text,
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
  v_payment public.payment_records%rowtype;
  v_actor_role text;
  v_ref text;
  v_confirmed bigint;
  v_outstanding bigint;
  v_settled bigint;
  v_has_unresolved boolean;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','Payment verification is not authorized.')::text using errcode = '42501';
  end if;
  select role into v_actor_role from public.admin_users
    where id::text = btrim(p_actor_id) and is_active = true;
  if v_actor_role is distinct from 'owner' then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','An active Owner is required.')::text using errcode = '42501';
  end if;
  if p_bank_statement_confirmed is not true
    or p_verification_reason is null or length(btrim(p_verification_reason)) < 10
    or p_confirmed_amount_paise is null or p_confirmed_amount_paise <= 0
    or p_utr_number is null or length(btrim(p_utr_number)) < 6 then
    raise exception '%', jsonb_build_object(
      'code','PAYMENT_EVIDENCE_INSUFFICIENT',
      'message','Confirm the bank or cash receipt independently, provide a reference, a positive paise amount, and a verification reason of at least 10 characters.'
    )::text using errcode = '22023';
  end if;

  select * into v_order from public.orders
    where id::text = lower(btrim(p_order_ref)) or order_number = upper(btrim(p_order_ref))
    for update;
  if not found then
    raise exception '%', jsonb_build_object('code','ORDER_NOT_FOUND','message','Order was not found.')::text using errcode = 'P0002';
  end if;
  if upper(coalesce(v_order.payment_method, '')) not in
    ('WHATSAPP_UPI', 'WHATSAPP_BANK_TRANSFER', 'CASH_ON_DELIVERY') then
    raise exception '%', jsonb_build_object('code','INVALID_MANUAL_PAYMENT_METHOD','message','Only manual UPI, bank transfer, or cash-on-delivery receipts can be attested.')::text using errcode = 'P0001';
  end if;
  if v_order.status in ('CANCELLED', 'RETURNED', 'REFUNDED') then
    raise exception '%', jsonb_build_object('code','INVALID_PAYMENT_ORDER_STATE','message','Payment cannot be added to a terminal order.')::text using errcode = 'P0001';
  end if;

  perform 1 from public.payment_records
    where order_id = v_order.id order by id for update;
  select * into v_payment from public.payment_records
    where payment_id = btrim(p_utr_number) for update;
  if found then
    if v_payment.order_id <> v_order.id or v_payment.amount_paise <> p_confirmed_amount_paise then
      raise exception '%', jsonb_build_object('code','PAYMENT_REFERENCE_COLLISION','message','This payment reference is already recorded with different order or amount details.')::text using errcode = '22023';
    end if;
    if v_payment.status = 'CAPTURED' and not v_payment.is_unresolved then
      select coalesce(sum(amount_paise),0) into v_confirmed
        from public.payment_records
        where order_id = v_order.id and status in ('CAPTURED','REFUNDED') and not is_unresolved;
      select coalesce(sum(amount_paise),0) into v_settled from public.refunds
        where order_id = v_order.id
          and (status = 'COMPLETED'
            or (status = 'PROCESSED' and (settlement_evidence is not null or razorpay_refund_id is not null)));
      select exists (
        select 1 from public.payment_records
        where order_id = v_order.id and (is_unresolved or status in ('CREATED','AUTHORIZED'))
      ) into v_has_unresolved;
      update public.orders set amount_paid_paise = v_confirmed,
        payment_status = case when v_settled >= v_confirmed and v_settled > 0 then 'REFUNDED'
          when v_settled > 0 then 'PARTIALLY_REFUNDED'
          when v_confirmed >= total_amount then 'PAID'
          when v_confirmed > 0 then 'PARTIALLY_PAID' else 'PENDING' end,
        is_payment_unresolved = v_has_unresolved, updated_at = now()
        where id = v_order.id returning * into v_order;
      return jsonb_build_object('order',to_jsonb(v_order),'payment',to_jsonb(v_payment),'idempotent',true);
    end if;
    if v_payment.status <> 'CAPTURED' then
      raise exception '%', jsonb_build_object(
        'code','PAYMENT_REFERENCE_COLLISION',
        'message','This reference belongs to a payment record that is not confirmed. Resolve that record through reconciliation before reusing the reference.'
      )::text using errcode = '22023';
    end if;
    select coalesce(sum(amount_paise),0) into v_confirmed
      from public.payment_records
      where order_id = v_order.id and status in ('CAPTURED','REFUNDED') and not is_unresolved;
    v_outstanding := greatest(coalesce(v_order.total_amount,0) - v_confirmed, 0);
    if v_payment.amount_paise > v_outstanding then
      raise exception '%', jsonb_build_object(
        'code','PAYMENT_EXCEEDS_OUTSTANDING',
        'message',format('The unresolved payment exceeds the remaining order balance of %s paise.',v_outstanding)
      )::text using errcode = '22023';
    end if;
    update public.payment_records set is_unresolved = false, verified_at = now(),
      evidence = coalesce(evidence,'{}'::jsonb) || jsonb_build_object(
        'ownerReconciliationReason',btrim(p_verification_reason),
        'ownerReconciledAt',now(),
        'ownerReconciledBy',p_actor_email
      ), updated_at = now()
      where id = v_payment.id returning * into v_payment;
  else
    select coalesce(sum(amount_paise),0) into v_confirmed
      from public.payment_records
      where order_id = v_order.id and status in ('CAPTURED','REFUNDED') and not is_unresolved;
    v_outstanding := greatest(coalesce(v_order.total_amount,0) - v_confirmed, 0);
    if p_confirmed_amount_paise > v_outstanding then
      raise exception '%', jsonb_build_object(
        'code','PAYMENT_EXCEEDS_OUTSTANDING',
        'message',format('The payment exceeds the remaining order balance of %s paise.',v_outstanding)
      )::text using errcode = '22023';
    end if;
    insert into public.payment_records (
      order_id,payment_id,payment_method,amount_paise,currency,status,evidence_class,
      captured_at,verified_at,evidence,is_unresolved
    ) values (
      v_order.id,btrim(p_utr_number),v_order.payment_method,p_confirmed_amount_paise,'INR','CAPTURED',
      'ADMIN_ATTESTED',now(),now(),
      jsonb_build_object(
        'reference',btrim(p_utr_number),
        'proof',nullif(btrim(coalesce(p_payment_proof_url,'')),''),
        'verificationReason',btrim(p_verification_reason),
        'confirmationSource','OWNER_CONFIRMED_BANK_STATEMENT_OR_CASH_RECEIPT',
        'actor',p_actor_email,'actorId',p_actor_id,'confirmedAt',now()
      ),false
    ) returning * into v_payment;
  end if;

  select coalesce(sum(amount_paise),0) into v_confirmed
    from public.payment_records
    where order_id = v_order.id and status in ('CAPTURED','REFUNDED') and not is_unresolved;
  select coalesce(sum(amount_paise),0) into v_settled from public.refunds
    where order_id = v_order.id
      and (status = 'COMPLETED'
        or (status = 'PROCESSED' and (settlement_evidence is not null or razorpay_refund_id is not null)));
  select exists (
    select 1 from public.payment_records
    where order_id = v_order.id and (is_unresolved or status in ('CREATED','AUTHORIZED'))
  ) into v_has_unresolved;
  update public.orders set
    amount_paid_paise = v_confirmed,
    payment_status = case when v_settled >= v_confirmed and v_settled > 0 then 'REFUNDED'
      when v_settled > 0 then 'PARTIALLY_REFUNDED'
      when v_confirmed >= total_amount then 'PAID'
      when v_confirmed > 0 then 'PARTIALLY_PAID' else 'PENDING' end,
    status = case when status = 'PENDING' and v_confirmed >= total_amount then 'CONFIRMED' else status end,
    utr_number = coalesce(nullif(btrim(p_utr_number),''),utr_number),
    payment_proof_url = coalesce(nullif(btrim(p_payment_proof_url),''),payment_proof_url),
    is_payment_unresolved = v_has_unresolved,
    updated_at = now()
    where id = v_order.id returning * into v_order;

  insert into public.activity_audit_logs
    (actor_id,actor_email,actor_role,table_name,record_id,action,before_state,after_state,ip_address,user_agent)
  values
    (p_actor_id,p_actor_email,v_actor_role,'Payment',v_payment.id::text,'STATUS_CHANGE',
     jsonb_build_object('orderNumber',v_order.order_number),
     jsonb_build_object('event','PAYMENT_CONFIRMED','orderNumber',v_order.order_number,'paymentId',v_payment.id,
       'reference',v_payment.payment_id,'amountPaise',v_payment.amount_paise,
       'confirmedTotalPaise',v_confirmed,'verificationReason',btrim(p_verification_reason)),
     p_ip_address,left(coalesce(p_user_agent,''),1024));

  return jsonb_build_object('order',to_jsonb(v_order),'payment',to_jsonb(v_payment),'idempotent',false);
end;
$$;

create or replace function public.admin_request_order_refund(
  p_order_ref text,
  p_amount_paise bigint,
  p_reason text,
  p_idempotency_key text,
  p_source_return_id uuid,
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
  v_existing public.refunds%rowtype;
  v_refund public.refunds%rowtype;
  v_actor_role text;
  v_captured bigint;
  v_committed bigint;
  v_return_eligible bigint;
  v_return_committed bigint;
  v_return_evidence jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','Refund request is not authorized.')::text using errcode = '42501';
  end if;
  select role into v_actor_role from public.admin_users
    where id::text = btrim(p_actor_id) and is_active = true;
  if v_actor_role is distinct from 'owner' then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','An active Owner is required.')::text using errcode = '42501';
  end if;
  if p_amount_paise is null or p_amount_paise <= 0
    or p_reason is null or length(btrim(p_reason)) < 5
    or p_idempotency_key is null or length(btrim(p_idempotency_key)) < 10 then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','A positive paise amount, a reason of at least 5 characters, and an idempotency key are required.')::text using errcode = '22023';
  end if;

  select * into v_order from public.orders
    where id::text = lower(btrim(p_order_ref)) or order_number = upper(btrim(p_order_ref))
    for update;
  if not found then
    raise exception '%', jsonb_build_object('code','ORDER_NOT_FOUND','message','Order was not found.')::text using errcode = 'P0002';
  end if;
  perform 1 from public.payment_records where order_id = v_order.id order by id for update;
  perform 1 from public.refunds where order_id = v_order.id order by id for update;

  select * into v_existing from public.refunds where idempotency_key = btrim(p_idempotency_key) for update;
  if found then
    if v_existing.order_id <> v_order.id
      or v_existing.amount_paise <> p_amount_paise
      or v_existing.source_return_id is distinct from p_source_return_id
      or v_existing.reason is distinct from btrim(p_reason) then
      raise exception '%', jsonb_build_object('code','IDEMPOTENCY_KEY_COLLISION','message','This refund request key was already used with different details.')::text using errcode = '22023';
    end if;
    return jsonb_build_object('refund',to_jsonb(v_existing),'idempotent',true);
  end if;

  select coalesce(sum(amount_paise),0) into v_captured
    from public.payment_records
    where order_id = v_order.id and status in ('CAPTURED','REFUNDED')
      and currency = 'INR' and is_unresolved = false;
  if v_captured <= 0 then
    raise exception '%', jsonb_build_object(
      'code','PAYMENT_RECONCILIATION_REQUIRED',
      'message','No resolved captured payment evidence exists. Reconcile the historical payment before creating a refund obligation.'
    )::text using errcode = '22023';
  end if;
  select coalesce(sum(amount_paise),0) into v_committed
    from public.refunds where order_id = v_order.id
      and status not in ('REJECTED');
  if p_amount_paise > v_captured - v_committed then
    raise exception '%', jsonb_build_object(
      'code','REFUND_EXCEEDS_CONFIRMED_PAYMENT',
      'message',format('The requested refund exceeds the remaining confirmed payment balance of %s paise.',greatest(v_captured-v_committed,0))
    )::text using errcode = '22023';
  end if;

  if p_source_return_id is not null then
    perform 1 from public.order_returns where id = p_source_return_id and order_id = v_order.id
      and inspection_status = 'PASSED' for update;
    if not found then
      raise exception '%', jsonb_build_object('code','RETURN_NOT_FINANCIALLY_ELIGIBLE','message','A passed physical return inspection linked to this order is required for a return refund.')::text using errcode = '22023';
    end if;
    v_return_evidence := public.fn_order_return_discount_eligibility(p_source_return_id);
    if coalesce((v_return_evidence->>'manualReconciliationRequired')::boolean,true) then
      raise exception '%', jsonb_build_object(
        'code','MANUAL_RECONCILIATION_REQUIRED',
        'message','This order lacks complete immutable per-item discount evidence. Reconcile the original paid line values before requesting a return refund.'
      )::text using errcode = '22023';
    end if;
    v_return_eligible := (v_return_evidence->>'eligibleAmountPaise')::bigint;
    select coalesce(sum(amount_paise),0) into v_return_committed
      from public.refunds where source_return_id = p_source_return_id
        and status not in ('REJECTED');
    if p_amount_paise > v_return_eligible - v_return_committed then
      raise exception '%', jsonb_build_object('code','REFUND_EXCEEDS_RETURN_VALUE','message',format('The refund exceeds the remaining inspected return value of %s paise.',greatest(v_return_eligible-v_return_committed,0)))::text using errcode = '22023';
    end if;
  end if;

  insert into public.refunds (
    order_id,amount_paise,reason,status,requested_by,requested_at,idempotency_key,
    source_return_id,provider_status,updated_at
  ) values (
    v_order.id,p_amount_paise,btrim(p_reason),'REQUESTED',p_actor_email,now(),
    btrim(p_idempotency_key),p_source_return_id,'MANUAL_APPROVAL_REQUIRED',now()
  ) returning * into v_refund;

  insert into public.activity_audit_logs
    (actor_id,actor_email,actor_role,table_name,record_id,action,after_state,ip_address,user_agent)
  values
    (p_actor_id,p_actor_email,v_actor_role,'Refund',v_refund.id::text,'STATUS_CHANGE',
     jsonb_build_object('event','REFUND_REQUESTED','orderId',v_order.id,'orderNumber',v_order.order_number,
       'amountPaise',v_refund.amount_paise,'reason',v_refund.reason,'sourceReturnId',p_source_return_id),
     p_ip_address,left(coalesce(p_user_agent,''),1024));
  return jsonb_build_object('refund',to_jsonb(v_refund),'idempotent',false);
end;
$$;

create or replace function public.admin_decide_order_refund(
  p_refund_id uuid,
  p_decision text,
  p_reason text,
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
  v_refund public.refunds%rowtype;
  v_order public.orders%rowtype;
  v_order_id uuid;
  v_actor_role text;
  v_decision text := upper(btrim(coalesce(p_decision,'')));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','Refund decision is not authorized.')::text using errcode = '42501';
  end if;
  select role into v_actor_role from public.admin_users where id::text = btrim(p_actor_id) and is_active = true;
  if v_actor_role is distinct from 'owner' then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','An active Owner is required.')::text using errcode = '42501';
  end if;
  if v_decision not in ('APPROVE','REJECT') or p_reason is null or length(btrim(p_reason)) < 5 then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','Choose approve or reject and provide a reason of at least 5 characters.')::text using errcode = '22023';
  end if;
  select order_id into v_order_id from public.refunds where id = p_refund_id;
  if not found then
    raise exception '%', jsonb_build_object('code','REFUND_NOT_FOUND','message','Refund request was not found.')::text using errcode = 'P0002';
  end if;
  select * into v_order from public.orders where id = v_order_id for update;
  perform 1 from public.payment_records where order_id = v_order.id order by id for update;
  select * into v_refund from public.refunds where id = p_refund_id and order_id = v_order.id for update;
  if v_refund.status in ('APPROVED','REJECTED') then
    if (v_decision = 'APPROVE' and v_refund.status = 'APPROVED' and v_refund.approval_reason = btrim(p_reason))
      or (v_decision = 'REJECT' and v_refund.status = 'REJECTED' and v_refund.rejection_reason = btrim(p_reason)) then
      return jsonb_build_object('refund',to_jsonb(v_refund),'idempotent',true);
    end if;
    raise exception '%', jsonb_build_object('code','REFUND_ALREADY_DECIDED','message','This refund request already has a different decision.')::text using errcode = '22023';
  end if;
  if v_refund.status not in ('REQUESTED','PENDING') then
    raise exception '%', jsonb_build_object('code','INVALID_REFUND_STATE','message','Only requested refunds can be approved or rejected.')::text using errcode = '22023';
  end if;

  if v_decision = 'APPROVE' then
    update public.refunds set status = 'APPROVED', approved_by = p_actor_email,
      approval_reason = btrim(p_reason), updated_at = now()
      where id = v_refund.id returning * into v_refund;
  else
    update public.refunds set status = 'REJECTED', rejected_by = p_actor_email,
      rejection_reason = btrim(p_reason), updated_at = now()
      where id = v_refund.id returning * into v_refund;
  end if;
  insert into public.activity_audit_logs
    (actor_id,actor_email,actor_role,table_name,record_id,action,before_state,after_state,ip_address,user_agent)
  values
    (p_actor_id,p_actor_email,v_actor_role,'Refund',v_refund.id::text,
     'STATUS_CHANGE',
     jsonb_build_object('status',case when v_decision = 'APPROVE' then 'REQUESTED' else 'REQUESTED' end),
     jsonb_build_object('event',case when v_decision = 'APPROVE' then 'REFUND_APPROVED' else 'REFUND_REJECTED' end,
       'status',v_refund.status,'amountPaise',v_refund.amount_paise,'reason',btrim(p_reason)),
     p_ip_address,left(coalesce(p_user_agent,''),1024));
  return jsonb_build_object('refund',to_jsonb(v_refund),'idempotent',false);
end;
$$;

create or replace function public.admin_mark_refund_pending_settlement(
  p_refund_id uuid,
  p_reason text,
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
  v_refund public.refunds%rowtype;
  v_order_id uuid;
  v_actor_role text;
  v_retry boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise insufficient_privilege; end if;
  select role into v_actor_role from public.admin_users where id::text = btrim(p_actor_id) and is_active = true;
  if v_actor_role is distinct from 'owner' then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','An active Owner is required.')::text using errcode = '42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) < 5 then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','A settlement reason of at least 5 characters is required.')::text using errcode = '22023';
  end if;
  select order_id into v_order_id from public.refunds where id = p_refund_id;
  if not found then raise exception '%', jsonb_build_object('code','REFUND_NOT_FOUND','message','Refund request was not found.')::text using errcode = 'P0002'; end if;
  perform 1 from public.orders where id = v_order_id for update;
  perform 1 from public.payment_records where order_id = v_order_id order by id for update;
  select * into v_refund from public.refunds where id = p_refund_id for update;
  if v_refund.status = 'PENDING_SETTLEMENT' then return jsonb_build_object('refund',to_jsonb(v_refund),'idempotent',true); end if;
  if v_refund.status not in ('APPROVED','FAILED') then
    raise exception '%', jsonb_build_object('code','INVALID_REFUND_STATE','message','Only approved or failed refunds can enter pending settlement.')::text using errcode = '22023';
  end if;
  v_retry := v_refund.status = 'FAILED';
  update public.refunds set status = 'PENDING_SETTLEMENT', settlement_reason = btrim(p_reason),
    provider_status = 'MANUAL_SETTLEMENT_PENDING', updated_at = now()
    where id = v_refund.id returning * into v_refund;
  insert into public.activity_audit_logs
    (actor_id,actor_email,actor_role,table_name,record_id,action,after_state,ip_address,user_agent)
  values
    (p_actor_id,p_actor_email,v_actor_role,'Refund',v_refund.id::text,'STATUS_CHANGE',
     jsonb_build_object('event',case when v_retry then 'REFUND_SETTLEMENT_RETRY' else 'REFUND_PENDING_SETTLEMENT' end,
       'status',v_refund.status,'amountPaise',v_refund.amount_paise,'reason',btrim(p_reason)),
     p_ip_address,left(coalesce(p_user_agent,''),1024));
  return jsonb_build_object('refund',to_jsonb(v_refund),'idempotent',false);
end;
$$;

create or replace function public.admin_settle_order_refund(
  p_refund_id uuid,
  p_settlement_reference text,
  p_settlement_evidence jsonb,
  p_reason text,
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
  v_refund public.refunds%rowtype;
  v_order public.orders%rowtype;
  v_order_id uuid;
  v_actor_role text;
  v_captured bigint;
  v_settled bigint;
  v_normalized_reference text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise insufficient_privilege; end if;
  select role into v_actor_role from public.admin_users where id::text = btrim(p_actor_id) and is_active = true;
  if v_actor_role is distinct from 'owner' then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','An active Owner is required.')::text using errcode = '42501';
  end if;
  v_normalized_reference := upper(regexp_replace(btrim(coalesce(p_settlement_reference,'')), '[[:space:]]+', '', 'g'));
  if length(v_normalized_reference) < 4
    or not public.fn_has_meaningful_json_object(p_settlement_evidence)
    or p_reason is null or length(btrim(p_reason)) < 5 then
    raise exception '%', jsonb_build_object('code','SETTLEMENT_EVIDENCE_REQUIRED','message','Provide a settlement transaction reference, evidence, and a reason of at least 5 characters.')::text using errcode = '22023';
  end if;
  select order_id into v_order_id from public.refunds where id = p_refund_id;
  if not found then raise exception '%', jsonb_build_object('code','REFUND_NOT_FOUND','message','Refund request was not found.')::text using errcode = 'P0002'; end if;
  select * into v_order from public.orders where id = v_order_id for update;
  perform 1 from public.payment_records where order_id = v_order.id order by id for update;
  perform 1 from public.refunds where order_id = v_order.id order by id for update;
  select * into v_refund from public.refunds where id = p_refund_id for update;
  if v_refund.status in ('COMPLETED','PROCESSED') then
    if upper(regexp_replace(btrim(coalesce(v_refund.settlement_reference,'')), '[[:space:]]+', '', 'g')) = v_normalized_reference then
      return jsonb_build_object('refund',to_jsonb(v_refund),'order',to_jsonb(v_order),'idempotent',true);
    end if;
    raise exception '%', jsonb_build_object('code','REFUND_ALREADY_SETTLED','message','This refund already has a different settlement reference.')::text using errcode = '22023';
  end if;
  if v_refund.status <> 'PENDING_SETTLEMENT' then
    raise exception '%', jsonb_build_object('code','INVALID_REFUND_STATE','message','Only refunds pending manual settlement can be completed.')::text using errcode = '22023';
  end if;
  select coalesce(sum(amount_paise),0) into v_captured from public.payment_records
    where order_id = v_order.id and status in ('CAPTURED','REFUNDED') and not is_unresolved;
  select coalesce(sum(amount_paise),0) into v_settled from public.refunds
    where order_id = v_order.id and status in ('COMPLETED','PROCESSED');
  if v_settled + v_refund.amount_paise > v_captured then
    raise exception '%', jsonb_build_object('code','REFUND_EXCEEDS_CONFIRMED_PAYMENT','message','This settlement would exceed confirmed payment records.')::text using errcode = '22023';
  end if;
  if exists (
    select 1 from public.refunds
    where id <> v_refund.id
      and upper(regexp_replace(btrim(settlement_reference), '[[:space:]]+', '', 'g')) = v_normalized_reference
  ) then
    raise exception '%', jsonb_build_object(
      'code','SETTLEMENT_REFERENCE_ALREADY_USED',
      'message','This normalized bank transaction reference has already settled another refund.'
    )::text using errcode = '23505';
  end if;
  begin
    update public.refunds set status = 'COMPLETED', settled_by = p_actor_email,
      settled_at = now(), settlement_reference = v_normalized_reference,
      settlement_reason = btrim(p_reason),
      settlement_evidence = p_settlement_evidence || jsonb_build_object(
        'actorId',p_actor_id,'actorEmail',p_actor_email,'settledAt',now(),
        'settlementReference',v_normalized_reference,'reason',btrim(p_reason)
      ),
      provider_status = 'MANUAL_SETTLED', updated_at = now()
      where id = v_refund.id returning * into v_refund;
  exception when unique_violation then
    raise exception '%', jsonb_build_object(
      'code','SETTLEMENT_REFERENCE_ALREADY_USED',
      'message','This normalized bank transaction reference has already settled another refund.'
    )::text using errcode = '23505';
  end;
  select coalesce(sum(amount_paise),0) into v_settled from public.refunds
    where order_id = v_order.id and status in ('COMPLETED','PROCESSED');
  update public.orders set payment_status =
    case when v_captured > 0 and v_settled >= v_captured then 'REFUNDED'
      when v_settled > 0 then 'PARTIALLY_REFUNDED' else payment_status end,
    updated_at = now() where id = v_order.id;
  select * into v_order from public.orders where id = v_order.id;

  insert into public.activity_audit_logs
    (actor_id,actor_email,actor_role,table_name,record_id,action,after_state,ip_address,user_agent)
  values
    (p_actor_id,p_actor_email,v_actor_role,'Refund',v_refund.id::text,'STATUS_CHANGE',
     jsonb_build_object('event','REFUND_SETTLED','status',v_refund.status,'amountPaise',v_refund.amount_paise,
       'transactionReference',v_refund.settlement_reference,'reason',btrim(p_reason)),
     p_ip_address,left(coalesce(p_user_agent,''),1024));
  return jsonb_build_object('refund',to_jsonb(v_refund),'order',to_jsonb(v_order),'idempotent',false);
end;
$$;

create or replace function public.admin_record_refund_failure(
  p_refund_id uuid,
  p_reason text,
  p_failure_evidence jsonb,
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
  v_refund public.refunds%rowtype;
  v_order_id uuid;
  v_actor_role text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise insufficient_privilege; end if;
  select role into v_actor_role from public.admin_users where id::text = btrim(p_actor_id) and is_active = true;
  if v_actor_role is distinct from 'owner' then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','An active Owner is required.')::text using errcode = '42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) < 5
    or not public.fn_has_meaningful_json_object(p_failure_evidence)
    or coalesce((p_failure_evidence->>'verified_non_execution')::boolean,false) is not true then
    raise exception '%', jsonb_build_object('code','REFUND_FAILURE_EVIDENCE_REQUIRED','message','A reason and evidence confirming that the refund was not paid are required.')::text using errcode = '22023';
  end if;
  select order_id into v_order_id from public.refunds where id = p_refund_id;
  if not found then raise exception '%', jsonb_build_object('code','REFUND_NOT_FOUND','message','Refund request was not found.')::text using errcode = 'P0002'; end if;
  perform 1 from public.orders where id = v_order_id for update;
  perform 1 from public.payment_records where order_id = v_order_id order by id for update;
  select * into v_refund from public.refunds where id = p_refund_id for update;
  if v_refund.status = 'FAILED' then return jsonb_build_object('refund',to_jsonb(v_refund),'idempotent',true); end if;
  if v_refund.status <> 'PENDING_SETTLEMENT' then
    raise exception '%', jsonb_build_object('code','INVALID_REFUND_STATE','message','Only pending settlements can be marked failed.')::text using errcode = '22023';
  end if;
  update public.refunds set status = 'FAILED', error_message = btrim(p_reason),
    settlement_reason = btrim(p_reason),
    settlement_evidence = p_failure_evidence || jsonb_build_object(
      'verified_non_execution',true,'failureReason',btrim(p_reason),
      'actorId',p_actor_id,'actorEmail',p_actor_email,'recordedAt',now()
    ), provider_status = 'MANUAL_SETTLEMENT_FAILED', updated_at = now()
    where id = v_refund.id returning * into v_refund;
  insert into public.activity_audit_logs
    (actor_id,actor_email,actor_role,table_name,record_id,action,after_state,ip_address,user_agent)
  values
    (p_actor_id,p_actor_email,v_actor_role,'Refund',v_refund.id::text,'STATUS_CHANGE',
     jsonb_build_object('event','REFUND_FAILED','status',v_refund.status,'amountPaise',v_refund.amount_paise,
       'reason',btrim(p_reason),'evidence',p_failure_evidence),
     p_ip_address,left(coalesce(p_user_agent,''),1024));
  return jsonb_build_object('refund',to_jsonb(v_refund),'idempotent',false);
end;
$$;

create or replace function public.admin_cancel_order(
  p_order_ref text, p_reason text, p_actor_id uuid, p_ip_address text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_actor_email text;
  v_old_status text;
  v_outcome text;
  v_refund_required boolean := false;
  v_has_capture boolean := false;
  v_items jsonb;
  v_restored integer := 0;
  v_captured bigint := 0;
  v_committed bigint := 0;
  v_refund_amount bigint := 0;
  v_refund public.refunds%rowtype;
  v_cancel_key text;
  v_cancel_attempt bigint;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  select email into v_actor_email from public.admin_users
    where id = p_actor_id and role = 'owner' and is_active for share;
  if not found then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','An active Owner is required.')::text using errcode = '42501';
  end if;
  if p_order_ref is null or coalesce(length(trim(p_reason)),0) not between 1 and 1000 then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','A cancellation reason is required.')::text using errcode = '22023';
  end if;
  select * into v_order from public.orders
    where id::text = lower(trim(p_order_ref)) or order_number = upper(trim(p_order_ref))
    for update;
  if not found then raise exception '%', jsonb_build_object('code','ORDER_NOT_FOUND','message','Order was not found.')::text using errcode = 'P0002'; end if;

  v_old_status := v_order.status;
  perform 1 from public.payment_records where order_id = v_order.id order by id for update;
  perform 1 from public.refunds where order_id = v_order.id order by id for update;
  select coalesce(sum(amount_paise),0) into v_captured from public.payment_records
    where order_id = v_order.id and status in ('CAPTURED','REFUNDED')
      and currency = 'INR' and is_unresolved = false;
  v_has_capture := v_captured > 0;
  select coalesce(sum(amount_paise),0) into v_committed
    from public.refunds where order_id = v_order.id and status <> 'REJECTED';
  v_refund_amount := greatest(v_captured - v_committed,0);
  v_refund_required := v_refund_amount > 0 or exists (
    select 1 from public.refunds where order_id = v_order.id
      and status in ('REQUESTED','APPROVED','PENDING_SETTLEMENT','FAILED','PENDING')
  );

  if v_old_status = 'CANCELLED' then
    v_outcome := 'CANCELLED';
  elsif v_old_status in ('RETURNED','REFUNDED') then
    raise exception '%', jsonb_build_object('code','ORDER_CONFLICT','message','This order has reached a terminal state.')::text using errcode = 'P0001';
  elsif v_old_status in ('SHIPPED','OUT_FOR_DELIVERY','DELIVERED','RETURN_REQUESTED') or public.inventory_has_shipped(v_order.id) then
    v_outcome := 'RETURN_REVIEW';
  elsif v_old_status not in ('PENDING','CONFIRMED','PROCESSING','PACKED') then
    raise exception '%', jsonb_build_object('code','ORDER_CONFLICT','message','This order has reached a terminal state.')::text using errcode = 'P0001';
  elsif v_order.is_payment_unresolved
    or public.inventory_has_unsettled_payment(v_order.id, false)
    or (not v_has_capture and (
      v_order.payment_status in ('PAID','PARTIALLY_PAID','PARTIALLY_REFUNDED')
      or coalesce(v_order.amount_paid_paise,0) > 0
    ))
    or v_order.razorpay_order_id is not null or v_order.razorpay_payment_id is not null
    or upper(coalesce(v_order.payment_method,'')) in ('RAZORPAY','ONLINE_UPI')
    or ((v_has_capture or coalesce(v_order.amount_paid_paise,0) > 0)
      and v_order.payment_status in ('PENDING','FAILED')) then
    v_outcome := 'PAYMENT_REVIEW';
    if not v_has_capture and (
      v_order.payment_status in ('PAID','PARTIALLY_PAID','PARTIALLY_REFUNDED')
      or coalesce(v_order.amount_paid_paise,0) > 0
    ) then
      update public.orders set is_payment_unresolved = true, updated_at = now()
        where id = v_order.id returning * into v_order;
    end if;
  else
    v_restored := public.inventory_release_order(v_order.id,trim(p_reason),p_actor_id::text);
    if v_restored is null then
      v_outcome := 'INVENTORY_REVIEW';
    else
      update public.orders set status = 'CANCELLED', updated_at = now()
        where id = v_order.id returning * into v_order;
      v_outcome := 'CANCELLED';
    end if;
  end if;

  if v_outcome = 'CANCELLED' and v_refund_amount > 0 then
    v_cancel_key := 'cancel:' || v_order.id::text;
    select * into v_refund from public.refunds
      where order_id = v_order.id
        and idempotency_key like v_cancel_key || '%'
        and status <> 'REJECTED'
      order by requested_at desc nulls last, id desc
      limit 1
      for update;
    if not found then
      select count(*) into v_cancel_attempt from public.refunds
        where order_id = v_order.id and idempotency_key like v_cancel_key || '%';
      if v_cancel_attempt > 0 then
        v_cancel_key := v_cancel_key || ':replacement:' || v_cancel_attempt::text;
      end if;
      insert into public.refunds (
        order_id,amount_paise,reason,status,requested_by,requested_at,
        idempotency_key,provider_status,updated_at
      ) values (
        v_order.id,v_refund_amount,'Order cancellation: ' || trim(p_reason),
        'REQUESTED',v_actor_email,now(),v_cancel_key,
        'MANUAL_APPROVAL_REQUIRED',now()
      ) returning * into v_refund;
      insert into public.activity_audit_logs
        (actor_id,actor_email,actor_role,table_name,record_id,action,after_state,ip_address)
      values
        (p_actor_id::text,v_actor_email,'owner','Refund',v_refund.id::text,'STATUS_CHANGE',
         jsonb_build_object('event','REFUND_OBLIGATION_CREATED','orderId',v_order.id,'orderNumber',v_order.order_number,
           'amountPaise',v_refund_amount,'source','ORDER_CANCELLATION','reason',trim(p_reason)),p_ip_address);
    elsif v_refund.amount_paise <> v_refund_amount then
      raise exception '%', jsonb_build_object('code','CANCELLATION_REFUND_RECONCILIATION_REQUIRED','message','An existing cancellation refund obligation differs from the verified payment balance. Manual reconciliation is required.')::text using errcode = '22023';
    end if;
  end if;

  if v_old_status <> 'CANCELLED' and not exists (
    select from public.activity_audit_logs
    where table_name = 'Order' and record_id = v_order.id::text
      and action = 'ORDER_STATUS_UPDATE'
      and after_state->>'cancellationOutcome' = v_outcome
      and after_state->>'reason' = trim(p_reason)
  ) then
    insert into public.activity_audit_logs
      (actor_id,actor_email,actor_role,table_name,record_id,action,ip_address,before_state,after_state)
    values
      (p_actor_id::text,v_actor_email,'owner','Order',v_order.id::text,'ORDER_STATUS_UPDATE',p_ip_address,
       jsonb_build_object('status',v_old_status,'paymentStatus',v_order.payment_status),
       jsonb_build_object('orderNumber',v_order.order_number,'status',v_order.status,
         'paymentStatus',v_order.payment_status,'refundRequired',v_refund_required,
         'refundAmountPaise',v_refund_amount,
         'refundStatus',case when v_refund_required then 'REQUESTED'
           when v_order.payment_status = 'REFUNDED' then 'PREVIOUSLY_REFUNDED'
           when v_outcome = 'PAYMENT_REVIEW' then 'MANUAL_RECONCILIATION_REQUIRED'
           else 'NOT_REQUIRED' end,
         'cancellationOutcome',v_outcome,'reason',trim(p_reason),
         'restoredItemsCount',coalesce(v_restored,0)));
  end if;

  select coalesce(jsonb_agg(to_jsonb(oi) order by oi.id),'[]'::jsonb)
    into v_items from public.order_items oi where oi.order_id = v_order.id;
  return jsonb_build_object(
    'outcome',v_outcome,'refund_required',v_refund_required,
    'refund_obligation',case when v_refund.id is null then null else to_jsonb(v_refund) end,
    'order',to_jsonb(v_order),'order_items',v_items,'restored_items_count',coalesce(v_restored,0)
  );
end;
$$;

create or replace function public.admin_get_order_financial_summary(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_captured bigint;
  v_unresolved bigint;
  v_obligation bigint;
  v_settled bigint;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise insufficient_privilege; end if;
  select * into v_order from public.orders where id = p_order_id;
  if not found then return null; end if;
  select coalesce(sum(amount_paise) filter (where status in ('CAPTURED','REFUNDED') and not is_unresolved),0),
    coalesce(sum(amount_paise) filter (where is_unresolved or status in ('CREATED','AUTHORIZED')),0)
    into v_captured,v_unresolved
    from public.payment_records where order_id = v_order.id;
  select coalesce(sum(amount_paise) filter (where status not in ('REJECTED','COMPLETED','PROCESSED')),0),
    coalesce(sum(amount_paise) filter (where status = 'COMPLETED'
      or (status = 'PROCESSED' and (settlement_evidence is not null or razorpay_refund_id is not null))),0)
    into v_obligation,v_settled
    from public.refunds where order_id = v_order.id;

  return jsonb_build_object(
    'orderId',v_order.id,'orderNumber',v_order.order_number,'orderStatus',v_order.status,
    'paymentStatus',v_order.payment_status,'paymentMethod',v_order.payment_method,
    'orderValuePaise',v_order.total_amount,'confirmedPaymentPaise',v_captured,
    'outstandingAmountPaise',greatest(coalesce(v_order.total_amount,0)-v_captured,0),
    'unresolvedPaymentPaise',v_unresolved,'refundObligationPaise',v_obligation,
    'settledRefundPaise',v_settled,'netCollectedPaise',greatest(v_captured-v_settled,0),
    'manualReconciliationRequired',
      (coalesce(v_order.is_payment_unresolved,false) or v_unresolved > 0
       or (v_order.payment_status in ('PAID','PARTIALLY_PAID','PARTIALLY_REFUNDED')
           and v_captured = 0)),
    'customerName',v_order.customer_name,'customerEmail',v_order.customer_email,
    'payments',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',pr.id,'paymentId',pr.payment_id,'paymentMethod',pr.payment_method,
        'amountPaise',pr.amount_paise,'status',pr.status,'evidenceClass',pr.evidence_class,
        'isUnresolved',pr.is_unresolved,'capturedAt',pr.captured_at,
        'verifiedAt',pr.verified_at,'evidence',pr.evidence,'createdAt',pr.created_at
      ) order by pr.created_at desc)
      from public.payment_records pr where pr.order_id = v_order.id
    ),'[]'::jsonb),
    'refunds',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',r.id,'amountPaise',r.amount_paise,'reason',r.reason,'status',r.status,
        'requestedBy',r.requested_by,'requestedAt',r.requested_at,
        'approvedBy',r.approved_by,'approvalReason',r.approval_reason,
        'rejectedBy',r.rejected_by,'rejectionReason',r.rejection_reason,
        'settledBy',r.settled_by,'settlementReference',r.settlement_reference,
        'settlementReason',r.settlement_reason,'settlementEvidence',r.settlement_evidence,
        'settledAt',r.settled_at,'sourceReturnId',r.source_return_id,
        'createdAt',r.created_at
      ) order by r.created_at desc)
      from public.refunds r where r.order_id = v_order.id
    ),'[]'::jsonb),
    'returns',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',ret.id,'inspectionStatus',ret.inspection_status,
        'createdAt',ret.created_at,
        'manualReconciliationRequired',
          (eligibility.details->>'manualReconciliationRequired')::boolean,
        'eligibleAmountPaise',eligibility.details->'eligibleAmountPaise'
      ) order by ret.created_at desc)
      from public.order_returns ret
      cross join lateral (
        select public.fn_order_return_discount_eligibility(ret.id) as details
      ) eligibility
      where ret.order_id = v_order.id
    ),'[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_list_financial_orders(p_search text default null, p_limit integer default 100)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise insufficient_privilege; end if;
  select coalesce(jsonb_agg(public.admin_get_order_financial_summary(o.id) order by o.created_at desc),'[]'::jsonb)
    into v_result
    from (
      select id,created_at from public.orders
      where p_search is null or btrim(p_search) = ''
        or order_number ilike '%' || btrim(p_search) || '%'
        or customer_name ilike '%' || btrim(p_search) || '%'
        or customer_email ilike '%' || btrim(p_search) || '%'
      order by created_at desc
      limit greatest(1,least(coalesce(p_limit,100),200))
    ) o;
  return v_result;
end;
$$;

create or replace function public.admin_get_order_financial_history(p_order_ref text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order_id uuid;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise insufficient_privilege; end if;
  select id into v_order_id from public.orders
    where id::text = lower(btrim(p_order_ref)) or order_number = upper(btrim(p_order_ref));
  if not found then
    raise exception '%', jsonb_build_object('code','ORDER_NOT_FOUND','message','Order was not found.')::text using errcode = 'P0002';
  end if;
  return public.admin_get_order_financial_summary(v_order_id);
end;
$$;

create or replace function public.admin_get_financial_overview_metrics()
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'confirmedPaymentPaise',coalesce((
      select sum(amount_paise) from public.payment_records
      where status in ('CAPTURED','REFUNDED') and not is_unresolved
    ),0),
    'settledRefundPaise',coalesce((
      select sum(amount_paise) from public.refunds
      where status = 'COMPLETED'
        or (status = 'PROCESSED' and (settlement_evidence is not null or razorpay_refund_id is not null))
    ),0),
    'totalRevenuePaise',greatest(
      coalesce((select sum(amount_paise) from public.payment_records
        where status in ('CAPTURED','REFUNDED') and not is_unresolved),0)
      - coalesce((select sum(amount_paise) from public.refunds
        where status = 'COMPLETED'
          or (status = 'PROCESSED' and (settlement_evidence is not null or razorpay_refund_id is not null))),0),
      0
    )
  );
$$;

revoke all on function public.admin_verify_order_payment(text,text,text,bigint,boolean,text,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.admin_verify_order_payment(text,text,text,bigint,boolean,text,text,text,text,text,text) to service_role;
revoke all on function public.admin_request_order_refund(text,bigint,text,text,uuid,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.admin_request_order_refund(text,bigint,text,text,uuid,text,text,text,text,text) to service_role;
revoke all on function public.admin_decide_order_refund(uuid,text,text,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.admin_decide_order_refund(uuid,text,text,text,text,text,text,text) to service_role;
revoke all on function public.admin_mark_refund_pending_settlement(uuid,text,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.admin_mark_refund_pending_settlement(uuid,text,text,text,text,text,text) to service_role;
revoke all on function public.admin_settle_order_refund(uuid,text,jsonb,text,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.admin_settle_order_refund(uuid,text,jsonb,text,text,text,text,text,text) to service_role;
revoke all on function public.admin_record_refund_failure(uuid,text,jsonb,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.admin_record_refund_failure(uuid,text,jsonb,text,text,text,text,text) to service_role;
revoke all on function public.admin_cancel_order(text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.admin_cancel_order(text,text,uuid,text) to service_role;
revoke all on function public.admin_get_order_financial_summary(uuid) from public, anon, authenticated;
grant execute on function public.admin_get_order_financial_summary(uuid) to service_role;
revoke all on function public.admin_list_financial_orders(text,integer) from public, anon, authenticated;
grant execute on function public.admin_list_financial_orders(text,integer) to service_role;
revoke all on function public.admin_get_order_financial_history(text) from public, anon, authenticated;
grant execute on function public.admin_get_order_financial_history(text) to service_role;
revoke all on function public.admin_get_financial_overview_metrics() from public, anon, authenticated;
grant execute on function public.admin_get_financial_overview_metrics() to service_role;

do $$
declare
  v_function_signature text;
  v_function regprocedure;
begin
  for v_function_signature in
    select p.oid::regprocedure::text as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'admin_process_order_refund',
        'admin_mark_order_payment_received',
        'storefront_finalize_order_refund',
        'storefront_verify_razorpay_payment',
        'admin_verify_order_payment'
      )
      and not (
        p.proname = 'admin_verify_order_payment'
        and p.oid = to_regprocedure(
          'public.admin_verify_order_payment(text,text,text,bigint,boolean,text,text,text,text,text,text)'
        )
      )
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role',v_function_signature);
  end loop;

  foreach v_function_signature in array array[
    'public.admin_verify_order_payment(text,text,text,bigint,boolean,text,text,text,text,text,text)',
    'public.admin_request_order_refund(text,bigint,text,text,uuid,text,text,text,text,text)',
    'public.admin_decide_order_refund(uuid,text,text,text,text,text,text,text)',
    'public.admin_mark_refund_pending_settlement(uuid,text,text,text,text,text,text)',
    'public.admin_settle_order_refund(uuid,text,jsonb,text,text,text,text,text,text)',
    'public.admin_record_refund_failure(uuid,text,jsonb,text,text,text,text,text)',
    'public.admin_cancel_order(text,text,uuid,text)',
    'public.admin_get_order_financial_summary(uuid)',
    'public.admin_list_financial_orders(text,integer)',
    'public.admin_get_order_financial_history(text)',
    'public.admin_get_financial_overview_metrics()'
  ] loop
    v_function := to_regprocedure(v_function_signature);
    if v_function is null
      or has_function_privilege('anon',v_function,'execute')
      or has_function_privilege('authenticated',v_function,'execute')
      or not has_function_privilege('service_role',v_function,'execute') then
      raise exception 'Financial RPC privilege postflight failed for %.',v_function_signature;
    end if;
  end loop;
end;
$$;

do $$
begin
  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'admin_process_order_refund',
        'admin_mark_order_payment_received',
        'storefront_finalize_order_refund',
        'storefront_verify_razorpay_payment',
        'admin_verify_order_payment'
      )
      and not (
        p.proname = 'admin_verify_order_payment'
        and p.oid = to_regprocedure(
          'public.admin_verify_order_payment(text,text,text,bigint,boolean,text,text,text,text,text,text)'
        )
      )
      and (
        has_function_privilege('anon',p.oid,'execute')
        or has_function_privilege('authenticated',p.oid,'execute')
        or has_function_privilege('service_role',p.oid,'execute')
      )
  ) then
    raise exception 'A legacy payment or refund mutation RPC remains executable; inspect all obsolete overload grants.';
  end if;
end;
$$;

do $$
begin
  if has_function_privilege('anon','public.admin_get_financial_overview_metrics()','execute')
    or has_function_privilege('authenticated','public.admin_get_financial_overview_metrics()','execute')
    or not has_function_privilege('service_role','public.admin_get_financial_overview_metrics()','execute')
    or not exists (select 1 from pg_class where oid = 'public.payment_records'::regclass and relrowsecurity)
    or not exists (select 1 from pg_class where oid = 'public.refunds'::regclass and relrowsecurity)
    or has_table_privilege('anon','public.payment_records','select,insert,update,delete')
    or has_table_privilege('authenticated','public.payment_records','select,insert,update,delete')
    or has_table_privilege('service_role','public.payment_records','insert,update,delete,truncate')
    or has_table_privilege('anon','public.refunds','select,insert,update,delete')
    or has_table_privilege('authenticated','public.refunds','select,insert,update,delete')
    or has_table_privilege('service_role','public.refunds','insert,update,delete,truncate')
    or not has_table_privilege('service_role','public.payment_records','select')
    or not has_table_privilege('service_role','public.refunds','select') then
    raise exception 'Financial RPC or ledger security postflight failed.';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
