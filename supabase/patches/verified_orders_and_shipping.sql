-- Review only. Requires standard checkout and durable evidence journal migrations.
-- No historical rows are changed. Apply atomically before the matching API release.
begin;

-- Owner-only mode policy table. No API role (including service_role) can read/write it,
-- and NO session-settable GUC can enable Razorpay Test Mode in production.
create table if not exists public.razorpay_mode_policy (
  id boolean primary key default true check (id),
  allow_test_mode boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.razorpay_mode_policy(id, allow_test_mode)
values (true, false)
on conflict (id) do nothing;
alter table public.razorpay_mode_policy enable row level security;
revoke all on public.razorpay_mode_policy from public, anon, authenticated, service_role;

-- Authoritative capture evidence gate.
-- Production requires live Razorpay mode; Test Mode is allowed ONLY when the database owner
-- explicitly enables allow_test_mode in public.razorpay_mode_policy (never via session GUC).
create or replace function public.order_has_capture(o public.orders)
returns boolean language sql stable security definer set search_path = '' as $$
  select o.total_amount > 0 and o.amount_paid_paise = o.total_amount
    and o.payment_status in ('PAID','PARTIALLY_REFUNDED','REFUNDED')
    and not coalesce(o.is_payment_unresolved,false)
    and exists (
      select from public.payment_records p where p.order_id=o.id
        and p.status in ('CAPTURED','REFUNDED') and not p.is_unresolved
        and p.currency='INR' and p.amount_paise=o.total_amount
        and p.payment_method=o.payment_method
        and ((o.payment_method='RAZORPAY'
          and (o.razorpay_mode = 'live'
            or (o.razorpay_mode = 'test'
              and exists (
                select 1 from public.razorpay_mode_policy mp
                where mp.id and mp.allow_test_mode
              )))
          and p.evidence_class='GATEWAY_VERIFIED' and p.gateway_order_id=o.razorpay_order_id
          and p.payment_id=o.razorpay_payment_id and p.payment_id like 'pay\_%'
          and p.gateway_order_id like 'order\_%'
          and coalesce(p.evidence->>'mode', o.razorpay_mode) = o.razorpay_mode)
          or (o.payment_method in ('WHATSAPP_UPI','WHATSAPP_BANK_TRANSFER','CASH_ON_DELIVERY')
            and p.evidence_class='ADMIN_ATTESTED'))
        and (o.payment_status <> 'PAID' or p.status='CAPTURED')
    )
    and (select count(*) from public.payment_records p where p.order_id=o.id
         and p.status in ('CAPTURED','REFUNDED'))=1;
$$;
revoke all on function public.order_has_capture(public.orders) from public, anon, authenticated;

-- Single authoritative refund settlement criterion shared by financial metrics,
-- customer refund status, and cancellation diagnostics. Excludes unresolved settlements.
create or replace function public.refund_is_authoritatively_settled(r public.refunds, o public.orders)
returns boolean language sql immutable set search_path = '' as $$
  select not coalesce(r.is_unresolved, false)
    and coalesce(r.amount_paise, 0) > 0
    and (
      (r.status = 'COMPLETED'
        and r.settlement_evidence is not null
        and nullif(btrim(r.settlement_reference), '') is not null)
      or (r.status = 'PROCESSED'
        and o.payment_method = 'RAZORPAY'
        and o.razorpay_payment_id is not null
        and r.razorpay_payment_id = o.razorpay_payment_id
        and r.razorpay_refund_id is not null
        and r.settlement_reference = r.razorpay_refund_id
        and r.settlement_evidence is not null
        and r.settlement_evidence->>'paymentId' = o.razorpay_payment_id
        and r.settlement_evidence->>'refundId' = r.razorpay_refund_id)
    );
$$;
revoke all on function public.refund_is_authoritatively_settled(public.refunds, public.orders) from public, anon, authenticated;
grant execute on function public.refund_is_authoritatively_settled(public.refunds, public.orders) to service_role;

-- PostgREST computed field. Respect owner clearances without erasing historical review reasons.
create or replace function public.order_requires_review(o public.orders)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(o.is_payment_unresolved,false) or coalesce(o.is_reservation_held,false)
    or (o.payment_method='RAZORPAY' and (
      (o.payment_status='PAID' and public.order_has_capture(o) is not true)
      or public.razorpay_has_active_hold(o.id)
      or public.razorpay_has_open_review(o.id)
      or public.razorpay_has_capture_exception(o)
      or ((o.razorpay_review_reason is not null or public.razorpay_order_has_blocking_association(o.id))
        and public.razorpay_all_holds_cleared_for(o.id,'CLEARED_FOR_FULFILLMENT') is not true)
    ));
$$;
revoke all on function public.order_requires_review(public.orders) from public, anon, authenticated;
grant execute on function public.order_requires_review(public.orders) to service_role;

-- Protects verified orders against invalidation:
-- 1. Requires authoritative live Razorpay capture evidence (Test Mode opt-in only) for PAID / confirmation / fulfillment.
-- 2. Prevents changing payment_method, total_amount, amount_paid_paise, razorpay_order_id, razorpay_payment_id,
--    or razorpay_mode on verified/paid/post-pending Razorpay orders.
-- 3. Preserves legitimate refund (PAID -> PARTIALLY_REFUNDED -> REFUNDED), status, and reconciliation-flag transitions.
create or replace function public.guard_verified_order()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Lock payment identity on already-paid / verified / refunded Razorpay orders.
  -- Historical incorrectly confirmed orders still in payment_status='PENDING' remain
  -- reconcilable (either to CANCELLED/unresolved or to PAID with live GATEWAY_VERIFIED capture).
  if tg_op = 'UPDATE' and old.payment_method = 'RAZORPAY'
    and old.payment_status in ('PAID','PARTIALLY_REFUNDED','REFUNDED') then
    if new.payment_method is distinct from old.payment_method
      or new.total_amount is distinct from old.total_amount
      or new.amount_paid_paise is distinct from old.amount_paid_paise
      or new.razorpay_order_id is distinct from old.razorpay_order_id
      or new.razorpay_payment_id is distinct from old.razorpay_payment_id
      or new.razorpay_mode is distinct from old.razorpay_mode then
      raise exception 'Verified Razorpay order payment identity is immutable' using errcode = '23514';
    end if;
    -- Do not allow rolling back payment_status out of verified/refunded states.
    if new.payment_status is distinct from old.payment_status and not (
      (old.payment_status = 'PAID' and new.payment_status in ('PARTIALLY_REFUNDED','REFUNDED'))
      or (old.payment_status = 'PARTIALLY_REFUNDED' and new.payment_status = 'REFUNDED')
    ) then
      raise exception 'Invalid payment status transition on verified Razorpay order' using errcode = '23514';
    end if;
  end if;

  if new.payment_method = 'RAZORPAY' and (
      (new.payment_status = 'PAID' and (tg_op = 'INSERT' or old.payment_status is distinct from 'PAID'))
      or (new.status in ('CONFIRMED','PROCESSING','PACKED','SHIPPED','OUT_FOR_DELIVERY','DELIVERED')
          and (tg_op = 'INSERT' or new.status is distinct from old.status))
    ) then
    if new.payment_status is distinct from 'PAID' or new.status = 'PENDING'
      or public.order_has_capture(new) is not true then
      raise exception 'Verified Razorpay capture required' using errcode = '23514';
    end if;
    if new.status in ('PROCESSING','PACKED','SHIPPED','OUT_FOR_DELIVERY','DELIVERED')
      and public.inventory_fulfillment_payment_verified(new.id) is not true then
      raise exception 'Payment review required' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;
revoke all on function public.guard_verified_order() from public, anon, authenticated;
drop trigger if exists guard_verified_order on public.orders;
create trigger guard_verified_order
  after insert or update of status,payment_status,total_amount,amount_paid_paise,payment_method,razorpay_order_id,razorpay_payment_id,razorpay_mode
  on public.orders
  for each row execute function public.guard_verified_order();

-- Serialize corrections with shipment creation. Never re-run inventory transitions on an edit.
create or replace function public.admin_save_order_fulfillment(
  p_order_ref text, p_tracking_number text, p_carrier text, p_notes text,
  p_actor_id text, p_actor_email text, p_actor_role text, p_ip_address text, p_user_agent text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  o public.orders%rowtype;
  f public.fulfillments%rowtype;
  previous jsonb;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Forbidden' using errcode='42501'; end if;
  if coalesce(length(trim(p_carrier)),0) not between 1 and 100
     or coalesce(length(trim(p_tracking_number)),0) not between 1 and 100 then
    raise exception 'Courier and AWB required' using errcode='22023';
  end if;
  select * into strict o from public.orders
    where order_number=upper(trim(p_order_ref)) or id::text=p_order_ref for update;
  if public.order_has_capture(o) is not true
     or public.inventory_fulfillment_payment_verified(o.id) is not true then
    raise exception 'Verified payment required' using errcode='23514';
  end if;
  select * into f from public.fulfillments where order_id=o.id and status is distinct from 'CANCELLED'
    order by shipped_at desc nulls last,id desc limit 1 for update;
  if not found then
    return public.admin_create_order_fulfillment(p_order_ref,p_tracking_number,p_carrier,p_notes,
      p_actor_id,p_actor_email,p_actor_role,p_ip_address,p_user_agent);
  end if;
  if o.status not in ('SHIPPED','OUT_FOR_DELIVERY','DELIVERED') then
    raise exception 'Existing fulfillment requires review' using errcode='23514';
  end if;
  previous := jsonb_build_object('carrier',f.carrier,'trackingNumber',f.tracking_number);
  update public.fulfillments set carrier=trim(p_carrier), tracking_number=trim(p_tracking_number)
    where id=f.id returning * into f;
  insert into public.activity_audit_logs(actor_id,actor_email,actor_role,table_name,record_id,action,
    after_state,ip_address,user_agent)
  values(p_actor_id,p_actor_email,p_actor_role,'Fulfillment',f.id::text,'UPDATE',
    jsonb_build_object('previous',previous,'carrier',f.carrier,'trackingNumber',f.tracking_number,'orderNumber',o.order_number),
    p_ip_address,left(p_user_agent,1024));
  return jsonb_build_object('order',to_jsonb(o),'fulfillment',to_jsonb(f));
end;
$$;
revoke all on function public.admin_save_order_fulfillment(text,text,text,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.admin_save_order_fulfillment(text,text,text,text,text,text,text,text,text) to service_role;

create or replace function public.admin_get_financial_overview_metrics()
returns jsonb language sql security definer set search_path = '' as $$
  with paid as (
    select o.* from public.orders o
    where o.status <> 'PENDING' and public.order_has_capture(o) and not public.order_requires_review(o)
  ), totals as (
    select coalesce((select sum(total_amount) from paid),0) gross,
      coalesce((select sum(r.amount_paise) from public.refunds r join paid o on o.id=r.order_id
        where public.refund_is_authoritatively_settled(r, o)),0) settled
  )
  select jsonb_build_object('confirmedPaymentPaise',gross,'settledRefundPaise',settled,
    'totalRevenuePaise',greatest(gross-settled,0)) from totals;
$$;

create or replace function public.admin_get_overview_metrics_before_inventory()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_live_products bigint := 0;
  v_low_stock bigint := 0;
  v_active_orders bigint := 0;
  v_total_orders bigint := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception '%', jsonb_build_object('code', 'FORBIDDEN', 'message', 'Admin overview metrics are not authorized.')::text using errcode = '42501';
  end if;

  -- Products metrics (low stock alerts apply to new items only)
  select
    coalesce(count(*) filter (where status in ('PUBLISHED', 'ACTIVE')), 0),
    coalesce(
      count(*) filter (
        where stock > 0
          and stock <= 2
          and status not in ('ARCHIVED', 'DRAFT')
          and (product_type = 'Fresh Find' or condition = 'New With Tags')
      ),
      0
    )
  into v_live_products, v_low_stock
  from public.products;

  select count(*) filter (where status in ('CONFIRMED','PACKED','PROCESSING')), count(*)
    into v_active_orders,v_total_orders from public.orders o
    where o.status not in ('PENDING','CANCELLED','REFUNDED','RETURNED')
      and public.order_has_capture(o) and not public.order_requires_review(o);
  return jsonb_build_object('liveProductsCount',v_live_products,'lowStockCount',v_low_stock,
    'activeOrdersCount',v_active_orders,'totalOrdersCount',v_total_orders,
    'totalRevenuePaise',(public.admin_get_financial_overview_metrics()->'totalRevenuePaise'));
end;
$$;
revoke all on function public.admin_get_overview_metrics_before_inventory() from public,anon,authenticated,service_role;
revoke all on function public.admin_get_financial_overview_metrics() from public,anon,authenticated;
grant execute on function public.admin_get_financial_overview_metrics() to service_role;

-- Requests never release reservations. The order row serializes requests, capture,
-- dispatch and Owner review. Only the service endpoints may invoke these RPCs.
-- Rejected requests remain in history without blocking subsequent legitimate requests:
-- at most ONE open (status = 'REQUESTED') request is allowed per order.
create table if not exists public.order_cancellation_requests (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id),
  customer_id uuid not null,
  reason text not null check (length(btrim(reason)) between 1 and 1000),
  status text not null default 'REQUESTED' check (status in ('REQUESTED','APPROVED','REJECTED')),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references public.admin_users(id),
  decision_reason text,
  check ((status='REQUESTED' and decided_at is null and decided_by is null and decision_reason is null)
    or (status<>'REQUESTED' and decided_at is not null and decided_by is not null
      and coalesce(length(btrim(decision_reason)),0) between 1 and 1000))
);
alter table public.order_cancellation_requests drop constraint if exists order_cancellation_requests_order_id_key;
create unique index if not exists uq_order_cancellation_requests_open
  on public.order_cancellation_requests (order_id)
  where status = 'REQUESTED';
alter table public.order_cancellation_requests enable row level security;
revoke all on public.order_cancellation_requests from public,anon,authenticated,service_role;

create or replace function public.order_cancellation_info(o public.orders)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'eligible', o.status in ('PENDING','CONFIRMED','PROCESSING','PACKED')
      and not public.inventory_has_shipped(o.id) and o.payment_status <> 'REFUNDED'
      and not exists (
        select 1 from public.order_cancellation_requests open_req
        where open_req.order_id = o.id and open_req.status = 'REQUESTED'
      ),
    'shipped', public.inventory_has_shipped(o.id),
    'requestId',r.id,'status',r.status,'reason',r.reason,
    'refundStatus',case
      when o.payment_status='REFUNDED' and o.amount_paid_paise>0 and f.settled=o.amount_paid_paise
        and not f.pending and not o.is_payment_unresolved
        and not f.unresolved then 'SETTLED'
      when f.unresolved then 'REVIEW'
      when f.pending then 'PENDING'
      when f.settled>0 and f.settled<o.amount_paid_paise then 'PARTIAL'
      when o.status='CANCELLED' and (o.amount_paid_paise>0 or o.payment_status in ('PAID','REFUNDED','PARTIALLY_REFUNDED'))
        then 'REVIEW' end
  )
  from (
    select coalesce(sum(r_ref.amount_paise) filter (where public.refund_is_authoritatively_settled(r_ref, o)),0) settled,
    coalesce(bool_or(coalesce(r_ref.is_unresolved,false) or r_ref.status='FAILED'),false) unresolved,
    coalesce(bool_or(r_ref.status in ('REQUESTED','APPROVED','PENDING','PENDING_SETTLEMENT')),false) pending
    from public.refunds r_ref where r_ref.order_id=o.id
  ) f left join lateral (
    select req.*
    from public.order_cancellation_requests req
    where req.order_id=o.id and req.customer_id=o.customer_id
    order by (req.status='REQUESTED') desc, req.requested_at desc, req.id desc
    limit 1
  ) r on true;
$$;
revoke all on function public.order_cancellation_info(public.orders) from public,anon,authenticated;
grant execute on function public.order_cancellation_info(public.orders) to service_role;

create or replace function public.customer_request_order_cancellation(
  p_order_number text, p_customer_id uuid, p_reason text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.orders%rowtype;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  if coalesce(length(btrim(p_reason)),0) not between 1 and 1000 then raise invalid_parameter_value; end if;
  select * into o from public.orders where order_number=p_order_number and customer_id=p_customer_id for update;
  if not found then raise no_data_found; end if;
  if exists(select from public.order_cancellation_requests where order_id=o.id and customer_id=p_customer_id
       and status='REQUESTED' and reason=btrim(p_reason)) then
    return public.order_cancellation_info(o);
  end if;
  if (public.order_cancellation_info(o)->>'eligible')::boolean is not true then
    raise exception 'Cancellation unavailable' using errcode='23514';
  end if;
  insert into public.order_cancellation_requests(order_id,customer_id,reason)
    values(o.id,p_customer_id,btrim(p_reason));
  return public.order_cancellation_info(o);
end;
$$;
revoke all on function public.customer_request_order_cancellation(text,uuid,text) from public,anon,authenticated;
grant execute on function public.customer_request_order_cancellation(text,uuid,text) to service_role;

-- Permit the existing atomic cancellation RPC to handle clean paid Razorpay orders.
-- Validates the EXACT installed prosrc SHA-256 fingerprint before modifying admin_cancel_order.
-- Preserves its fully settled path, shipment checks, historical reconciliation,
-- inventory release, coupon trigger, refund balance calculation, and idempotency keys.
-- Also blocks releasing reservations when held, review-flagged, or linked to late capture exceptions.
do $policy$
declare
  c_expected_fp constant text := '155827d9f87e6e57488f1d94f5e426c4966db1cb0e4f6de304845e4f87a33d02';
  v_actual_fp text;
  src text := replace(pg_get_functiondef('public.admin_cancel_order(text,text,uuid,text)'::regprocedure),chr(13),'');
  marker text := 'v_order.payment_method=''RAZORPAY'' and v_order.payment_status=''REFUNDED''';
  paid text := $paid$(v_order.payment_method='RAZORPAY' and v_order.payment_status='PAID'
      and v_order.status in ('CONFIRMED','PROCESSING','PACKED')
      and v_captured=v_order.total_amount and public.order_has_capture(v_order) is true
      and public.order_requires_review(v_order) is false and v_order.reservation_held_reason is null
      and v_committed<=v_captured
      and not exists(select from public.refunds where order_id=v_order.id and is_unresolved))
      or $paid$;
  review_guard text := 'elsif v_order.is_payment_unresolved or v_order.is_reservation_held or v_order.reservation_held_reason is not null
        or public.razorpay_has_capture_exception(v_order)
        or public.razorpay_has_open_review(v_order.id)
        or public.razorpay_has_active_hold(v_order.id)
        or (not v_has_capture and (nullif(btrim(v_order.utr_number),'''') is not null
          or nullif(btrim(v_order.payment_proof_url),'''') is not null))';
begin
  if strpos(src, paid) > 0 and strpos(src, 'public.razorpay_has_capture_exception(v_order)') > 0 then
    -- Already patched by this exact revision (idempotent replay).
    return;
  end if;

  select encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')
    into v_actual_fp
    from pg_proc
   where oid = 'public.admin_cancel_order(text,text,uuid,text)'::regprocedure;

  if v_actual_fp is distinct from c_expected_fp then
    raise exception 'admin_cancel_order fingerprint mismatch: expected %, found %. Refusing to modify unknown definition.',
      c_expected_fp, v_actual_fp;
  end if;

  if strpos(src,marker)=0 or strpos(src,'public.inventory_release_order(')=0
    or strpos(src,'REFUND_OBLIGATION_CREATED')=0 or strpos(src,'v_committed')=0 then
    raise exception 'Unexpected admin_cancel_order definition. Review the installed cancellation policy.';
  end if;
  if strpos(src,'elsif v_order.is_payment_unresolved')=0 then
    raise exception 'Missing payment review guard in admin_cancel_order';
  end if;

  src := replace(src, 'elsif v_order.is_payment_unresolved', review_guard);
  execute replace(src, marker, paid || marker);
end;
$policy$;

create or replace function public.admin_review_order_cancellation(
  p_order_ref text,p_request_id uuid,p_decision text,p_reason text,p_actor_id uuid,p_ip_address text,
  p_inventory_decision text default null,p_confirmed boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  o public.orders%rowtype;
  r public.order_cancellation_requests%rowtype;
  result jsonb;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  perform 1 from public.admin_users where id=p_actor_id and role='owner' and is_active for share;
  if not found then raise insufficient_privilege; end if;
  if coalesce(p_decision,'') not in ('APPROVE','REJECT') or coalesce(length(btrim(p_reason)),0) not between 1 and 1000 then
    raise invalid_parameter_value;
  end if;
  select * into strict o from public.orders where id::text=p_order_ref or order_number=p_order_ref for update;
  select * into r from public.order_cancellation_requests
    where order_id=o.id and customer_id=o.customer_id and id=p_request_id for update;
  if not found or r.status<>'REQUESTED' or o.status not in ('PENDING','CONFIRMED','PROCESSING','PACKED')
    or public.inventory_has_shipped(o.id) then
    raise exception '{"code":"ORDER_CONFLICT","message":"This request is no longer open. Refresh the order."}';
  end if;
  update public.order_cancellation_requests
    set status=case when p_decision='REJECT' then 'REJECTED' else 'APPROVED' end,
        decided_by=p_actor_id,decided_at=now(),decision_reason=btrim(p_reason)
    where id=r.id;
  if p_decision='REJECT' then
    result:=jsonb_build_object('outcome','REJECTED','order',to_jsonb(o),
      'order_items',(select jsonb_agg(to_jsonb(i)) from public.order_items i where order_id=o.id));
  else
    if p_inventory_decision is null then
      result:=public.admin_cancel_order(o.id::text,p_reason,p_actor_id,p_ip_address);
    else
      result:=public.admin_reconcile_cancellation_inventory(o.id::text,p_inventory_decision,p_reason,p_confirmed,p_actor_id,p_ip_address);
    end if;
    if result->>'outcome' is distinct from 'CANCELLED' then
      update public.order_cancellation_requests set status='REQUESTED',decided_by=null,decided_at=null,
        decision_reason=null where id=r.id;
    end if;
  end if;
  select * into strict o from public.orders where id=r.order_id;
  return result || jsonb_build_object('order',to_jsonb(o)||jsonb_build_object(
    'order_cancellation_info',public.order_cancellation_info(o),'order_requires_review',public.order_requires_review(o)));
end;
$$;
revoke all on function public.admin_review_order_cancellation(text,uuid,text,text,uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function public.admin_review_order_cancellation(text,uuid,text,text,uuid,text,text,boolean) to service_role;

-- Stop a stale dispatch or direct cancellation racing a customer request.
create or replace function public.guard_cancellation_request()
returns trigger language plpgsql security definer set search_path = '' as $$
declare target_id uuid;
begin
  if tg_table_name='orders' then
    if new.status is not distinct from old.status or new.status not in ('SHIPPED','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')
      then return new; end if;
    target_id:=new.id;
  else
    target_id:=new.order_id;
    perform 1 from public.orders where id=target_id for update;
  end if;
  if exists(select from public.order_cancellation_requests where order_id=target_id and status='REQUESTED') then
    raise exception '{"code":"ORDER_CONFLICT","message":"Review the open customer cancellation request first."}';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_cancellation_request() from public,anon,authenticated,service_role;
drop trigger if exists guard_cancellation_request on public.orders;
create trigger guard_cancellation_request before update of status on public.orders
  for each row execute function public.guard_cancellation_request();
drop trigger if exists guard_cancellation_request on public.fulfillments;
create trigger guard_cancellation_request before insert or update of status,shipped_at,delivered_at on public.fulfillments
  for each row execute function public.guard_cancellation_request();

notify pgrst, 'reload schema';
commit;
