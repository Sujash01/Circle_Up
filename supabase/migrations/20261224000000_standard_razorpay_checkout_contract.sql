begin;

-- Apply after inventory, financial, cancellation and coupon integrity. No historical data changes.

-- Verify that the invoice and inventory protections in the reviewed schema are active.
do $preflight$
declare
  expected record;
  actual text;
begin
  if (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role')) <> 3 then
    raise exception 'Standard Razorpay checkout requires the Supabase application roles';
  end if;
  if to_regclass('public.orders') is null
    or to_regclass('public.order_items') is null
    or to_regclass('public.inventory_reservations') is null
    or to_regclass('public.inventory_movements') is null
    or to_regclass('public.payment_records') is null
    or to_regclass('public.refunds') is null
    or to_regclass('public.fulfillments') is null
    or to_regclass('public.order_cancellation_reconciliations') is null
    or to_regclass('public.coupon_redemptions') is null
    or to_regclass('public.coupon_redemption_reviews') is null then
    raise exception 'Standard Razorpay checkout prerequisites are missing';
  end if;
  perform id,order_number,status,payment_status,payment_method,total_amount,subtotal,discount_amount,
    shipping_amount,amount_paid_paise,is_payment_unresolved,is_reservation_held,reservation_held_reason,
    razorpay_order_id,razorpay_payment_id,customer_id,customer_name,customer_email,customer_phone,
    shipping_address,promo_code,created_at,updated_at
    from public.orders limit 0;
  perform id,order_id,product_id,quantity,returned_quantity from public.order_items limit 0;
  perform id,serial_number,stock,variants,status from public.products limit 0;
  perform id,order_id,order_item_id,product_id,variant_key,quantity,status,released_at,updated_at
    from public.inventory_reservations limit 0;
  perform id,order_id,product_id,reservation_id,variant_key,movement_type,quantity_delta,idempotency_key
    from public.inventory_movements limit 0;
  perform id,order_id,payment_id,gateway_order_id,payment_method,amount_paise,currency,status,
    evidence_class,is_unresolved from public.payment_records limit 0;
  perform id,order_id,payment_record_id,razorpay_payment_id,razorpay_refund_id,amount_paise,status,
    provider_status,is_unresolved,settled_at,settled_by,settlement_reference,settlement_evidence,updated_at
    from public.refunds limit 0;
  perform order_id from public.order_cancellation_reconciliations limit 0;
  perform order_id,redemption_status,restored_at from public.coupon_redemptions limit 0;
  perform order_id from public.coupon_redemption_reviews limit 0;
  if to_regprocedure('public.process_storefront_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)') is null then
    raise exception 'The disabled 12-argument storefront checkout stub is missing';
  end if;
  select encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex') into actual
    from pg_proc
    where oid=to_regprocedure('public.process_storefront_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)');
  if actual is distinct from 'df0a4d9cb1b1ce9ddf8752a4b0b233b68fce4a96369d32385253980bff5d1085' then
    raise exception 'The storefront checkout stub differs from the reviewed disabled definition';
  end if;
  if to_regprocedure('public.process_storefront_checkout(text,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)') is not null
    or to_regprocedure('public.checkout_release_denied_creation(text,text,uuid,text,text,integer)') is not null
    or to_regprocedure('public.checkout_flag_razorpay_review(text,text,text)') is not null
    or to_regprocedure('public.checkout_bind_razorpay(text,text,text)') is not null
    or to_regprocedure('public.checkout_record_razorpay(text,text,text,bigint,text,text,text,text)') is not null
    or to_regprocedure('public.inventory_fulfillment_reservations_valid(uuid)') is not null
    or to_regprocedure('public.inventory_fulfillment_payment_verified(uuid)') is not null then
    raise exception 'A Standard Razorpay checkout RPC is already installed; review before migration';
  end if;
  if exists (
    select from pg_attribute
    where attrelid = 'public.orders'::regclass
      and attname in ('razorpay_mode','razorpay_creation_hash','razorpay_review_reason')
      and attnum > 0 and not attisdropped
  ) then
    raise exception 'Razorpay order metadata is partially or previously installed; review before applying';
  end if;

  -- Fingerprints cover the reviewed prosrc bodies, normalizing Windows line endings.
  -- Missing definitions or drift abort before any DDL, including dynamic replacements below.
  for expected in select * from (values
    ('public.inventory_process_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)', '16c3ac60f1be4e069b8eb22769793d1741a11b4afd4bfa0a259a10308bfdc4a4'),
    ('public.coupon_order_has_unpaid_evidence(public.orders)', '156c19000d817764326c639b53f7f2a5d9b2392c497963599129b76f76221fd5'),
    ('public.coupon_restore_after_cancellation()', '3db632276f330b910db61ff9cef1e45f29a2681c31c21c5e43aa1859f9be28e1'),
    ('public.coupon_evaluate(public.coupons,jsonb,uuid,text,boolean)', 'f900d1eb4860454f4038ed88e188ed3ee93ad6608efc22a3746b9a83db5eea4a'),
    ('public.coupon_redemption_matches_order(public.coupon_redemptions,public.orders)', '86e8eaa5151e8541ff873eff05a04f0b24216512e6361d6665b3a686f91dd95a'),
    ('public.fn_allocate_order_item_discount_evidence()', 'd76ac746a2e9485651d76141228c374081746b3918f7454862b19b58bd58f842'),
    ('public.inventory_release_order(uuid,text,text)', 'cf9e0e25174069e0bce916c947f5fed4a59c4b941a7b11ef8d72e7091049abf6'),
    ('public.inventory_guard_order_status()', '340bf4a8fadba43cca80785d730f0e1069b936854ae1d6cae66ed9566f94f7f2'),
    ('public.inventory_guard_fulfillment()', '85126065d5337c1eb9243018518636af7b9d22ac6743ed1e44a854c97da2c857'),
    ('public.inventory_has_shipped(uuid)', 'a30719a851462bb70e7571ea698816136be26b3ef9ddcbdb58830d5c5706e05d'),
    ('public.inventory_log_catalog_adjustment()', '32b44291871d348ef7ff7160b17f2d2ecbd6f533f2af2d35fa320c64e83df388'),
    ('public.inventory_apply_order_movement(uuid,integer,text,text,text,text)', '2c405e84eec70b9b4d69df97685cae7afbe61a8ce815ce6fbcf08285c7c77a7e'),
    ('public.inventory_has_unsettled_payment(uuid,boolean)', '76c945d1105e46556bc8259d16f930e9611e503bbb6cad57bdd6804497918d19'),
    ('public.admin_cancel_order(text,text,uuid,text)', '173d0840c45414dadf157db7fdeebcb646ccb665ba666c9b95b6627770353c49'),
    ('public.admin_create_order_fulfillment(text,text,text,text,text,text,text,text,text)', '0c80b58228206d0c47dc50440e6d972b5bceddb2ef66ce1fda6e7af2d1fd7bda'),
    ('public.admin_verify_order_payment(text,text,text,bigint,boolean,text,text,text,text,text,text)', 'f9086e6eb4505b0e89697645d73b3156e4c2219119b5b06cff39311043fc0ea9'),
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
    or not exists(select from pg_trigger where tgrelid='public.products'::regclass
      and tgfoid='public.inventory_log_catalog_adjustment()'::regprocedure
      and tgname='circleup_log_catalog_adjustment' and tgenabled in ('O','A'))
    or not exists(select from pg_trigger where tgrelid='public.fulfillments'::regclass
      and tgfoid='public.inventory_guard_fulfillment()'::regprocedure
      and tgname='circleup_inventory_guard_fulfillment' and tgenabled in ('O','A'))
  then raise exception 'Missing checkout integrity triggers'; end if;
end;
$preflight$;

-- Existing identifiers must already be unique. Never merge or rewrite historical records.
do $duplicate_preflight$
begin
  if exists (select razorpay_order_id from public.orders where razorpay_order_id is not null
      group by razorpay_order_id having count(*) > 1)
    or exists (select razorpay_payment_id from public.orders where razorpay_payment_id is not null
      group by razorpay_payment_id having count(*) > 1)
    or exists (select payment_id from public.payment_records group by payment_id having count(*) > 1)
    or exists (select razorpay_refund_id from public.refunds where razorpay_refund_id is not null
      group by razorpay_refund_id having count(*) > 1) then
    raise exception 'Duplicate provider identities exist; refusing to create checkout uniqueness constraints';
  end if;
end;
$duplicate_preflight$;

create unique index if not exists uq_orders_razorpay_order_id on public.orders(razorpay_order_id) where razorpay_order_id is not null;
create unique index if not exists uq_orders_razorpay_payment_id on public.orders(razorpay_payment_id) where razorpay_payment_id is not null;
create unique index if not exists uq_payment_records_payment_id on public.payment_records(payment_id);
create unique index if not exists uq_refunds_razorpay_refund_id on public.refunds(razorpay_refund_id) where razorpay_refund_id is not null;
do $indexes$
declare target record;
begin
  for target in select * from (values
    ('orders','uq_orders_razorpay_order_id','razorpay_order_id',true),
    ('orders','uq_orders_razorpay_payment_id','razorpay_payment_id',true),
    ('payment_records','uq_payment_records_payment_id','payment_id',false),
    ('refunds','uq_refunds_razorpay_refund_id','razorpay_refund_id',true)
  ) as expected(tbl,index_name,col,partial) loop
    if not exists (select from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
      where i.indexrelid=to_regclass('public.'||target.index_name)
        and i.indrelid=('public.'||target.tbl)::regclass and a.attname=target.col
        and i.indisunique and i.indisvalid and i.indisready and i.indnkeyatts=1
        and ((target.partial and pg_get_expr(i.indpred,i.indrelid)='('||target.col||' IS NOT NULL)')
          or (not target.partial and i.indpred is null)))
    then raise exception 'Expected unique index % on %.%',target.index_name,target.tbl,target.col; end if;
  end loop;
end;
$indexes$;

alter table public.orders
  add column razorpay_mode text,
  add column razorpay_creation_hash bytea,
  add column razorpay_review_reason text;
alter table public.orders
  add constraint chk_orders_razorpay_mode check (razorpay_mode is null or razorpay_mode in ('test','live')),
  add constraint chk_orders_razorpay_creation_hash check
    (razorpay_creation_hash is null or octet_length(razorpay_creation_hash) = 32),
  add constraint chk_orders_razorpay_review_reason check
    (razorpay_review_reason is null or razorpay_review_reason in ('UNCERTAIN','ABANDONED'));

-- A consumed reservation remains an inventory obligation until every ordered unit
-- has been accounted for by a physical return.
do $catalog_variant_guard$
declare
  src text := pg_get_functiondef('public.inventory_log_catalog_adjustment()'::regprocedure);
  actual text;
  old_clause text := 'where r.product_id = new.id and r.status = ''HELD''';
  new_clause text := $guard$where r.product_id = new.id and (
        r.status = 'HELD'
        or (r.status = 'CONSUMED' and r.released_at is null and exists (
          select from public.order_items oi
          where oi.id = r.order_item_id and oi.order_id = r.order_id
            and (oi.returned_quantity is null or oi.returned_quantity < oi.quantity)
        ))
      )$guard$;
begin
  src := replace(src,chr(13),'');
  select encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')
    into actual from pg_proc where oid='public.inventory_log_catalog_adjustment()'::regprocedure;
  if actual is distinct from '32b44291871d348ef7ff7160b17f2d2ecbd6f533f2af2d35fa320c64e83df388'
    or strpos(src,old_clause)=0 then
    raise exception 'Catalog inventory guard differs from the reviewed variant-deletion protection';
  end if;
  src := replace(src,old_clause,new_clause);
  if strpos(src,old_clause)>0 or strpos(src,new_clause)=0 then
    raise exception 'Could not safely preserve variant identities for active inventory obligations';
  end if;
  execute src;
end;
$catalog_variant_guard$;

-- Fulfillment eligibility is derived only from canonical database evidence.
-- COD is not enabled for checkout; legacy/manual COD orders require an owner-attested,
-- fully settled record just like the other explicitly supported manual methods.
create function public.inventory_fulfillment_reservations_valid(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.inventory_reservations
    where order_id=p_order_id order by product_id,id for update;
  if not exists(select from public.order_items where order_id=p_order_id)
    or exists(select from public.order_items i where i.order_id=p_order_id and not exists(
      select from public.inventory_reservations r
      join public.inventory_movements m on m.reservation_id=r.id
      where r.order_id=i.order_id and r.order_item_id=i.id and r.product_id=i.product_id
        and r.quantity=i.quantity and r.status='HELD' and r.released_at is null
        and m.order_id=r.order_id and m.product_id=r.product_id
        and m.variant_key is not distinct from r.variant_key
        and m.movement_type='RESERVE' and m.quantity_delta=-r.quantity
        and m.idempotency_key='reserve:'||r.id
    ))
    or exists(select from public.inventory_reservations r left join public.order_items i
      on i.id=r.order_item_id and i.order_id=r.order_id
      where r.order_id=p_order_id and (i.id is null or i.product_id is distinct from r.product_id
        or i.quantity<>r.quantity or r.status<>'HELD' or r.released_at is not null))
    or exists(select from public.inventory_movements
      where order_id=p_order_id and movement_type in ('RELEASE','RETURN')) then
    return false;
  end if;
  return true;
end;
$$;
revoke all on function public.inventory_fulfillment_reservations_valid(uuid)
  from public,anon,authenticated,service_role;

create function public.inventory_fulfillment_payment_verified(p_order_id uuid)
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
    or coalesce(o.is_payment_unresolved,false) or coalesce(o.is_reservation_held,false)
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
revoke all on function public.inventory_fulfillment_payment_verified(uuid)
  from public,anon,authenticated,service_role;

-- The admin RPC rejects invalid orders before writing a fulfillment. Triggers below
-- also protect direct admin writes and status-only shipping transitions.
do $fulfillment_rpc_gate$
declare
  src text := pg_get_functiondef('public.admin_create_order_fulfillment(text,text,text,text,text,text,text,text,text)'::regprocedure);
  actual text;
  marker text := '  insert into public.fulfillments (';
  gate text := $gate$  if v_order.status not in ('CONFIRMED','PACKED')
    or public.inventory_has_shipped(v_order.id)
    or not public.inventory_fulfillment_payment_verified(v_order.id)
    or not public.inventory_fulfillment_reservations_valid(v_order.id) then
    raise exception 'Fulfillment requires a confirmed order and fully verified payment evidence'
      using errcode = '23514';
  end if;
$gate$;
begin
  src := replace(src,chr(13),'');
  select encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')
    into actual from pg_proc
    where oid='public.admin_create_order_fulfillment(text,text,text,text,text,text,text,text,text)'::regprocedure;
  if actual is distinct from '0c80b58228206d0c47dc50440e6d972b5bceddb2ef66ce1fda6e7af2d1fd7bda'
    or strpos(src,marker)=0
    or length(src)-length(replace(src,marker,''))<>length(marker) then
    raise exception 'Fulfillment RPC differs from the reviewed definition';
  end if;
  src := replace(src,marker,gate||marker);
  execute src;
end;
$fulfillment_rpc_gate$;

do $fulfillment_trigger_gate$
declare
  src text := pg_get_functiondef('public.inventory_guard_fulfillment()'::regprocedure);
  actual text;
  condition_marker text := '  if new.shipped_at is not null or new.delivered_at is not null';
  condition_replacement text := '  if tg_op=''INSERT'' or new.shipped_at is not null or new.delivered_at is not null';
  marker text := $marker$    if v_status = 'CANCELLED' then
      raise exception 'A cancelled order cannot be shipped' using errcode = '23514';
    end if;
    update public.inventory_reservations set status = 'CONSUMED', updated_at = now()
    where order_id = new.order_id and status = 'HELD';$marker$;
  replacement text := $replacement$    if v_status = 'CANCELLED' then
      raise exception 'A cancelled order cannot be shipped' using errcode = '23514';
    end if;
    if tg_op='INSERT' then
      if v_status not in ('CONFIRMED','PACKED')
        or not public.inventory_fulfillment_payment_verified(new.order_id)
        or not public.inventory_fulfillment_reservations_valid(new.order_id) then
        raise exception 'Fulfillment requires a confirmed order and fully verified payment evidence'
          using errcode = '23514';
      end if;
    elsif old.shipped_at is null and old.delivered_at is null
      and old.status not in ('SHIPPED','OUT_FOR_DELIVERY','DELIVERED','RETURNED') then
      if v_status not in ('CONFIRMED','PACKED')
        or not public.inventory_fulfillment_payment_verified(new.order_id)
        or not public.inventory_fulfillment_reservations_valid(new.order_id) then
        raise exception 'Fulfillment requires a confirmed order and fully verified payment evidence'
          using errcode = '23514';
      end if;
    end if;
    if new.shipped_at is not null or new.delivered_at is not null
      or new.status in ('SHIPPED','OUT_FOR_DELIVERY','DELIVERED','RETURNED') then
      update public.inventory_reservations
        set status = 'CONSUMED', updated_at = now()
        where order_id = new.order_id and status = 'HELD';
    end if;
  $replacement$;
begin
  -- Match the complete old update, even with a mixed LF/CRLF checkout.
  marker := replace(marker,chr(13),'');
  replacement := replace(replacement,chr(13),'');
  src := replace(src,chr(13),'');
  select encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')
    into actual from pg_proc where oid='public.inventory_guard_fulfillment()'::regprocedure;
  if actual is distinct from '85126065d5337c1eb9243018518636af7b9d22ac6743ed1e44a854c97da2c857'
    or length(src)-length(replace(src,marker,''))<>length(marker)
    or length(src)-length(replace(src,condition_marker,''))<>length(condition_marker) then
    raise exception 'Fulfillment trigger differs from the reviewed order-lock implementation';
  end if;
  src := replace(src,condition_marker,condition_replacement);
  src := replace(src,marker,replacement);
  if strpos(src,marker)>0 or strpos(src,'inventory_fulfillment_payment_verified(new.order_id)')=0
    or strpos(src,'tg_op=''INSERT'' or new.shipped_at')=0 then
    raise exception 'Could not safely add the fulfillment payment guard';
  end if;
  execute src;
end;
$fulfillment_trigger_gate$;

do $order_status_shipment_gate$
declare
  src text := pg_get_functiondef('public.inventory_guard_order_status()'::regprocedure);
  actual text;
  marker text := E'  elsif new.status in (''SHIPPED'',''OUT_FOR_DELIVERY'',''DELIVERED'') then\n    if old.status in (''CANCELLED'',''RETURNED'',''REFUNDED'') then';
  replacement text := E'  elsif new.status in (''SHIPPED'',''OUT_FOR_DELIVERY'',''DELIVERED'') then\n' ||
    E'    if (new.status=''SHIPPED'' and old.status not in (''CONFIRMED'',''PACKED''))\n' ||
    E'      or (new.status=''OUT_FOR_DELIVERY'' and old.status<>''SHIPPED'')\n' ||
    E'      or (new.status=''DELIVERED'' and old.status not in (''SHIPPED'',''OUT_FOR_DELIVERY''))\n' ||
    E'      or not public.inventory_has_shipped(old.id)\n' ||
    E'      or (new.status=''SHIPPED'' and not public.inventory_fulfillment_payment_verified(old.id)) then\n' ||
    E'      raise exception ''Shipment status requires an existing fulfillment and fully verified payment evidence'' using errcode = ''23514'';\n' ||
    E'    end if;\n    if old.status in (''CANCELLED'',''RETURNED'',''REFUNDED'') then';
begin
  src := replace(src,chr(13),'');
  select encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')
    into actual from pg_proc where oid='public.inventory_guard_order_status()'::regprocedure;
  if actual is distinct from '340bf4a8fadba43cca80785d730f0e1069b936854ae1d6cae66ed9566f94f7f2'
    or strpos(src,marker)=0 then
    raise exception 'Order status trigger differs from the reviewed cancellation guard';
  end if;
  src := replace(src,marker,replacement);
  if strpos(src,marker)>0 or strpos(src,'inventory_fulfillment_payment_verified(old.id)')=0 then
    raise exception 'Could not safely add the order shipment payment guard';
  end if;
  execute src;
end;
$order_status_shipment_gate$;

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
  if p_payment_method = 'ONLINE_UPI' then
    raise exception '{"code":"PAYMENT_PROVIDER_UNAVAILABLE","message":"Use Razorpay for online payment."}';
  end if;
  if p_payment_method is distinct from 'RAZORPAY'
    and p_payment_method is distinct from 'WHATSAPP_UPI' then
    raise exception '{"code":"VALIDATION_ERROR","message":"Unsupported checkout payment method."}';
  end if;
$gate$ || substr(src,claim);
  -- Only the transaction which actually inserted the order can initiate provider creation.
  execute replace(src,'return v_response_payload;',
    'return v_response_payload || case when p_payment_method = ''RAZORPAY'' then ' ||
      'jsonb_build_object(''initiateProvider'',true) else ''{}''::jsonb end;');
end;
$patch$;

-- Cancellation restores only HELD reservations. Once shipment consumes a reservation,
-- ordinary cancellation cannot release it; returns use the separate return workflow.
do $capture_release$
declare
  src text := pg_get_functiondef('public.inventory_release_order(uuid,text,text)'::regprocedure);
  actual text;
  held_status text := 'r.status <> ''HELD''';
  old_start text := E'begin\n  perform 1 from public.order_cancellation_reconciliations';
  new_start text := E'begin\n  perform 1 from public.orders where id = p_order_id for update;\n' ||
    E'  if not found or public.inventory_has_shipped(p_order_id) then return null; end if;\n' ||
    E'  perform 1 from public.order_cancellation_reconciliations';
begin
  src := replace(src, chr(13), '');
  select encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')
    into actual from pg_proc where oid = 'public.inventory_release_order(uuid,text,text)'::regprocedure;
  if actual is distinct from 'cf9e0e25174069e0bce916c947f5fed4a59c4b941a7b11ef8d72e7091049abf6'
    or strpos(src, held_status) = 0 or strpos(src, old_start) = 0
    or to_regprocedure('public.inventory_has_shipped(uuid)') is null then
    raise exception 'Reviewed inventory release function drifted; refusing forward-only lock and shipment guard';
  end if;
  src := replace(src, old_start, new_start);
  if strpos(src, held_status)=0
    or strpos(src, 'r.status not in (''HELD'', ''CONSUMED'')')>0
    or strpos(src, 'public.inventory_has_shipped(p_order_id)')=0
    or strpos(src, new_start)=0 then
    raise exception 'Could not safely restrict cancellation release to HELD reservations';
  end if;
  execute src;
end;
$capture_release$;

-- Retain the 12-argument WhatsApp/manual-order contract; online Razorpay uses server mode.
revoke all on function public.process_storefront_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)
  from public,anon,authenticated,service_role;
create or replace function public.process_storefront_checkout(
  p_key_hash text, p_fingerprint text, p_customer_id uuid, p_customer jsonb,
  p_shipping_address jsonb, p_items jsonb, p_payment_method text,
  p_promo_code text default null, p_notes text default null, p_guest_access_token_hash text default null,
  p_guest_access_expires_at timestamptz default null, p_order_number text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if p_payment_method is distinct from 'WHATSAPP_UPI' then
    raise exception '{"code":"PAYMENT_METHOD_UNAVAILABLE","message":"Use the Razorpay checkout for online payments."}';
  end if;
  if coalesce(p_key_hash,'') !~ '^[0-9a-f]{64}$'
    or coalesce(p_fingerprint,'') !~ '^[0-9a-f]{64}$'
    or coalesce(p_order_number,'') !~ '^ORD-[A-Z0-9-]{6,64}$'
    or jsonb_typeof(p_customer) is distinct from 'object'
    or jsonb_typeof(p_shipping_address) is distinct from 'object'
    or jsonb_typeof(p_items) is distinct from 'array'
    or (p_customer_id is null and (coalesce(p_guest_access_token_hash,'') !~ '^[0-9a-f]{64}$'
        or p_guest_access_expires_at is null or not isfinite(p_guest_access_expires_at)
        or p_guest_access_expires_at <= now()))
    or (p_customer_id is not null and (p_guest_access_token_hash is not null
        or p_guest_access_expires_at is not null)) then
    raise exception 'Invalid checkout reservation parameters';
  end if;
  return public.inventory_process_checkout(p_key_hash,p_fingerprint,p_customer_id,p_customer,
    p_shipping_address,p_items,p_payment_method,p_promo_code,p_notes,p_guest_access_token_hash,
    p_guest_access_expires_at,p_order_number);
end;
$$;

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
    or o.total_amount <= 0 or o.total_amount <> (result->>'totalAmount')::bigint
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
      and status='PENDING' and payment_status='PENDING' and razorpay_payment_id is null;
  if not found then raise exception 'Payment review target is not eligible'; end if;
  return true;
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
create table if not exists public.checkout_gateway_events (
  mode text not null,
  event_id text not null,
  event_type text not null,
  payment_id text not null,
  provider_order_id text,
  refund_id text,
  amount_paise bigint,
  received_at timestamptz not null default now()
);

do $event_contract$
declare
  v_table regclass := to_regclass('public.checkout_gateway_events');
  v_pk_columns text[];
  v_check_definition text;
begin
  if v_table is null or (select relkind from pg_class where oid=v_table) not in ('r','p') then
    raise exception 'checkout_gateway_events must be a table';
  end if;
  if exists (
    select from (values
      ('mode','text',true), ('event_id','text',true), ('event_type','text',true),
      ('payment_id','text',true), ('provider_order_id','text',false), ('refund_id','text',false),
      ('amount_paise','bigint',false), ('received_at','timestamp with time zone',true)
    ) expected(column_name,type_name,required)
    left join pg_attribute a on a.attrelid=v_table and a.attname=expected.column_name
      and a.attnum>0 and not a.attisdropped
    where a.attname is null or a.atttypid is distinct from to_regtype(expected.type_name)::oid
      or a.attnotnull is distinct from expected.required
  ) then raise exception 'checkout_gateway_events has an incompatible column contract'; end if;
  if (select count(*) from pg_attribute where attrelid=v_table and attnum>0 and not attisdropped) <> 8 then
    raise exception 'checkout_gateway_events has unexpected columns; review before migration';
  end if;
  if not exists (
    select from pg_attrdef d
    join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum
    where d.adrelid=v_table and a.attname='received_at'
      and lower(pg_get_expr(d.adbin,d.adrelid)) in ('now()','transaction_timestamp()')
  ) then
    raise exception 'checkout_gateway_events.received_at must default to the transaction timestamp';
  end if;
  if exists (select from public.checkout_gateway_events where mode not in ('test','live')
      or amount_paise is not null and amount_paise <= 0) then
    raise exception 'checkout_gateway_events contains invalid mode or amount data';
  end if;

  select array_agg(a.attname::text order by k.ordinality) into v_pk_columns
  from pg_constraint c
  cross join lateral unnest(c.conkey) with ordinality as k(attnum,ordinality)
  join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum
  where c.conrelid=v_table and c.contype='p'
  group by c.conname;
  if v_pk_columns is not null and v_pk_columns is distinct from array['mode','event_id']::text[] then
    raise exception 'checkout_gateway_events has an incompatible primary key';
  end if;
  if v_pk_columns is null then
    if exists (select mode,event_id from public.checkout_gateway_events group by mode,event_id having count(*)>1) then
      raise exception 'checkout_gateway_events has duplicate event identities';
    end if;
    alter table public.checkout_gateway_events add constraint checkout_gateway_events_pkey primary key(mode,event_id);
  end if;

  if not exists (select from pg_constraint where conrelid=v_table
      and conname='checkout_gateway_events_mode_check' and contype='c') then
    if exists (select from pg_constraint where conrelid=v_table and conname='checkout_gateway_events_mode_check') then
      raise exception 'checkout_gateway_events_mode_check has an incompatible object type';
    end if;
    alter table public.checkout_gateway_events add constraint checkout_gateway_events_mode_check
      check (mode in ('test','live')) not valid;
  end if;
  select lower(pg_get_constraintdef(oid)) into v_check_definition
    from pg_constraint where conrelid=v_table and conname='checkout_gateway_events_mode_check';
  if v_check_definition is null or strpos(v_check_definition,'mode')=0
    or strpos(v_check_definition,'test')=0 or strpos(v_check_definition,'live')=0 then
    raise exception 'checkout_gateway_events_mode_check does not enforce the reviewed mode set';
  end if;
  if not exists (select from pg_constraint where conrelid=v_table
      and conname='checkout_gateway_events_amount_paise_check' and contype='c') then
    if exists (select from pg_constraint where conrelid=v_table and conname='checkout_gateway_events_amount_paise_check') then
      raise exception 'checkout_gateway_events_amount_paise_check has an incompatible object type';
    end if;
    alter table public.checkout_gateway_events add constraint checkout_gateway_events_amount_paise_check
      check (amount_paise is null or amount_paise > 0) not valid;
  end if;
  select lower(pg_get_constraintdef(oid)) into v_check_definition
    from pg_constraint where conrelid=v_table and conname='checkout_gateway_events_amount_paise_check';
  if v_check_definition is null or strpos(v_check_definition,'amount_paise')=0
    or strpos(v_check_definition,'> 0')=0 then
    raise exception 'checkout_gateway_events_amount_paise_check does not enforce positive amounts';
  end if;
  alter table public.checkout_gateway_events validate constraint checkout_gateway_events_mode_check;
  alter table public.checkout_gateway_events validate constraint checkout_gateway_events_amount_paise_check;
end;
$event_contract$;

alter table public.checkout_gateway_events enable row level security;
revoke all on public.checkout_gateway_events from public,anon,authenticated,service_role;
grant select on public.checkout_gateway_events to service_role;

-- Immutable, unassigned evidence. No order FK or payment acceptance.
create table public.razorpay_capture_exceptions (
  id uuid primary key default gen_random_uuid(),
  mode text not null check(mode in ('test','live')),
  provider_order_id text not null,
  payment_id text not null,
  event_id text,
  event_type text not null check(event_type in ('payment.captured','order.paid')),
  claimed_number text,
  amount_paise bigint not null check(amount_paise>0),
  received_at timestamptz not null default clock_timestamp(),
  unique nulls not distinct(mode,provider_order_id,payment_id,event_id,event_type,claimed_number,amount_paise)
);
alter table public.razorpay_capture_exceptions enable row level security;
revoke all on public.razorpay_capture_exceptions from public,anon,authenticated,service_role;
grant select on public.razorpay_capture_exceptions to service_role;
create index idx_capture_exception_payment on public.razorpay_capture_exceptions(mode,payment_id);

create function public.checkout_record_razorpay(
  p_mode text, p_provider_order_id text, p_payment_id text, p_amount bigint, p_event_type text,
  p_event_id text default null, p_order_number text default null, p_refund_id text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  o public.orders;
  r public.refunds;
  settled bigint;
  fresh boolean := false;
  v_item_count integer;
  v_reservation_count integer;
  v_payment_count integer;
  v_review_reason text;
begin
  if p_mode is null or p_mode not in ('test','live') or p_event_type is null or p_payment_id is null
    or (p_event_id is not null and length(p_event_id) not between 1 and 200)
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
  -- Serialize conflicting payloads even when they name different orders.
  if p_event_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_mode||':gateway-event:'||p_event_id,0));
  end if;
  if p_event_type in ('payment.captured','order.paid') then
    perform pg_advisory_xact_lock(hashtextextended(p_mode||':provider-order:'||p_provider_order_id,0));
    perform pg_advisory_xact_lock(hashtextextended(p_mode||':payment:'||p_payment_id,0));
    -- Serialize unbound evidence with token-based release on the claimed order.
    perform id from public.orders where razorpay_mode=p_mode and payment_method='RAZORPAY'
      and (order_number=p_order_number or razorpay_order_id=p_provider_order_id
        or razorpay_payment_id=p_payment_id) order by id for update;
    select * into o from public.orders where razorpay_order_id=p_provider_order_id
      and razorpay_mode=p_mode and payment_method='RAZORPAY' for update;
    if not found or (p_order_number is not null and o.order_number<>p_order_number)
      or exists(select from public.payment_records where payment_id=p_payment_id
          and (order_id<>o.id or amount_paise<>p_amount or gateway_order_id is distinct from p_provider_order_id))
      or exists(select from public.orders where razorpay_payment_id=p_payment_id and id<>o.id)
      or exists(select from public.razorpay_capture_exceptions x where x.mode=p_mode
          and (x.payment_id=p_payment_id or x.event_id=p_event_id))
      or exists(select from public.checkout_gateway_events g where g.mode=p_mode and g.event_id=p_event_id
          and (g.payment_id,g.provider_order_id,g.event_type,g.amount_paise)
            is distinct from (p_payment_id,p_provider_order_id,p_event_type,p_amount)) then
      insert into public.razorpay_capture_exceptions(mode,provider_order_id,payment_id,event_id,
        event_type,claimed_number,amount_paise)
      values(p_mode,p_provider_order_id,p_payment_id,p_event_id,p_event_type,p_order_number,p_amount)
      on conflict do nothing;
      return jsonb_build_object('fresh',false,'duplicate',not found,'requiresReview',true,
        'reconciliationRequired',true,'reason','CAPTURE_IDENTITY_UNRESOLVED');
    end if;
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
    if settled = o.amount_paid_paise then
      update public.payment_records set status='REFUNDED',updated_at=now()
        where order_id=o.id and payment_id=p_payment_id and status='CAPTURED' and not is_unresolved;
      get diagnostics v_payment_count = row_count;
      if v_payment_count <> 1 then raise exception 'Captured payment record could not be finalized as refunded'; end if;
    end if;
    update public.orders set payment_status=case when settled=amount_paid_paise then 'REFUNDED'
      else 'PARTIALLY_REFUNDED' end,updated_at=now() where id=o.id;
    return jsonb_build_object('processed',true);
  end if;

  select * into strict o from public.orders where razorpay_order_id=p_provider_order_id for update;
  if o.razorpay_mode is distinct from p_mode or o.payment_method <> 'RAZORPAY'
    or (p_order_number is not null and p_order_number <> o.order_number) then
    raise exception 'Order mismatch';
  end if;
  -- An attempt can fail while another is authorized. Neither signal releases stock.
  if p_event_type in ('payment.failed','payment.authorized') then
    if o.total_amount <> p_amount then raise exception 'Payment amount mismatch'; end if;
    return jsonb_build_object('recorded',true);
  end if;

  if o.razorpay_payment_id = p_payment_id and exists (
    select from public.payment_records pr where pr.order_id=o.id and pr.payment_id=p_payment_id
      and pr.gateway_order_id=p_provider_order_id and pr.amount_paise=p_amount
      and pr.currency='INR' and pr.status in ('CAPTURED','REFUNDED') and not pr.is_unresolved
  ) then
    return jsonb_build_object('fresh',false,'order',jsonb_build_object(
      'order_number',o.order_number,'customer_name',o.customer_name,'customer_email',o.customer_email,
      'customer_phone',o.customer_phone,'shipping_address',o.shipping_address,'created_at',o.created_at,
      'subtotal',o.subtotal,'discount_amount',o.discount_amount,'shipping_amount',o.shipping_amount,
      'total_amount',o.total_amount,'status',o.status,'payment_status',o.payment_status),
      'items',(select jsonb_agg(to_jsonb(i)) from public.order_items i where i.order_id=o.id));
  end if;
  if o.razorpay_payment_id = p_payment_id and exists (
    select from public.payment_records pr where pr.order_id=o.id and pr.payment_id=p_payment_id
      and pr.gateway_order_id=p_provider_order_id and pr.amount_paise=p_amount
      and pr.currency='INR' and pr.status='CAPTURED' and pr.is_unresolved
  ) then
    return jsonb_build_object('fresh',false,'requiresReview',true,'order',jsonb_build_object(
      'order_number',o.order_number,'customer_name',o.customer_name,'customer_email',o.customer_email,
      'customer_phone',o.customer_phone,'shipping_address',o.shipping_address,'created_at',o.created_at,
      'subtotal',o.subtotal,'discount_amount',o.discount_amount,'shipping_amount',o.shipping_amount,
      'total_amount',o.total_amount,'status',o.status,'payment_status',o.payment_status),
      'items',(select jsonb_agg(to_jsonb(i)) from public.order_items i where i.order_id=o.id));
  end if;

  if exists (select from public.payment_records where payment_id=p_payment_id and order_id<>o.id)
    or exists (select from public.orders where razorpay_payment_id=p_payment_id and id<>o.id) then
    raise exception 'Payment identity conflict';
  end if;
  if exists (select from public.payment_records where payment_id=p_payment_id and order_id=o.id) then
    raise exception 'Payment record identity conflict';
  end if;

  perform 1 from public.inventory_reservations
    where order_id=o.id order by product_id,id for update;
  select count(*) into v_item_count from public.order_items where order_id=o.id;
  select count(*) into v_reservation_count from public.inventory_reservations
    where order_id=o.id and status='HELD' and released_at is null;

  if o.status in ('CANCELLED','RETURNED','REFUNDED') then
    v_review_reason := 'LATE_CAPTURE_ON_TERMINAL_ORDER';
  elsif p_amount <> o.total_amount then
    v_review_reason := 'CAPTURE_AMOUNT_MISMATCH';
  elsif o.razorpay_payment_id is not null or o.status <> 'PENDING'
    or o.payment_status <> 'PENDING' or o.amount_paid_paise <> 0
    or o.is_payment_unresolved or o.is_reservation_held
    or exists(select from public.payment_records where order_id=o.id) then
    v_review_reason := 'CAPTURE_ORDER_STATE_REQUIRES_REVIEW';
  elsif v_item_count = 0 or v_reservation_count <> v_item_count
    or exists (
      select from public.order_items i
      where i.order_id=o.id and not exists (
        select from public.inventory_reservations ir
        join public.inventory_movements im on im.reservation_id=ir.id
        where ir.order_id=o.id and ir.order_item_id=i.id and ir.product_id=i.product_id
          and ir.quantity=i.quantity and ir.status='HELD' and ir.released_at is null
          and im.order_id=ir.order_id and im.product_id=ir.product_id
          and im.variant_key is not distinct from ir.variant_key
          and im.movement_type='RESERVE' and im.quantity_delta=-ir.quantity
          and im.idempotency_key='reserve:' || ir.id
      )
    )
    or exists (
      select from public.inventory_reservations ir
      left join public.order_items i on i.id=ir.order_item_id
      where ir.order_id=o.id and (i.id is null or i.order_id<>o.id
        or i.product_id is distinct from ir.product_id or i.quantity<>ir.quantity
        or ir.status<>'HELD' or ir.released_at is not null)
    )
    or exists (
      select from public.inventory_movements im
      where im.order_id=o.id and im.movement_type in ('RELEASE','RETURN')
    ) then
    v_review_reason := 'CAPTURE_INVENTORY_REQUIRES_REVIEW';
  end if;

  if v_review_reason is not null then
    insert into public.payment_records(order_id,payment_id,gateway_order_id,payment_method,amount_paise,
      currency,status,evidence_class,captured_at,verified_at,evidence,is_unresolved)
    values(o.id,p_payment_id,p_provider_order_id,'RAZORPAY',p_amount,'INR','CAPTURED',
      'GATEWAY_VERIFIED',now(),now(),jsonb_build_object('eventId',p_event_id,'provider','razorpay',
        'requiresReview',true,'reviewReason',v_review_reason,'expectedAmountPaise',o.total_amount,
        'receivedAmountPaise',p_amount,'previousOrderStatus',o.status),true);
    update public.orders set razorpay_payment_id=coalesce(razorpay_payment_id,p_payment_id),
      is_payment_unresolved=true,is_reservation_held=true,reservation_held_reason=v_review_reason,
      updated_at=now() where id=o.id returning * into o;
    return jsonb_build_object('fresh',false,'requiresReview',true,'order',jsonb_build_object(
      'order_number',o.order_number,'customer_name',o.customer_name,'customer_email',o.customer_email,
      'customer_phone',o.customer_phone,'shipping_address',o.shipping_address,'created_at',o.created_at,
      'subtotal',o.subtotal,'discount_amount',o.discount_amount,'shipping_amount',o.shipping_amount,
      'total_amount',o.total_amount,'status',o.status,'payment_status',o.payment_status),
      'items',(select jsonb_agg(to_jsonb(i)) from public.order_items i where i.order_id=o.id));
  end if;

  if o.razorpay_payment_id is null then
    insert into public.payment_records(order_id,payment_id,gateway_order_id,payment_method,amount_paise,
      currency,status,evidence_class,captured_at,verified_at,evidence)
    values(o.id,p_payment_id,p_provider_order_id,'RAZORPAY',p_amount,'INR','CAPTURED',
      'GATEWAY_VERIFIED',now(),now(),jsonb_build_object('eventId',p_event_id,'provider','razorpay'));
    update public.orders set razorpay_payment_id=p_payment_id,payment_status='PAID',status='CONFIRMED',
      amount_paid_paise=p_amount,razorpay_review_reason=null,updated_at=now() where id=o.id returning * into o;
    fresh := true;
  else
    raise exception 'Payment identity conflict';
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
  public.process_storefront_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text),
  public.checkout_bind_razorpay(text,text,text),public.checkout_record_razorpay(text,text,text,bigint,text,text,text,text)
  from public,anon,authenticated;
grant execute on function public.process_storefront_checkout(text,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text),
  public.process_storefront_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text),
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
