-- Apply once after inventory, financial, cancellation and coupon integrity. No historical data changes.
begin;

-- Verify that the invoice and inventory protections in the reviewed schema are active.
do $preflight$
declare
  expected record;
  actual text;
begin
  -- Fingerprints cover the reviewed prosrc bodies, normalizing Windows line endings.
  -- Missing definitions or drift abort before any DDL, including dynamic replacements below.
  for expected in select * from (values
    ('public.inventory_process_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)', '16c3ac60f1be4e069b8eb22769793d1741a11b4afd4bfa0a259a10308bfdc4a4'),
    ('public.coupon_order_has_unpaid_evidence(public.orders)', '156c19000d817764326c639b53f7f2a5d9b2392c497963599129b76f76221fd5'),
    ('public.coupon_restore_after_cancellation()', '3db632276f330b910db61ff9cef1e45f29a2681c31c21c5e43aa1859f9be28e1'),
    ('public.coupon_evaluate(public.coupons,jsonb,uuid,text,boolean)', 'f900d1eb4860454f4038ed88e188ed3ee93ad6608efc22a3746b9a83db5eea4a'),
    ('public.coupon_redemption_matches_order(public.coupon_redemptions,public.orders)', '86e8eaa5151e8541ff873eff05a04f0b24216512e6361d6665b3a686f91dd95a'),
    ('public.fn_allocate_order_item_discount_evidence()', 'd76ac746a2e9485651d76141228c374081746b3918f7454862b19b58bd58f842'),
    ('public.inventory_release_order(uuid,text,text)', 'f7ff4c7765eb0b296c7bc8f28107c86328f3e6757e2d19509e49997082e85244'),
    ('public.inventory_guard_order_status()', '340bf4a8fadba43cca80785d730f0e1069b936854ae1d6cae66ed9566f94f7f2'),
    ('public.inventory_apply_order_movement(uuid,integer,text,text,text,text)', '2c405e84eec70b9b4d69df97685cae7afbe61a8ce815ce6fbcf08285c7c77a7e'),
    ('public.inventory_has_unsettled_payment(uuid,boolean)', '76c945d1105e46556bc8259d16f930e9611e503bbb6cad57bdd6804497918d19'),
    ('public.admin_cancel_order(text,text,uuid,text)', '173d0840c45414dadf157db7fdeebcb646ccb665ba666c9b95b6627770353c49'),
    ('public.admin_get_order_financial_summary(uuid)', '5fb6a5bedce899f340735363d8b0ced5f34f4f06b8cb0424c1bde947073ff997'),
    ('public.fn_enforce_refund_transitions()', '5e22df66d7e97c05c2136f09264559c26130dad5cc8bda73cbd86544b61f1f43'),
    ('public.calculate_storefront_delivery_fee(bigint,integer)', '9a298d8b533da92a842f818699ac32a0d0064b68c5a9511ffb2fb0f6d200d66a')
  ) as reference(signature,digest) loop
    select encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex') into actual
      from pg_proc where oid=to_regprocedure(expected.signature);
    if actual is distinct from expected.digest then
      raise exception 'Unsupported function %, expected %, found %',expected.signature,expected.digest,actual;
    end if;
  end loop;
  if not exists(select from pg_trigger where tgrelid='public.orders'::regclass
    and tgfoid='public.coupon_restore_after_cancellation()'::regprocedure
    and tgname='coupon_restore_after_cancellation' and tgenabled in ('O','A'))
    or not exists(select from pg_trigger where tgrelid='public.orders'::regclass
      and tgfoid='public.inventory_guard_order_status()'::regprocedure and tgenabled in ('O','A'))
    or not exists(select from pg_trigger where tgrelid='public.refunds'::regclass
      and tgfoid='public.fn_enforce_refund_transitions()'::regprocedure and tgenabled in ('O','A'))
  then raise exception 'Missing checkout integrity triggers'; end if;
end;
$preflight$;

-- Existing identifiers must already be unique. Never merge or rewrite historical records.
create unique index if not exists uq_orders_razorpay_order_id on public.orders(razorpay_order_id) where razorpay_order_id is not null;
create unique index if not exists uq_orders_razorpay_payment_id on public.orders(razorpay_payment_id) where razorpay_payment_id is not null;
create unique index if not exists uq_payment_records_payment_id on public.payment_records(payment_id);
create unique index if not exists uq_refunds_razorpay_refund_id on public.refunds(razorpay_refund_id) where razorpay_refund_id is not null;
do $indexes$
declare target record;
begin
  for target in select * from (values
    ('orders','razorpay_order_id'), ('orders','razorpay_payment_id'),
    ('payment_records','payment_id'), ('refunds','razorpay_refund_id')
  ) as expected(tbl,col) loop
    if not exists (select from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
      where i.indrelid=('public.'||target.tbl)::regclass and a.attname=target.col
        and i.indisunique and i.indisvalid and i.indisready and i.indnkeyatts=1
        and (i.indpred is null or pg_get_expr(i.indpred,i.indrelid)='('||target.col||' IS NOT NULL)'))
    then raise exception 'Expected unique index on %.%',target.tbl,target.col; end if;
  end loop;
end;
$indexes$;

alter table public.orders
  add column razorpay_mode text check(razorpay_mode in ('test','live')),
  add column razorpay_creation_hash bytea,
  add column razorpay_review_reason text check(razorpay_review_reason in ('UNCERTAIN','ABANDONED'));
-- A fresh order creation rejected at authentication cannot have exposed a payable
-- order to checkout. Never call for an ambiguous response, dismissal or failed attempt.
create function public.checkout_release_denied_creation(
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
    or exists(select from public.order_cancellation_reconciliations where order_id=o.id) then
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
revoke all on function public.checkout_release_denied_creation(text,text,uuid,text,text,integer) from public,anon,authenticated;
grant execute on function public.checkout_release_denied_creation(text,text,uuid,text,text,integer) to service_role;

-- Keep the deployed coupon-aware transaction intact. Refuse a different implementation.
do $patch$
declare
  src text := pg_get_functiondef('public.inventory_process_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)'::regprocedure);
  first_gate int := strpos(src, '  if p_payment_method in (''RAZORPAY'',''ONLINE_UPI'') then');
  claim int := strpos(src,'  -- Claim the idempotency key');
begin
  if first_gate = 0 or claim <= first_gate or strpos(src,'public.coupon_evaluate(') = 0
     or strpos(src,'public.inventory_apply_order_movement(') = 0
     or strpos(src,'return v_response_payload;') = 0
     or public.calculate_storefront_delivery_fee(99999,1) is distinct from 9000
     or public.calculate_storefront_delivery_fee(100000,1) is distinct from 0 then
    raise exception 'Unexpected checkout transaction or shipping policy';
  end if;
  src := left(src,first_gate-1) || $gate$
  if p_payment_method is distinct from 'RAZORPAY' then
    raise exception '{"code":"PAYMENT_METHOD_UNAVAILABLE","message":"WhatsApp is for enquiries only."}';
  end if;
$gate$ || substr(src,claim);
  -- Only the transaction which actually inserted the order can initiate provider creation.
  execute replace(src,'return v_response_payload;',
    'return v_response_payload || jsonb_build_object(''initiateProvider'',true);');
end;
$patch$;

-- Leave the original disabled signature inaccessible. PostgREST must supply server mode.
revoke all on function public.process_storefront_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)
  from public,anon,authenticated,service_role;
create or replace function public.process_storefront_checkout(
  p_mode text, p_key_hash text, p_fingerprint text, p_customer_id uuid, p_customer jsonb,
  p_shipping_address jsonb, p_items jsonb, p_payment_method text,
  p_promo_code text, p_notes text, p_guest_access_token_hash text,
  p_guest_access_expires_at timestamptz, p_order_number text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  token uuid;
  o public.orders;
begin
  if p_payment_method is distinct from 'RAZORPAY' then
    raise exception '{"code":"PAYMENT_METHOD_UNAVAILABLE","message":"WhatsApp is for enquiries only."}';
  end if;
  if p_mode is null or p_mode not in ('test','live')
    or coalesce(p_key_hash,'') !~ '^[0-9a-f]{64}$' or coalesce(p_fingerprint,'') !~ '^[0-9a-f]{64}$'
    or coalesce(p_order_number,'') !~ '^ORD-[A-Z0-9-]{6,64}$'
    or jsonb_typeof(p_customer) is distinct from 'object'
    or jsonb_typeof(p_shipping_address) is distinct from 'object'
    or jsonb_typeof(p_items) is distinct from 'array'
    or (p_customer_id is null and (coalesce(p_guest_access_token_hash,'') !~ '^[0-9a-f]{64}$'
          or p_guest_access_expires_at is null or not isfinite(p_guest_access_expires_at) or p_guest_access_expires_at <= now()))
    or (p_customer_id is not null and (p_guest_access_token_hash is not null or p_guest_access_expires_at is not null))
    then raise exception 'Invalid reservation parameters'; end if;
  result := public.inventory_process_checkout(p_key_hash,p_fingerprint,p_customer_id,p_customer,
    p_shipping_address,p_items,p_payment_method,p_promo_code,p_notes,p_guest_access_token_hash,
    p_guest_access_expires_at,p_order_number);
  if (result->>'initiateProvider')::boolean then
    token := gen_random_uuid();
    update public.orders set razorpay_mode=p_mode,razorpay_creation_hash=sha256(convert_to(token::text,'UTF8'))
      where id=(result->>'id')::uuid and razorpay_mode is null and order_number=p_order_number;
    if not found then raise exception 'Fresh checkout identity conflict'; end if;
    result := result || jsonb_build_object('creationToken',token);
  end if;
  select * into strict o from public.orders where id = (result->>'id')::uuid for update;
  if o.payment_method <> 'RAZORPAY' or o.status <> 'PENDING' or o.payment_status <> 'PENDING'
    or o.razorpay_mode is distinct from p_mode or o.is_reservation_held is not false
    or o.total_amount < 100 or o.total_amount <> (result->>'totalAmount')::bigint
    or o.customer_id is distinct from p_customer_id or o.is_payment_unresolved then
    raise exception '{"code":"CHECKOUT_NOT_COMMITTED","message":"Check existing order status before retrying."}';
  end if;
  return result || jsonb_build_object('providerOrderId',o.razorpay_order_id);
end;
$$;

create function public.checkout_flag_razorpay_review(p_mode text,p_order_number text,p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_mode is null or p_mode not in ('test','live') or nullif(btrim(p_order_number),'') is null
    or p_reason is null or p_reason not in ('UNCERTAIN','ABANDONED') then raise exception 'Invalid review request'; end if;
  update public.orders set razorpay_review_reason=p_reason,razorpay_creation_hash=null,updated_at=now()
    where order_number=p_order_number and razorpay_mode=p_mode and payment_method='RAZORPAY'
      and status='PENDING' and payment_status='PENDING' and razorpay_payment_id is null
      and razorpay_review_reason is distinct from p_reason;
  return found;
end;
$$;
revoke all on function public.checkout_flag_razorpay_review(text,text,text) from public,anon,authenticated;
grant execute on function public.checkout_flag_razorpay_review(text,text,text) to service_role;

-- Surface aged and uncertain orders in existing CRM payment history without clearing owner holds.
do $summary$
declare
  src text := pg_get_functiondef('public.admin_get_order_financial_summary(uuid)'::regprocedure);
  marker text := 'coalesce(v_order.is_payment_unresolved,false) or v_unresolved > 0';
begin
  if strpos(src,marker)=0 then raise exception 'Unexpected financial summary'; end if;
  execute replace(src,marker,marker||' or v_order.razorpay_review_reason is not null');
end;
$summary$;

create function public.checkout_bind_razorpay(p_mode text,p_order_number text,p_razorpay_order_id text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_mode is null or p_mode not in ('test','live') or nullif(btrim(p_order_number),'') is null
    or coalesce(p_razorpay_order_id,'') !~ '^order_[A-Za-z0-9_]+$' then raise exception 'Invalid binding'; end if;
  update public.orders set razorpay_order_id=p_razorpay_order_id,razorpay_creation_hash=null,updated_at=now()
  where order_number = p_order_number and payment_method = 'RAZORPAY'
    and razorpay_mode=p_mode and razorpay_payment_id is null and not is_reservation_held
    and (razorpay_order_id is null or razorpay_order_id = p_razorpay_order_id)
    and status = 'PENDING' and payment_status = 'PENDING' and not is_payment_unresolved;
  if not found then raise exception 'Provider binding rejected'; end if;
  return true;
end;
$$;

-- Journal only signed event identities. A failed transaction leaves no processed marker.
create table public.checkout_gateway_events (
  mode text not null check(mode in ('test','live')), event_id text not null, primary key(mode,event_id), event_type text not null, payment_id text not null,
  provider_order_id text, refund_id text, amount_paise bigint check(amount_paise > 0),
  received_at timestamptz not null default now()
);
alter table public.checkout_gateway_events enable row level security;
revoke all on public.checkout_gateway_events from public,anon,authenticated,service_role;
grant select on public.checkout_gateway_events to service_role;

create function public.checkout_record_razorpay(
  p_mode text, p_provider_order_id text, p_payment_id text, p_amount bigint, p_event_type text,
  p_event_id text default null, p_order_number text default null, p_refund_id text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  o public.orders;
  r public.refunds;
  settled bigint;
  fresh boolean := false;
begin
  if p_mode is null or p_mode not in ('test','live') or p_event_type is null or p_payment_id is null
    or (p_event_id is not null and (p_event_id !~ '^[A-Za-z0-9_-]{1,200}$'))
    or (p_order_number is not null and p_order_number !~ '^ORD-[A-Z0-9-]{6,64}$')
    or (p_event_type='refund.processed' and (coalesce(p_refund_id,'') !~ '^rfnd_[A-Za-z0-9_]+$'
        or p_provider_order_id is not null or p_order_number is not null))
    or (p_event_type<>'refund.processed' and (p_refund_id is not null
        or coalesce(p_provider_order_id,'') !~ '^order_[A-Za-z0-9_]+$'))
    or p_amount is null or p_amount <= 0 or p_payment_id !~ '^pay_[A-Za-z0-9_]+$'
    or p_event_type not in ('payment.captured','order.paid','payment.failed','payment.authorized','refund.processed')
    or (p_event_id is null and (p_order_number is null or p_event_type <> 'payment.captured')) then
    raise exception 'Invalid gateway evidence';
  end if;
  if p_event_id is not null then
    insert into public.checkout_gateway_events(mode,event_id,event_type,payment_id,provider_order_id,refund_id,amount_paise)
      values(p_mode,p_event_id,p_event_type,p_payment_id,p_provider_order_id,p_refund_id,p_amount)
      on conflict do nothing;
    if not found then
      if not exists (select from public.checkout_gateway_events where mode=p_mode and event_id=p_event_id
        and event_type=p_event_type and payment_id=p_payment_id and amount_paise=p_amount
        and provider_order_id is not distinct from p_provider_order_id and refund_id is not distinct from p_refund_id)
        then raise exception 'Webhook identity conflict'; end if;
      return jsonb_build_object('duplicate',true);
    end if;
  end if;
  if p_event_type='refund.processed' then
    select * into strict o from public.orders where razorpay_payment_id=p_payment_id for update;
    perform 1 from public.payment_records where order_id=o.id order by id for update;
    perform 1 from public.refunds where order_id=o.id order by id for update;
    if o.razorpay_mode is distinct from p_mode or o.payment_method <> 'RAZORPAY' or o.is_payment_unresolved
      or o.amount_paid_paise <> o.total_amount or public.inventory_has_unsettled_payment(o.id,false)
      then raise exception 'Unresolved refund identity'; end if;
    select * into strict r from public.refunds where order_id=o.id and razorpay_refund_id=p_refund_id
      and amount_paise=p_amount and razorpay_payment_id=p_payment_id for update;
    if r.is_unresolved or not exists(select from public.payment_records pr where pr.order_id=o.id
      and pr.payment_id=p_payment_id and pr.gateway_order_id=o.razorpay_order_id
      and pr.payment_method='RAZORPAY' and pr.evidence_class='GATEWAY_VERIFIED'
      and (r.payment_record_id is null or r.payment_record_id=pr.id)
      and pr.status in ('CAPTURED','REFUNDED') and not pr.is_unresolved
      and pr.amount_paise=o.total_amount and pr.currency='INR')
      then raise exception 'Refund payment mismatch'; end if;
    if r.status='PROCESSED' then return jsonb_build_object('duplicate',true); end if;
    -- Existing financial policy counts every non-rejected commitment, including failed settlements.
    if r.status is distinct from 'APPROVED' or o.payment_status not in ('PAID','PARTIALLY_REFUNDED')
      or (select sum(amount_paise) from public.refunds where order_id=o.id and status <> 'REJECTED') > o.amount_paid_paise
      or exists(select from public.refunds where order_id=o.id and status <> 'REJECTED'
        and (is_unresolved or (status='COMPLETED' and settlement_evidence is null)
          or (status='PROCESSED' and razorpay_refund_id is null and settlement_evidence is null)))
      then raise exception 'Refund requires review'; end if;
    select coalesce(sum(amount_paise),0)+p_amount into settled from public.refunds
      where order_id=o.id and status in ('COMPLETED','PROCESSED');
    if settled > o.amount_paid_paise then raise exception 'Refund exceeds capture'; end if;
    update public.refunds set status='PROCESSED',provider_status='PROCESSED',settled_at=now(),updated_at=now(),
      settled_by='razorpay',settlement_reference=p_refund_id,
      settlement_evidence=jsonb_build_object('gateway','razorpay','eventId',p_event_id,'paymentId',p_payment_id,
        'refundId',p_refund_id,'amountPaise',p_amount,'currency','INR','mode',p_mode)
      where id=r.id;
    update public.orders set payment_status=case when settled=amount_paid_paise then 'REFUNDED'
      else 'PARTIALLY_REFUNDED' end,updated_at=now() where id=o.id;
    return jsonb_build_object('processed',true);
  end if;

  select * into strict o from public.orders where razorpay_order_id=p_provider_order_id for update;
  if o.razorpay_mode is distinct from p_mode or o.payment_method <> 'RAZORPAY' or o.total_amount <> p_amount
    or (p_order_number is not null and p_order_number <> o.order_number) then
    raise exception 'Order mismatch';
  end if;
  -- An attempt can fail while another is authorized. Neither signal releases stock.
  if p_event_type in ('payment.failed','payment.authorized') then
    return jsonb_build_object('recorded',true);
  end if;
  if o.razorpay_payment_id is null then
    if o.status <> 'PENDING' or o.payment_status <> 'PENDING' or o.amount_paid_paise <> 0
      or o.is_payment_unresolved or exists(select from public.payment_records where order_id=o.id)
      or not exists(select from public.order_items where order_id=o.id)
      or exists(select from public.order_items i where i.order_id=o.id and not exists(
        select from public.inventory_reservations ir where ir.order_id=o.id and ir.order_item_id=i.id
          and ir.product_id=i.product_id and ir.quantity=i.quantity and ir.status='HELD'))
      then raise exception 'Payment or inventory requires review'; end if;
    insert into public.payment_records(order_id,payment_id,gateway_order_id,payment_method,amount_paise,
      currency,status,evidence_class,captured_at,verified_at,evidence)
    values(o.id,p_payment_id,p_provider_order_id,'RAZORPAY',p_amount,'INR','CAPTURED',
      'GATEWAY_VERIFIED',now(),now(),jsonb_build_object('eventId',p_event_id,'provider','razorpay'));
    update public.orders set razorpay_payment_id=p_payment_id,payment_status='PAID',status='CONFIRMED',
      amount_paid_paise=p_amount,razorpay_review_reason=null,updated_at=now() where id=o.id returning * into o;
    fresh := true;
  elsif o.razorpay_payment_id <> p_payment_id or not exists(select from public.payment_records
    where order_id=o.id and payment_id=p_payment_id and gateway_order_id=p_provider_order_id
    and amount_paise=p_amount and currency='INR' and status in ('CAPTURED','REFUNDED') and not is_unresolved)
    then raise exception 'Payment identity conflict';
  end if;
  return jsonb_build_object('fresh',fresh,'order',jsonb_build_object(
    'order_number',o.order_number,'customer_name',o.customer_name,'customer_email',o.customer_email,
    'customer_phone',o.customer_phone,'shipping_address',o.shipping_address,'created_at',o.created_at,
    'subtotal',o.subtotal,'discount_amount',o.discount_amount,'shipping_amount',o.shipping_amount,
    'total_amount',o.total_amount,'status',o.status,'payment_status',o.payment_status),
    'items',(select jsonb_agg(to_jsonb(i)) from public.order_items i where i.order_id=o.id));
end;
$$;

revoke all on function public.inventory_process_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)
  from public,anon,authenticated,service_role;
revoke all on function public.process_storefront_checkout(text,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text),
  public.checkout_bind_razorpay(text,text,text),public.checkout_record_razorpay(text,text,text,bigint,text,text,text,text)
  from public,anon,authenticated;
grant execute on function public.process_storefront_checkout(text,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text),
  public.checkout_bind_razorpay(text,text,text),public.checkout_record_razorpay(text,text,text,bigint,text,text,text,text)
  to service_role;
-- Keep the owner-only cancellation path and its shipping, ledger and refund checks.
-- Its blanket gateway hold can end only after a verified capture is fully settled back.
do $patch$
declare
  src text := pg_get_functiondef('public.admin_cancel_order(text,text,uuid,text)'::regprocedure);
  hold text := $hold$or v_order.razorpay_order_id is not null or v_order.razorpay_payment_id is not null
    or upper(coalesce(v_order.payment_method,'')) in ('RAZORPAY','ONLINE_UPI')$hold$;
begin
  src := replace(src,chr(13),'');
  hold := replace(hold,chr(13),'');
  if strpos(src,hold)=0 or strpos(src,'public.inventory_release_order(')=0
    or strpos(src,'v_refund_required')=0 then
    raise exception 'Unexpected cancellation policy';
  end if;
  execute replace(src,hold,$guard$or ((v_order.razorpay_order_id is not null or v_order.razorpay_payment_id is not null
      or upper(coalesce(v_order.payment_method,'')) in ('RAZORPAY','ONLINE_UPI'))
    and not coalesce((
      v_order.payment_method='RAZORPAY' and v_order.payment_status='REFUNDED'
      and v_captured=v_order.total_amount and v_captured=v_order.amount_paid_paise
      and not v_refund_required and not v_order.is_reservation_held
      and exists(select from public.payment_records pr where pr.order_id=v_order.id
        and pr.payment_id=v_order.razorpay_payment_id and pr.gateway_order_id=v_order.razorpay_order_id
        and pr.evidence_class='GATEWAY_VERIFIED' and pr.amount_paise=v_captured
        and pr.currency='INR' and pr.status in ('CAPTURED','REFUNDED') and not pr.is_unresolved)
      and v_captured=(select sum(amount_paise) from public.refunds where order_id=v_order.id
        and not is_unresolved and ((status='COMPLETED' and settlement_evidence is not null)
          or (status='PROCESSED' and razorpay_payment_id=v_order.razorpay_payment_id and razorpay_refund_id is not null)))
    ),false))$guard$);
end;
$patch$;

notify pgrst, 'reload schema';
commit;
