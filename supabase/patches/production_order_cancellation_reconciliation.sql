begin;

do $$
begin
  if to_regclass('public.orders') is null
    or to_regclass('public.order_items') is null
    or to_regclass('public.products') is null
    or to_regclass('public.inventory_reservations') is null
    or to_regclass('public.inventory_movements') is null
    or to_regclass('public.coupon_redemptions') is null
    or to_regclass('public.coupons') is null
    or to_regclass('public.activity_audit_logs') is null
    or to_regprocedure('public.admin_cancel_order(text,text,uuid,text)') is null
    or to_regprocedure('public.inventory_release_order(uuid,text,text)') is null then
    raise exception 'Cancellation reconciliation prerequisites are not installed.';
  end if;
end;
$$;

alter table public.coupon_redemptions
  add column if not exists redemption_status text not null default 'ACTIVE',
  add column if not exists restored_at timestamptz,
  add column if not exists restoration_reason text,
  add column if not exists restored_by text;

do $$
begin
  if not exists (
    select from pg_constraint where conrelid = 'public.coupon_redemptions'::regclass
      and conname = 'coupon_redemptions_status_check'
  ) then
    alter table public.coupon_redemptions add constraint coupon_redemptions_status_check
      check (redemption_status in ('ACTIVE','RESTORED'));
  end if;
  if not exists (
    select from pg_constraint where conrelid = 'public.coupon_redemptions'::regclass
      and conname = 'coupon_redemptions_restoration_shape_check'
  ) then
    alter table public.coupon_redemptions add constraint coupon_redemptions_restoration_shape_check
      check (
        (redemption_status = 'ACTIVE' and restored_at is null and restoration_reason is null and restored_by is null)
        or (redemption_status = 'RESTORED' and restored_at is not null and nullif(btrim(restoration_reason), '') is not null)
      );
  end if;
end;
$$;

create index if not exists idx_coupon_redemptions_order_status
  on public.coupon_redemptions (order_id, redemption_status);

create table if not exists public.order_cancellation_reconciliations (
  order_id uuid primary key references public.orders(id) on delete restrict,
  inventory_decision text not null check (inventory_decision in ('RESTORE_STOCK','NO_STOCK_CHANGE')),
  reason text not null check (length(btrim(reason)) between 10 and 1000),
  actor_id text not null,
  actor_email text not null,
  item_count integer not null check (item_count > 0),
  created_at timestamptz not null default now()
);

create table if not exists public.order_cancellation_reconciliation_items (
  order_id uuid not null references public.order_cancellation_reconciliations(order_id) on delete restrict,
  order_item_id uuid not null references public.order_items(id) on delete restrict,
  product_id uuid not null references public.products(id) on delete restrict,
  serial_number_snapshot text,
  product_name_snapshot text not null,
  selected_variant text,
  variant_key text,
  quantity integer not null check (quantity > 0),
  stock_before integer not null check (stock_before >= 0),
  stock_after integer not null check (stock_after >= 0),
  restored_quantity integer not null check (restored_quantity >= 0),
  primary key (order_id, order_item_id),
  check (stock_after = stock_before + restored_quantity)
);

create index if not exists idx_order_cancellation_reconciliation_items_product
  on public.order_cancellation_reconciliation_items (product_id, order_id);

alter table public.order_cancellation_reconciliations enable row level security;
alter table public.order_cancellation_reconciliation_items enable row level security;
revoke all on public.order_cancellation_reconciliations,
  public.order_cancellation_reconciliation_items from public, anon, authenticated, service_role;
grant select on public.order_cancellation_reconciliations,
  public.order_cancellation_reconciliation_items to service_role;

create or replace function public.inventory_lock_order_coupon_redemptions(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1
  from public.coupons c
  join public.coupon_redemptions r on r.coupon_id = c.id
  where r.order_id = p_order_id and r.redemption_status = 'ACTIVE'
  order by c.id
  for update of c;

  perform 1 from public.coupon_redemptions
  where order_id = p_order_id and redemption_status = 'ACTIVE'
  order by id
  for update;
end;
$$;
revoke all on function public.inventory_lock_order_coupon_redemptions(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.inventory_restore_order_coupon_quota(
  p_order_id uuid, p_reason text, p_actor_id text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_redemption public.coupon_redemptions%rowtype;
  v_usage_count integer;
  v_quota_restored boolean;
  v_actor_email text;
  v_actor_role text;
  v_restored_count integer := 0;
begin
  select email, role into v_actor_email, v_actor_role
  from public.admin_users
  where id::text = nullif(btrim(p_actor_id), '') and is_active;

  for v_redemption in
    select * from public.coupon_redemptions
    where order_id = p_order_id and redemption_status = 'ACTIVE'
    order by id
    for update
  loop
    v_quota_restored := false;

    if v_redemption.coupon_id is not null then
      select usage_count into v_usage_count
      from public.coupons
      where id = v_redemption.coupon_id
      for update;

      if found then
        if v_usage_count <= 0 then
          raise exception '%', jsonb_build_object(
            'code','COUPON_QUOTA_INTEGRITY_CONFLICT',
            'message','Coupon usage is already zero; cancellation was rolled back to prevent corrupting redemption quota.'
          )::text using errcode = '23514';
        end if;
        update public.coupons
        set usage_count = usage_count - 1, updated_at = clock_timestamp()
        where id = v_redemption.coupon_id;
        v_quota_restored := true;
      end if;
    end if;

    update public.coupon_redemptions
    set redemption_status = 'RESTORED',
      restored_at = clock_timestamp(),
      restoration_reason = left(btrim(p_reason), 1000),
      restored_by = nullif(btrim(p_actor_id), '')
    where id = v_redemption.id and redemption_status = 'ACTIVE';

    if not found then
      raise exception 'Coupon redemption changed while its order was being cancelled.' using errcode = '40001';
    end if;

    insert into public.activity_audit_logs
      (actor_id,actor_email,actor_role,table_name,record_id,action,before_state,after_state)
    values
      (coalesce(nullif(btrim(p_actor_id), ''),'system'),v_actor_email,
       case when v_actor_role = 'owner' then 'owner' else 'system' end,
       'CouponRedemption',v_redemption.id::text,'STATUS_CHANGE',
       jsonb_build_object('status','ACTIVE','couponCode',v_redemption.coupon_code),
       jsonb_build_object('status','RESTORED','orderId',p_order_id,'couponCode',v_redemption.coupon_code,
         'quotaRestored',v_quota_restored,'reason',left(btrim(p_reason),1000)));

    v_restored_count := v_restored_count + case when v_quota_restored then 1 else 0 end;
  end loop;

  return v_restored_count;
end;
$$;
revoke all on function public.inventory_restore_order_coupon_quota(uuid,text,text)
  from public, anon, authenticated, service_role;

create or replace function public.inventory_cancellation_reconciliation_valid(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.order_cancellation_reconciliations r
    where r.order_id = p_order_id
      and r.item_count = (select count(*) from public.order_items oi where oi.order_id = p_order_id)
      and not exists (
        select 1
        from public.inventory_reservations ir
        where ir.order_id = p_order_id
      )
      and not exists (
        select 1
        from public.order_items oi
        left join public.order_cancellation_reconciliation_items ri
          on ri.order_id = p_order_id and ri.order_item_id = oi.id
        left join public.inventory_movements m
          on m.idempotency_key = 'cancel-reconcile:' || p_order_id::text || ':' || oi.id::text
        where oi.order_id = p_order_id and (
          ri.order_item_id is null
          or ri.quantity <> oi.quantity
          or m.id is null
          or m.order_id <> p_order_id
          or m.reservation_id is not null
          or m.product_id <> ri.product_id
          or m.product_id_snapshot <> ri.product_id
          or m.variant_key is distinct from ri.variant_key
          or m.movement_type <> 'ADJUSTMENT'
          or m.quantity_delta <> ri.restored_quantity
          or m.stock_before <> ri.stock_before
          or m.stock_after <> ri.stock_after
          or ri.restored_quantity <> case when r.inventory_decision = 'RESTORE_STOCK' then oi.quantity else 0 end
        )
      )
      and not exists (
        select 1 from public.order_cancellation_reconciliation_items ri
        left join public.order_items oi on oi.id = ri.order_item_id and oi.order_id = p_order_id
        where ri.order_id = p_order_id and oi.id is null
      )
  );
$$;
revoke all on function public.inventory_cancellation_reconciliation_valid(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.inventory_cancellation_review_items(p_order_id uuid)
returns table (
  order_item_id uuid,
  product_id uuid,
  serial_number text,
  name text,
  quantity integer,
  size text,
  product_stock integer,
  variant_key text,
  variant_label text,
  current_stock integer,
  can_restore boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select oi.id, p.id, oi.serial_number, coalesce(oi.name,'Unknown product'), oi.quantity, oi.size, p.stock,
    case when coalesce(p.variants,'[]'::jsonb) = '[]'::jsonb then null
      when v.match_count = 1 then v.variant_key else null end,
    case when coalesce(p.variants,'[]'::jsonb) = '[]'::jsonb then null
      when v.match_count = 1 then v.variant_label else null end,
    case when coalesce(p.variants,'[]'::jsonb) = '[]'::jsonb then p.stock
      when v.match_count = 1 then v.variant_stock else null end,
    p.id is not null and (
      coalesce(p.variants,'[]'::jsonb) = '[]'::jsonb or v.match_count = 1
    )
  from public.order_items oi
  left join lateral (
    select candidate.*
    from public.products candidate
    where candidate.id = oi.product_id
      or (oi.product_id is null and nullif(btrim(oi.serial_number),'') is not null
        and upper(btrim(candidate.serial_number)) = upper(btrim(oi.serial_number)))
    order by (candidate.id = oi.product_id) desc, candidate.id
    limit 1
  ) p on true
  left join lateral (
    select count(*)::integer as match_count,
      min(nullif(btrim(v->>'id'),'')) as variant_key,
      min(coalesce(nullif(btrim(v->>'size'),''),nullif(btrim(v->>'name'),''),v->>'id')) as variant_label,
      min((v->>'stock')::integer) as variant_stock
    from jsonb_array_elements(coalesce(p.variants,'[]'::jsonb)) as variants(v)
    where nullif(btrim(oi.size),'') is not null
      and (
        lower(btrim(coalesce(v->>'id',''))) = lower(btrim(oi.size))
        or lower(btrim(coalesce(v->>'size',''))) = lower(btrim(oi.size))
        or lower(btrim(coalesce(v->>'name',''))) = lower(btrim(oi.size))
      )
  ) v on true
  where oi.order_id = p_order_id
  order by oi.id;
$$;
revoke all on function public.inventory_cancellation_review_items(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.admin_get_cancellation_review(p_order_ref text, p_actor_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_items jsonb;
  v_manual_eligible boolean;
  v_reason_code text;
  v_message text;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise insufficient_privilege; end if;
  if not exists (
    select from public.admin_users where id = p_actor_id and role = 'owner' and is_active
  ) then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','An active Owner is required.')::text using errcode = '42501';
  end if;

  select * into v_order from public.orders
  where id::text = lower(btrim(p_order_ref)) or order_number = upper(btrim(p_order_ref));
  if not found then
    raise exception '%', jsonb_build_object('code','ORDER_NOT_FOUND','message','Order was not found.')::text using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'orderItemId',i.order_item_id,
    'productId',i.product_id,
    'serialNumber',i.serial_number,
    'name',i.name,
    'quantity',i.quantity,
    'size',i.size,
    'productStock',i.product_stock,
    'variantKey',i.variant_key,
    'variantLabel',i.variant_label,
    'currentStock',i.current_stock,
    'canRestore',i.can_restore
  ) order by i.order_item_id),'[]'::jsonb)
  into v_items
  from public.inventory_cancellation_review_items(v_order.id) i;

  v_manual_eligible :=
    v_order.status in ('PENDING','CONFIRMED','PROCESSING','PACKED')
    and not public.inventory_has_shipped(v_order.id)
    and not exists (select from public.inventory_reservations where order_id = v_order.id)
    and not exists (
      select from public.inventory_movements
      where order_id = v_order.id and movement_type in ('RELEASE','RETURN','ADJUSTMENT')
    )
    and jsonb_array_length(v_items) > 0
    and not exists (
      select from jsonb_array_elements(v_items) item
      where coalesce((item->>'productId') is null,true)
    );

  v_reason_code := case
    when v_order.status not in ('PENDING','CONFIRMED','PROCESSING','PACKED')
      then 'ORDER_STATUS_NOT_CANCELLABLE'
    when public.inventory_has_shipped(v_order.id) then 'RETURN_WORKFLOW_REQUIRED'
    when exists (select from public.inventory_reservations where order_id = v_order.id)
      then 'RESERVATION_EVIDENCE_INCONSISTENT'
    when exists (
      select from public.inventory_movements
      where order_id = v_order.id and movement_type in ('RELEASE','RETURN','ADJUSTMENT')
    ) then 'PRIOR_INVENTORY_MOVEMENT_EXISTS'
    when jsonb_array_length(v_items) = 0 then 'ORDER_ITEMS_MISSING'
    when exists (
      select from jsonb_array_elements(v_items) item
      where item->>'productId' is null
    ) then 'ORDER_ITEM_PRODUCT_UNRESOLVED'
    else 'NO_RESERVATION_EVIDENCE'
  end;
  v_message := case v_reason_code
    when 'NO_RESERVATION_EVIDENCE' then 'No verified inventory reservation exists for this historical order. Review each item and explicitly choose whether stock was deducted.'
    when 'RETURN_WORKFLOW_REQUIRED' then 'This order has shipped or been delivered. Continue through the physical return workflow; cancellation reconciliation is unavailable.'
    when 'RESERVATION_EVIDENCE_INCONSISTENT' then 'Partial or inconsistent reservation records exist. Inventory was not changed; resolve the ledger discrepancy before cancelling.'
    when 'PRIOR_INVENTORY_MOVEMENT_EXISTS' then 'A prior release, return, or adjustment movement exists. Further stock changes are blocked to prevent duplication.'
    when 'ORDER_ITEM_PRODUCT_UNRESOLVED' then 'One or more ordered items cannot be matched to a current catalog product. Resolve the product mapping before cancellation.'
    when 'ORDER_ITEMS_MISSING' then 'The order has no item lines to reconcile. Inventory was not changed.'
    else 'This order is not eligible for cancellation reconciliation.'
  end;

  return jsonb_build_object(
    'manualEligible',v_manual_eligible,
    'reasonCode',v_reason_code,
    'message',v_message,
    'items',v_items
  );
end;
$$;
revoke all on function public.admin_get_cancellation_review(text,uuid)
  from public, anon, authenticated;
grant execute on function public.admin_get_cancellation_review(text,uuid) to service_role;

create or replace function public.inventory_release_order(p_order_id uuid, p_reason text, p_actor_id text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_line public.inventory_reservations%rowtype;
  v_reconciliation public.order_cancellation_reconciliations%rowtype;
  v_total integer := 0;
begin
  select * into v_reconciliation
  from public.order_cancellation_reconciliations
  where order_id = p_order_id
  for update;

  if found then
    if not public.inventory_cancellation_reconciliation_valid(p_order_id) then return null; end if;
    perform public.inventory_lock_order_coupon_redemptions(p_order_id);
    perform public.inventory_restore_order_coupon_quota(p_order_id, v_reconciliation.reason, p_actor_id);
    select coalesce(sum(restored_quantity),0)::integer into v_total
    from public.order_cancellation_reconciliation_items where order_id = p_order_id;
    return v_total;
  end if;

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

  perform public.inventory_lock_order_coupon_redemptions(p_order_id);
  perform 1 from public.products p
  where exists (select from public.inventory_reservations r where r.order_id = p_order_id and r.product_id = p.id)
  order by p.id for update;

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

  perform public.inventory_restore_order_coupon_quota(p_order_id, p_reason, p_actor_id);
  return v_total;
end;
$$;
revoke all on function public.inventory_release_order(uuid,text,text)
  from public, anon, authenticated, service_role;

create or replace function public.inventory_guard_order_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status is not distinct from old.status then return new; end if;

  if new.status = 'CANCELLED' then
    if old.status not in ('PENDING','CONFIRMED','PROCESSING','PACKED')
      or public.inventory_has_shipped(old.id)
      or new.payment_status is distinct from old.payment_status
      or not exists (select from public.order_items where order_id = old.id)
      or (
        not public.inventory_cancellation_reconciliation_valid(old.id)
        and exists (
          select from public.order_items i
          where i.order_id = old.id and not exists (
            select from public.inventory_reservations r join public.inventory_movements m on m.reservation_id = r.id
            where r.order_item_id = i.id and r.order_id = i.order_id and r.product_id = i.product_id
              and r.quantity = i.quantity and r.status = 'RELEASED' and r.released_at is not null
              and m.order_id = r.order_id and m.product_id = r.product_id
              and m.variant_key is not distinct from r.variant_key
              and m.movement_type = 'RELEASE' and m.quantity_delta = r.quantity
          )
        )
      ) then
      raise exception '%', jsonb_build_object(
        'code','CANCELLATION_REAUTH_REQUIRED',
        'message','Use the authorized cancellation workflow with complete inventory evidence, or route shipped orders through returns.'
      )::text using errcode = '23514';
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
revoke all on function public.inventory_guard_order_status()
  from public, anon, authenticated, service_role;
drop trigger if exists circleup_inventory_guard_order_status on public.orders;
create trigger circleup_inventory_guard_order_status before update of status on public.orders
  for each row execute function public.inventory_guard_order_status();

create or replace function public.admin_reconcile_cancellation_inventory(
  p_order_ref text,
  p_inventory_decision text,
  p_reason text,
  p_confirmed boolean,
  p_actor_id uuid,
  p_ip_address text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_actor_email text;
  v_cancel_probe jsonb;
  v_result jsonb;
  v_review jsonb;
  v_item record;
  v_product public.products%rowtype;
  v_variant_key text;
  v_stock_before integer;
  v_stock_after integer;
  v_product_after integer;
  v_delta integer;
  v_previous_context text;
  v_items jsonb;
  v_existing_decision text;
  v_captured_payment bigint;
  v_committed_refund bigint;
  v_refund_required boolean;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise insufficient_privilege; end if;
  select email into v_actor_email from public.admin_users
  where id = p_actor_id and role = 'owner' and is_active for share;
  if not found then
    raise exception '%', jsonb_build_object('code','FORBIDDEN','message','An active Owner is required.')::text using errcode = '42501';
  end if;
  if p_inventory_decision is null or p_inventory_decision not in ('RESTORE_STOCK','NO_STOCK_CHANGE') then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','Choose whether to restore stock or leave inventory unchanged.')::text using errcode = '22023';
  end if;
  if p_confirmed is distinct from true then
    raise exception '%', jsonb_build_object('code','CANCELLATION_CONFIRMATION_REQUIRED','message','Confirm the inventory decision before cancellation.')::text using errcode = '22023';
  end if;
  if coalesce(length(btrim(p_reason)),0) not between 10 and 1000 then
    raise exception '%', jsonb_build_object('code','VALIDATION_ERROR','message','Provide a reconciliation reason between 10 and 1000 characters.')::text using errcode = '22023';
  end if;

  select * into v_order from public.orders
  where id::text = lower(btrim(p_order_ref)) or order_number = upper(btrim(p_order_ref))
  for update;
  if not found then
    raise exception '%', jsonb_build_object('code','ORDER_NOT_FOUND','message','Order was not found.')::text using errcode = 'P0002';
  end if;

  select inventory_decision into v_existing_decision
  from public.order_cancellation_reconciliations
  where order_id = v_order.id
  for update;
  if found then
    if v_order.status <> 'CANCELLED' then
      raise exception '%', jsonb_build_object(
        'code','CANCELLATION_RECONCILIATION_INCOMPLETE',
        'message','A saved inventory reconciliation exists but cancellation is incomplete. Contact support; do not retry stock changes.'
      )::text using errcode = '23514';
    end if;
    select coalesce(jsonb_agg(to_jsonb(oi) order by oi.id),'[]'::jsonb) into v_items
      from public.order_items oi where oi.order_id = v_order.id;
    select coalesce(sum(p.amount_paise),0) into v_captured_payment
      from public.payment_records p
      where p.order_id = v_order.id and p.status in ('CAPTURED','REFUNDED') and not p.is_unresolved;
    select coalesce(sum(r.amount_paise),0) into v_committed_refund
      from public.refunds r where r.order_id = v_order.id and r.status <> 'REJECTED';
    v_refund_required := greatest(v_captured_payment - v_committed_refund,0) > 0 or exists (
      select from public.refunds r where r.order_id = v_order.id
        and r.status in ('REQUESTED','APPROVED','PENDING_SETTLEMENT','FAILED','PENDING')
    );
    return jsonb_build_object(
      'outcome','CANCELLED','order',to_jsonb(v_order),'order_items',v_items,
      'refund_required',v_refund_required,
      'restored_items_count',(select coalesce(sum(restored_quantity),0) from public.order_cancellation_reconciliation_items where order_id=v_order.id),
      'inventory_decision',v_existing_decision,'idempotent',true
    );
  end if;

  if v_order.status = 'CANCELLED' then
    raise exception '%', jsonb_build_object(
      'code','ORDER_CONFLICT',
      'message','This order is already cancelled and has no manual inventory reconciliation to complete.'
    )::text using errcode = 'P0001';
  end if;

  v_cancel_probe := public.admin_cancel_order(v_order.id::text,btrim(p_reason),p_actor_id,p_ip_address);
  if v_cancel_probe->>'outcome' <> 'INVENTORY_REVIEW' then
    return v_cancel_probe;
  end if;

  v_review := public.admin_get_cancellation_review(v_order.id::text,p_actor_id);
  if v_review->>'manualEligible' is distinct from 'true' then
    raise exception '%', jsonb_build_object(
      'code','CANCELLATION_INVENTORY_REVIEW_NOT_ELIGIBLE',
      'message',coalesce(v_review->>'message','Inventory evidence changed; no stock or order status was changed.')
    )::text using errcode = '23514';
  end if;

  perform public.inventory_lock_order_coupon_redemptions(v_order.id);
  perform 1 from public.products p
  where p.id in (
    select i.product_id from public.inventory_cancellation_review_items(v_order.id) i
  )
  order by p.id
  for update;

  insert into public.order_cancellation_reconciliations
    (order_id,inventory_decision,reason,actor_id,actor_email,item_count)
  values
    (v_order.id,p_inventory_decision,btrim(p_reason),p_actor_id::text,v_actor_email,
     (select count(*) from public.order_items oi where oi.order_id=v_order.id));

  for v_item in
    select * from public.inventory_cancellation_review_items(v_order.id)
    order by product_id,order_item_id
  loop
    if p_inventory_decision = 'RESTORE_STOCK' and not v_item.can_restore then
      raise exception '%', jsonb_build_object(
        'code','CANCELLATION_VARIANT_UNRESOLVED',
        'message',format('The selected variant for %s cannot be matched to current stock. Choose no stock change or correct the catalog variant first.',v_item.name)
      )::text using errcode = '23514';
    end if;

    select * into strict v_product from public.products where id = v_item.product_id for update;
    v_variant_key := null;
    if coalesce(v_product.variants,'[]'::jsonb) <> '[]'::jsonb and v_item.can_restore then
      v_variant_key := v_item.variant_key;
      select stock into v_stock_before from public.inventory_variant_stock(v_product.variants)
      where variant_key = v_variant_key;
      if not found then
        raise exception '%', jsonb_build_object(
          'code','CANCELLATION_VARIANT_CHANGED',
          'message',format('The current stock option for %s changed during review. Reload the order before retrying.',v_item.name)
        )::text using errcode = '23514';
      end if;
    else
      v_stock_before := v_product.stock;
    end if;

    v_delta := case when p_inventory_decision = 'RESTORE_STOCK' then v_item.quantity else 0 end;
    if v_stock_before::bigint + v_delta > 2147483647
      or v_product.stock::bigint + v_delta > 2147483647 then
      raise exception '%', jsonb_build_object(
        'code','INVENTORY_STOCK_OVERFLOW',
        'message',format('Restoring %s would exceed the supported stock quantity. No changes were committed.',v_item.name)
      )::text using errcode = '22023';
    end if;
    v_stock_after := v_stock_before + v_delta;
    v_product_after := v_product.stock + v_delta;

    insert into public.inventory_movements
      (product_id,order_id,reservation_id,variant_key,movement_type,quantity_delta,
       stock_before,stock_after,idempotency_key,reason,actor_id)
    values
      (v_product.id,v_order.id,null,v_variant_key,'ADJUSTMENT',v_delta,
       v_stock_before,v_stock_after,
       'cancel-reconcile:' || v_order.id::text || ':' || v_item.order_item_id::text,
       format('Manual cancellation reconciliation [%s], item %s, selected variant %s. %s',
         p_inventory_decision,v_item.order_item_id,coalesce(v_item.size,'not recorded'),btrim(p_reason)),
       p_actor_id::text);

    insert into public.order_cancellation_reconciliation_items
      (order_id,order_item_id,product_id,serial_number_snapshot,product_name_snapshot,
       selected_variant,variant_key,quantity,stock_before,stock_after,restored_quantity)
    values
      (v_order.id,v_item.order_item_id,v_product.id,v_item.serial_number,v_item.name,
       v_item.size,v_variant_key,v_item.quantity,v_stock_before,v_stock_after,v_delta);

    if v_delta > 0 then
      if v_variant_key is not null then
        select jsonb_agg(
          case when item->>'id' = v_variant_key
            then jsonb_set(item,'{stock}',to_jsonb(v_stock_after))
            else item end
          order by ordinal
        ) into v_product.variants
        from jsonb_array_elements(v_product.variants) with ordinality as variants(item,ordinal);
      end if;

      v_previous_context := current_setting('circleup.inventory_linked_movement',true);
      perform set_config('circleup.inventory_linked_movement',v_product.id::text,true);
      update public.products
      set stock = v_product_after,
        variants = v_product.variants,
        status = case
          when v_product_after = 0 and status in ('AVAILABLE','ACTIVE','PUBLISHED') then 'SOLD_OUT'
          when v_product_after > 0 and status = 'SOLD_OUT' then 'ACTIVE'
          else status end,
        updated_at = clock_timestamp()
      where id = v_product.id;
      perform set_config('circleup.inventory_linked_movement',coalesce(v_previous_context,''),true);
    end if;
  end loop;

  if not public.inventory_cancellation_reconciliation_valid(v_order.id) then
    raise exception 'Manual cancellation inventory ledger did not validate.' using errcode = '23514';
  end if;

  v_result := public.admin_cancel_order(v_order.id::text,btrim(p_reason),p_actor_id,p_ip_address);
  if v_result->>'outcome' <> 'CANCELLED' then
    raise exception '%', jsonb_build_object(
      'code','CANCELLATION_RECONCILIATION_INCOMPLETE',
      'message','Cancellation could not complete after inventory reconciliation. All stock and quota changes were rolled back.'
    )::text using errcode = '23514';
  end if;

  insert into public.activity_audit_logs
    (actor_id,actor_email,actor_role,table_name,record_id,action,ip_address,before_state,after_state)
  values
    (p_actor_id::text,v_actor_email,'owner','Order',v_order.id::text,'ORDER_STATUS_UPDATE',p_ip_address,
     jsonb_build_object('status',v_order.status,'inventoryEvidence','MISSING'),
     jsonb_build_object('event','CANCELLATION_INVENTORY_RECONCILED',
       'status','CANCELLED','inventoryDecision',p_inventory_decision,'reason',btrim(p_reason),
       'items',(select coalesce(jsonb_agg(jsonb_build_object(
         'orderItemId',order_item_id,'productId',product_id,'quantity',quantity,
         'variantKey',variant_key,'stockBefore',stock_before,'stockAfter',stock_after,
         'restoredQuantity',restored_quantity
       ) order by order_item_id),'[]'::jsonb)
       from public.order_cancellation_reconciliation_items where order_id=v_order.id)));

  return v_result || jsonb_build_object(
    'inventory_decision',p_inventory_decision,
    'idempotent',false
  );
end;
$$;
revoke all on function public.admin_reconcile_cancellation_inventory(text,text,text,boolean,uuid,text)
  from public, anon, authenticated;
grant execute on function public.admin_reconcile_cancellation_inventory(text,text,text,boolean,uuid,text)
  to service_role;

do $$
begin
  if has_function_privilege('anon','public.admin_get_cancellation_review(text,uuid)','execute')
    or has_function_privilege('authenticated','public.admin_get_cancellation_review(text,uuid)','execute')
    or not has_function_privilege('service_role','public.admin_get_cancellation_review(text,uuid)','execute')
    or has_function_privilege('anon','public.admin_reconcile_cancellation_inventory(text,text,text,boolean,uuid,text)','execute')
    or has_function_privilege('authenticated','public.admin_reconcile_cancellation_inventory(text,text,text,boolean,uuid,text)','execute')
    or not has_function_privilege('service_role','public.admin_reconcile_cancellation_inventory(text,text,text,boolean,uuid,text)','execute') then
    raise exception 'Unsafe execution privileges on cancellation reconciliation RPCs.';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
