-- Apply after the inventory, payment/refund, and cancellation reconciliation patches.
begin;

do $$
begin
  if to_regprocedure('public.inventory_process_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)') is null
    or to_regprocedure('public.fn_allocate_order_item_discount_evidence()') is null
    or to_regprocedure('public.admin_reconcile_cancellation_inventory(text,text,text,boolean,uuid,text)') is null
    or to_regclass('public.coupon_redemptions') is null then
    raise exception 'Coupon integrity prerequisites are missing.';
  end if;
end;
$$;

alter table public.coupons
  add column if not exists applicable_collection_ids uuid[] not null default '{}',
  alter column per_customer_limit drop not null;

-- Reject new invalid writes while leaving any inconsistent historical rows intact.
alter table public.coupons
  drop constraint if exists coupon_integrity_percentage_check,
  drop constraint if exists coupon_integrity_usage_count_check,
  drop constraint if exists coupon_integrity_limits_check,
  drop constraint if exists coupon_integrity_schedule_check,
  add constraint coupon_integrity_percentage_check check (
    discount_type <> 'PERCENTAGE' or (discount_value is not null and discount_value between 1 and 100)
  ) not valid,
  add constraint coupon_integrity_usage_count_check check (usage_count is not null and usage_count >= 0) not valid,
  add constraint coupon_integrity_limits_check check (
    (usage_limit is null or usage_limit > 0) and (per_customer_limit is null or per_customer_limit > 0)
  ) not valid,
  add constraint coupon_integrity_schedule_check check (
    starts_at is null or ends_at is null or starts_at < ends_at
  ) not valid;

alter table public.coupon_redemptions
  add column if not exists redemption_status text not null default 'ACTIVE',
  add column if not exists restored_at timestamptz,
  add column if not exists restoration_reason text,
  add column if not exists customer_auth_id uuid,
  add column if not exists eligible_product_ids uuid[],
  add column if not exists quota_consumed_at timestamptz,
  alter column discount_paise type bigint,
  alter column order_total_paise type bigint;

alter table public.coupon_redemptions
  drop constraint if exists coupon_redemptions_status_check,
  drop constraint if exists coupon_redemptions_restoration_shape_check,
  drop constraint if exists coupon_redemptions_quota_evidence_check,
  drop constraint if exists coupon_redemptions_coupon_id_fkey,
  drop constraint if exists coupon_redemptions_order_id_fkey,
  add constraint coupon_redemptions_coupon_id_fkey foreign key (coupon_id) references public.coupons(id) on delete restrict,
  add constraint coupon_redemptions_order_id_fkey foreign key (order_id) references public.orders(id) on delete restrict,
  add constraint coupon_redemptions_quota_evidence_check check (
    quota_consumed_at is null or (coupon_id is not null
      and eligible_product_ids is not null and cardinality(eligible_product_ids) > 0)
  ),
  add constraint coupon_redemptions_restoration_shape_check check (
    (redemption_status = 'ACTIVE' and restored_at is null and restoration_reason is null)
    or (redemption_status = 'RESTORED' and restored_at is not null and restoration_reason is not null
      and restoration_reason in ('UNPAID_CANCELLATION','RESERVATION_EXPIRED'))
  );

create unique index if not exists coupon_redemptions_one_checkout_per_order
  on public.coupon_redemptions(order_id) where eligible_product_ids is not null;
create index if not exists coupon_redemptions_active_by_coupon
  on public.coupon_redemptions(coupon_id) where redemption_status = 'ACTIVE';
create index if not exists orders_coupon_code_lookup
  on public.orders(upper(btrim(promo_code))) where promo_code is not null;
create index if not exists coupon_collection_membership_lookup
  on public.collection_products(product_id, collection_id);

create table if not exists public.coupon_redemption_reviews (
  order_id uuid primary key references public.orders(id) on delete restrict,
  order_number text not null,
  coupon_code text not null,
  reason text not null,
  created_at timestamptz not null default now()
);
alter table public.coupon_redemption_reviews
  drop constraint if exists coupon_redemption_reviews_reason_check,
  add constraint coupon_redemption_reviews_reason_check check (reason in (
    'REDEMPTION_EVIDENCE_MISSING','REDEMPTION_EVIDENCE_INCONSISTENT',
    'QUOTA_CONSUMPTION_UNVERIFIED','QUOTA_EVIDENCE_INCONSISTENT'
  ));

alter table public.coupon_redemptions enable row level security;
alter table public.coupon_redemption_reviews enable row level security;
revoke all on public.coupon_redemptions, public.coupon_redemption_reviews from public, anon, authenticated, service_role;
grant select on public.coupon_redemptions, public.coupon_redemption_reviews to service_role;

-- Unmatched order references remain quota commitments until an Owner can reconcile
-- them. A missing redemption row never turns into a historical redemption.
create or replace function public.coupon_committed_usage(
  p_coupon_id uuid, p_code text, p_auth_id uuid, p_email text, p_all_customers boolean
)
returns bigint language sql stable set search_path = '' as $$
  select
    (select count(*) from public.coupon_redemptions r
      join public.orders o on o.id = r.order_id
      where r.redemption_status = 'ACTIVE'
        and (r.coupon_id = p_coupon_id or (r.coupon_id is null and upper(btrim(r.coupon_code)) = p_code))
        and (p_all_customers or p_auth_id = coalesce(r.customer_auth_id,o.customer_id)
          or p_email = lower(btrim(case when r.customer_auth_id is not null then r.customer_email
            else coalesce(r.customer_email,o.customer_email) end))))
    +
    (select count(*) from public.orders o
      where o.promo_code is not null and upper(btrim(o.promo_code)) = p_code
        and (p_all_customers or o.customer_id = p_auth_id or lower(btrim(o.customer_email)) = p_email)
        and not exists (
          select from public.coupon_redemptions r
          where r.order_id = o.id and upper(btrim(r.coupon_code)) = p_code
        ));
$$;
revoke all on function public.coupon_committed_usage(uuid,text,uuid,text,boolean) from public, anon, authenticated, service_role;

create or replace function public.coupon_configuration_valid(p_coupon public.coupons)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(
    p_coupon.usage_count >= 0
    and (p_coupon.discount_type <> 'PERCENTAGE' or p_coupon.discount_value between 1 and 100)
    and (p_coupon.usage_limit is null or p_coupon.usage_limit > 0)
    and (p_coupon.per_customer_limit is null or p_coupon.per_customer_limit > 0)
    and (p_coupon.starts_at is null or p_coupon.ends_at is null or p_coupon.starts_at < p_coupon.ends_at),
    false
  );
$$;
revoke all on function public.coupon_configuration_valid(public.coupons) from public, anon, authenticated, service_role;

create or replace function public.coupon_checkout_serial(p_serial text)
returns text language sql immutable strict set search_path = '' as $$
  select upper(btrim(p_serial));
$$;
revoke all on function public.coupon_checkout_serial(text) from public, anon, authenticated, service_role;

-- The caller provides only canonical catalog line prices. Checkout holds the
-- coupon row lock through evaluation, allocation, redemption, and quota update.
create or replace function public.coupon_evaluate(
  p_coupon public.coupons, p_items jsonb, p_auth_id uuid, p_guest_email text, p_is_preview boolean
)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_code text := upper(btrim(p_coupon.code));
  v_now timestamptz := clock_timestamp();
  v_email text;
  v_verified_email text;
  v_customer_id uuid;
  v_customer_tier text;
  v_is_estimate boolean;
  v_requires_assignment boolean := p_coupon.assigned_customer_id is not null
    or nullif(btrim(p_coupon.assigned_customer_email), '') is not null or p_coupon.issue_reason is not null;
  v_subtotal numeric;
  v_eligible_subtotal numeric;
  v_eligible_products uuid[];
  v_discount bigint;
  v_error text;
  v_message text;
begin
  select nullif(lower(btrim(u.email)), '') into v_verified_email from auth.users u
  where u.id = p_auth_id and u.email_confirmed_at is not null;
  if v_verified_email is not null then
    with candidates as (
      select c.id,c.tier,c.user_id is not null as linked
      from public.customers c
      where c.user_id = p_auth_id
        or (c.user_id is null and lower(btrim(c.email)) = v_verified_email)
    ), preferred as (
      select id,tier,count(*) over () as matches from candidates
      where linked or not exists (select from candidates where linked)
    )
    select id,tier into v_customer_id,v_customer_tier from preferred where matches = 1;
  end if;
  v_email := case when p_auth_id is not null then v_verified_email
    else nullif(lower(btrim(p_guest_email)), '') end;
  v_is_estimate := p_is_preview and p_auth_id is null and p_coupon.per_customer_limit is not null;

  if p_coupon.id is null or p_coupon.is_active is not true then
    v_error := 'COUPON_REQUIRED'; v_message := 'Invalid or inactive promotional code.';
  elsif not public.coupon_configuration_valid(p_coupon) then
    v_error := 'COUPON_CONFIGURATION_INVALID'; v_message := 'This promo code is currently unavailable.';
  elsif p_coupon.starts_at > v_now then
    v_error := 'COUPON_NOT_STARTED'; v_message := 'This promo code is not yet active.';
  elsif p_coupon.ends_at <= v_now then
    v_error := 'COUPON_EXPIRED'; v_message := 'This promo code has expired.';
  elsif v_requires_assignment and (
    v_verified_email is null
    or (p_coupon.assigned_customer_id is not null and p_coupon.assigned_customer_id is distinct from v_customer_id)
    or (nullif(btrim(p_coupon.assigned_customer_email), '') is not null
      and lower(btrim(p_coupon.assigned_customer_email)) is distinct from v_verified_email)
    or (p_coupon.assigned_customer_id is null and nullif(btrim(p_coupon.assigned_customer_email), '') is null)
  ) then
    v_error := 'COUPON_NOT_ELIGIBLE'; v_message := 'Sign in with the account this promo code was issued to.';
  elsif coalesce(p_coupon.target_tier,'ALL') <> 'ALL'
    and p_coupon.target_tier is distinct from v_customer_tier then
    v_error := 'COUPON_TIER_NOT_ELIGIBLE'; v_message := 'This promo code is for customers in the selected membership tier.';
  elsif p_coupon.per_customer_limit is not null and v_verified_email is null and not v_is_estimate then
    v_error := 'COUPON_VERIFIED_CUSTOMER_REQUIRED'; v_message := 'Sign in with a verified account to use this promo code.';
  elsif p_coupon.usage_limit is not null and greatest(p_coupon.usage_count,
    public.coupon_committed_usage(p_coupon.id,v_code,null,null,true)) >= p_coupon.usage_limit then
    v_error := 'COUPON_USAGE_LIMIT_REACHED'; v_message := 'This promo code has reached its global usage limit.';
  elsif p_coupon.per_customer_limit is not null and v_verified_email is not null
    and public.coupon_committed_usage(p_coupon.id,v_code,p_auth_id,v_verified_email,false) >= p_coupon.per_customer_limit then
    v_error := 'COUPON_CUSTOMER_LIMIT_REACHED'; v_message := 'You have reached the usage limit for this promo code.';
  elsif p_coupon.discount_type not in ('PERCENTAGE','FLAT','FIXED') then
    v_error := 'UNSUPPORTED_COUPON_TYPE'; v_message := 'This promo code discount type is not supported at checkout.';
  end if;

  if v_error is null then
    with lines as (
      select (item->>'productId')::uuid as product_id,
        (item->>'price')::numeric * (item->>'quantity')::integer as gross
      from jsonb_array_elements(p_items) item
    ), eligibility as (
      select product_id, gross,
        case coalesce(p_coupon.applies_to, 'ALL')
          when 'ALL' then true
          when 'SPECIFIC_PRODUCTS' then product_id::text = any(p_coupon.applicable_product_ids)
          when 'SPECIFIC_COLLECTIONS' then exists (
            select from public.collection_products cp
            where cp.product_id = lines.product_id and cp.collection_id = any(p_coupon.applicable_collection_ids)
          )
          else false
        end as eligible
      from lines
    )
    select coalesce(sum(gross),0), coalesce(sum(gross) filter (where eligible),0),
      coalesce(array_agg(distinct product_id) filter (where eligible),'{}'::uuid[])
    into v_subtotal, v_eligible_subtotal, v_eligible_products
    from eligibility;

    if v_subtotal < p_coupon.min_order_paise then
      v_error := 'COUPON_MINIMUM_ORDER_NOT_MET'; v_message := 'Your bag does not meet the promo code minimum order value.';
    elsif v_eligible_subtotal <= 0 then
      v_error := 'COUPON_NOT_APPLICABLE'; v_message := 'This promo code does not apply to the items in your bag.';
    else
      v_discount := least(
        case when p_coupon.discount_type = 'PERCENTAGE'
          then trunc(v_eligible_subtotal * p_coupon.discount_value / 100)
          else p_coupon.discount_value end,
        p_coupon.max_discount_paise, v_eligible_subtotal
      )::bigint;
      if v_discount <= 0 then
        v_error := 'COUPON_NOT_APPLICABLE'; v_message := 'This promo code does not discount the items in your bag.';
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'valid', v_error is null, 'code', v_code, 'errorCode', v_error,
    'isEstimate', v_error is null and v_is_estimate,
    'discountInPaise', case when v_error is null then v_discount else 0 end,
    'eligibleProductIds', v_eligible_products, 'customerId', v_customer_id, 'customerEmail', v_email,
    'message', coalesce(v_message, case when v_is_estimate
      then 'Estimated discount. Sign in with a verified account to confirm eligibility.'
      else format('Promo code %s applied.',v_code) end)
  );
end;
$$;
revoke all on function public.coupon_evaluate(public.coupons,jsonb,uuid,text,boolean) from public, anon, authenticated, service_role;

create or replace function public.storefront_quote_coupon(
  p_code text, p_items jsonb, p_customer_id uuid default null, p_guest_email text default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_code text := upper(btrim(p_code));
  v_coupon public.coupons%rowtype;
  v_items jsonb;
  v_count integer;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  if coalesce(length(v_code),0) not between 1 and 30 or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Invalid coupon quote inputs' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) not between 1 and 20 or exists (
    select from jsonb_array_elements(p_items) item
    where jsonb_typeof(item) <> 'object' or coalesce(btrim(item->>'serialNumber'),'') !~ '^[A-Za-z0-9_-]{1,64}$'
      or coalesce(item->>'quantity','') !~ '^([1-9]|10)$'
  ) then
    raise exception 'Invalid coupon quote lines' using errcode = '22023';
  end if;
  if exists (
    select from jsonb_array_elements(p_items) item
    group by public.coupon_checkout_serial(item->>'serialNumber')
    having sum((item->>'quantity')::integer) > 10
  ) then
    return jsonb_build_object('valid',false,'code',v_code,'discountInPaise',0,
      'message','A product can have at most ten units per order.');
  end if;

  select * into v_coupon from public.coupons c where c.code = v_code;
  select count(*), jsonb_agg(jsonb_build_object('productId',p.id,'price',p.price,'quantity',(item->>'quantity')::integer))
  into v_count, v_items
  from jsonb_array_elements(p_items) item
  join public.products p on p.serial_number = public.coupon_checkout_serial(item->>'serialNumber')
  where p.status in ('ACTIVE','AVAILABLE','PUBLISHED') and p.stock > 0 and to_jsonb(p)->>'deleted_at' is null;

  if v_coupon.id is null or v_count <> jsonb_array_length(p_items) then
    return jsonb_build_object('valid',false,'code',v_code,'discountInPaise',0,
      'message',case when v_coupon.id is null then 'Invalid promotional code.' else 'A requested product is unavailable.' end);
  end if;
  return public.coupon_evaluate(v_coupon,v_items,p_customer_id,null,true)
    - array['errorCode','eligibleProductIds','customerId','customerEmail'];
end;
$$;
revoke all on function public.storefront_quote_coupon(text,jsonb,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.storefront_quote_coupon(text,jsonb,uuid,text) to service_role;

create or replace function public.coupon_order_has_unpaid_evidence(p_order public.orders)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(
    p_order.payment_status in ('PENDING','FAILED')
    and p_order.amount_paid_paise = 0 and not p_order.is_payment_unresolved
    and nullif(btrim(p_order.utr_number),'') is null
    and nullif(btrim(p_order.payment_proof_url),'') is null
    and p_order.razorpay_order_id is null and p_order.razorpay_payment_id is null
    and not public.inventory_has_shipped(p_order.id)
    and not public.inventory_has_unsettled_payment(p_order.id,true)
    and not exists (select from public.payment_records p where p.order_id = p_order.id and p.status = 'REFUNDED')
    and not exists (select from public.refunds r where r.order_id = p_order.id and r.status <> 'REJECTED'),
    false
  );
$$;
revoke all on function public.coupon_order_has_unpaid_evidence(public.orders) from public, anon, authenticated, service_role;

create or replace function public.coupon_redemption_matches_order(
  p_redemption public.coupon_redemptions, p_order public.orders
)
returns boolean language sql immutable set search_path = '' as $$
  select p_redemption.coupon_id is not null
    and p_redemption.order_id is not distinct from p_order.id
    and p_redemption.order_number is not distinct from p_order.order_number
    and nullif(upper(btrim(p_redemption.coupon_code)), '') is not null
    and upper(btrim(p_redemption.coupon_code)) is not distinct from upper(btrim(p_order.promo_code))
    and p_redemption.discount_paise is not null
    and p_redemption.discount_paise is not distinct from p_order.discount_amount
    and p_redemption.order_total_paise is not null
    and p_redemption.order_total_paise is not distinct from p_order.total_amount
    and (p_redemption.quota_consumed_at is null or p_redemption.customer_auth_id is not distinct from p_order.customer_id);
$$;
revoke all on function public.coupon_redemption_matches_order(public.coupon_redemptions,public.orders)
  from public, anon, authenticated, service_role;

-- Already-cancelled historical orders can be reviewed without changing quota
-- or manufacturing a redemption for a promo code found on the order.
insert into public.coupon_redemption_reviews(order_id,order_number,coupon_code,reason)
select o.id,o.order_number,coalesce(nullif(upper(btrim(o.promo_code)),''),evidence.code),
  case when evidence.records = 0 then 'REDEMPTION_EVIDENCE_MISSING'
    when evidence.records <> 1 or evidence.consistent <> 1 then 'REDEMPTION_EVIDENCE_INCONSISTENT'
    else 'QUOTA_CONSUMPTION_UNVERIFIED' end
from public.orders o
cross join lateral (
  select count(*) as records, min(upper(btrim(r.coupon_code))) as code,
    count(*) filter (where public.coupon_redemption_matches_order(r,o)) as consistent,
    count(*) filter (where r.quota_consumed_at is null and r.redemption_status = 'ACTIVE') as unverified
  from public.coupon_redemptions r where r.order_id = o.id
) evidence
where o.status = 'CANCELLED' and (nullif(btrim(o.promo_code),'') is not null or evidence.code is not null)
  and (evidence.records <> 1 or evidence.consistent <> 1 or evidence.unverified > 0)
  and public.coupon_order_has_unpaid_evidence(o)
on conflict (order_id) do nothing;

create or replace function public.coupon_restore_after_cancellation()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_redemption public.coupon_redemptions%rowtype;
  v_code text := upper(nullif(btrim(new.promo_code), ''));
  v_coupon public.coupons%rowtype;
  v_reason text;
begin
  if not public.coupon_order_has_unpaid_evidence(new) then
    return new;
  end if;

  select * into v_redemption from public.coupon_redemptions r
  where r.order_id = new.id
  order by r.id limit 1;

  if not found then
    if v_code is null then return new; end if;
    v_reason := 'REDEMPTION_EVIDENCE_MISSING';
  elsif not public.coupon_redemption_matches_order(v_redemption,new)
    or exists (select from public.coupon_redemptions r where r.order_id = new.id and r.id <> v_redemption.id) then
    v_code := coalesce(v_code, upper(btrim(v_redemption.coupon_code)));
    v_reason := 'REDEMPTION_EVIDENCE_INCONSISTENT';
  elsif v_redemption.redemption_status = 'RESTORED' then
    return new;
  elsif v_redemption.quota_consumed_at is null then
    v_reason := 'QUOTA_CONSUMPTION_UNVERIFIED';
  else
    -- Keep the same product then coupon lock order as checkout.
    select * into v_coupon from public.coupons where id = v_redemption.coupon_id for update;
    if not found or not public.coupon_configuration_valid(v_coupon)
      or v_coupon.usage_count < 1 or v_coupon.usage_count < (
      select count(*) from public.coupon_redemptions r
      where r.coupon_id = v_redemption.coupon_id and r.redemption_status = 'ACTIVE'
    ) then
      v_reason := 'QUOTA_EVIDENCE_INCONSISTENT';
    else
      update public.coupon_redemptions
      set redemption_status = 'RESTORED', restored_at = clock_timestamp(),
        restoration_reason = case
          when new.notes is distinct from old.notes
            and right(new.notes,length('[EXPIRED_UNPAID_MANUAL_RESERVATION]')) = '[EXPIRED_UNPAID_MANUAL_RESERVATION]'
            then 'RESERVATION_EXPIRED' else 'UNPAID_CANCELLATION' end
      where id = v_redemption.id and redemption_status = 'ACTIVE';
      if found then
        update public.coupons set usage_count = usage_count - 1, updated_at = clock_timestamp()
        where id = v_redemption.coupon_id;
      end if;
    end if;
  end if;

  if v_reason is not null then
    insert into public.coupon_redemption_reviews(order_id,order_number,coupon_code,reason)
    values (new.id,new.order_number,v_code,v_reason) on conflict (order_id) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function public.coupon_restore_after_cancellation() from public, anon, authenticated, service_role;
drop trigger if exists coupon_restore_after_cancellation on public.orders;
create trigger coupon_restore_after_cancellation after update of status on public.orders
  for each row when (new.status = 'CANCELLED' and old.status is distinct from new.status)
  execute function public.coupon_restore_after_cancellation();

create or replace function public.admin_coupon_redemption_report(p_coupon_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_report jsonb;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  with totals as (
    select count(*) as total, count(*) filter (where redemption_status = 'ACTIVE') as active,
      count(*) filter (where redemption_status = 'RESTORED') as restored,
      coalesce(sum(discount_paise) filter (where redemption_status = 'ACTIVE'),0) as active_discount_paise
    from public.coupon_redemptions
  ), counts as (
    select coupon_id, count(*) as total, count(*) filter (where redemption_status = 'ACTIVE') as active,
      count(*) filter (where redemption_status = 'RESTORED') as restored
    from public.coupon_redemptions where coupon_id is not null group by coupon_id
  ), quota as (
    select c.id, coalesce(n.total,0) as total, coalesce(n.active,0) as active,
      coalesce(n.restored,0) as restored, c.usage_limit,
      greatest(c.usage_count,public.coupon_committed_usage(c.id,upper(btrim(c.code)),null,null,true)) as committed
    from public.coupons c left join counts n on n.coupon_id = c.id
  ), history as (
    select r.*, public.coupon_committed_usage(
      r.coupon_id,upper(btrim(coalesce(c.code,r.coupon_code))),coalesce(r.customer_auth_id,o.customer_id),
      lower(btrim(coalesce(r.customer_email,o.customer_email))),false
    ) as customer_active_usage
    from public.coupon_redemptions r join public.orders o on o.id = r.order_id
    left join public.coupons c on c.id = r.coupon_id
    where p_coupon_id is null or r.coupon_id = p_coupon_id
    order by r.redeemed_at desc,r.id limit 200
  ), reviews as (
    select r.* from public.coupon_redemption_reviews r
    where p_coupon_id is null or exists (
      select from public.coupons c where c.id = p_coupon_id and upper(btrim(c.code)) = r.coupon_code
    )
    order by r.created_at desc,r.order_id limit 200
  )
  select jsonb_build_object(
    'totals',(select jsonb_build_object('total',total,'active',active,'restored',restored,
      'activeDiscountPaise',active_discount_paise) from totals),
    'coupons',(select coalesce(jsonb_agg(jsonb_build_object('couponId',id,'total',total,'active',active,
      'restored',restored,'committed',committed,'remaining',
      case when usage_limit is not null then greatest(usage_limit - committed,0) end)),'[]') from quota),
    'redemptions',(select coalesce(jsonb_agg(jsonb_build_object(
      'id',h.id,'couponId',h.coupon_id,'couponCode',h.coupon_code,'orderId',h.order_id,'orderNumber',h.order_number,
      'customerId',h.customer_id,'customerEmail',h.customer_email,'customerName',h.customer_name,
      'discountPaise',h.discount_paise,'orderTotalPaise',h.order_total_paise,'redeemedAt',h.redeemed_at,
      'redemptionStatus',h.redemption_status,'restoredAt',h.restored_at,'restorationReason',h.restoration_reason,
      'customerActiveUsage',h.customer_active_usage
    ) order by h.redeemed_at desc,h.id),'[]') from history h),
    'reviews',(select coalesce(jsonb_agg(jsonb_build_object(
      'orderId',r.order_id,'orderNumber',r.order_number,'couponCode',r.coupon_code,'reason',r.reason,'createdAt',r.created_at
    ) order by r.created_at desc,r.order_id),'[]') from reviews r)
  ) into v_report;
  return v_report;
end;
$$;
revoke all on function public.admin_coupon_redemption_report(uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_coupon_redemption_report(uuid) to service_role;


-- Keep the existing private checkout entry point and its permission boundary.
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
  v_discount bigint := 0;
  v_delivery_fee bigint := 0;
  v_total_amount bigint := 0;
  v_discounted_subtotal bigint := 0;
  v_coupon public.coupons%rowtype;
  v_coupon_evaluation jsonb;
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
    group by public.coupon_checkout_serial(item->>'serialNumber')
    having sum((item->>'quantity')::integer) > 10
  ) then
    raise exception '%', jsonb_build_object('code','INVALID_QUANTITY','message','A product can have at most ten units per order.')::text;
  end if;

  -- Lock by the same product UUID order used by cancellation, expiry and returns.
  for v_product in
    select p.* from public.products p
    where p.serial_number in (
      select public.coupon_checkout_serial(item->>'serialNumber') from jsonb_array_elements(p_items) as items(item)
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
    v_serial := public.coupon_checkout_serial(v_item.item->>'serialNumber');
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

  -- Serialize evaluation and consumption on the canonical coupon row.
  if nullif(btrim(p_promo_code), '') is not null then
    select * into v_coupon from public.coupons where code = upper(btrim(p_promo_code)) for update;
    if not found then
      raise exception '%', jsonb_build_object('code','COUPON_REQUIRED','message','Invalid promotional code.')::text;
    end if;

    v_coupon_evaluation := public.coupon_evaluate(v_coupon,v_items_json,p_customer_id,p_customer->>'email',false);
    if not (v_coupon_evaluation->>'valid')::boolean then
      raise exception '%', jsonb_build_object(
        'code',v_coupon_evaluation->>'errorCode','message',v_coupon_evaluation->>'message'
      )::text;
    end if;
    v_discount := (v_coupon_evaluation->>'discountInPaise')::bigint;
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

  if v_coupon.id is not null then
    -- Persist positive consumption evidence only alongside the actual quota debit.
    update public.coupons set usage_count = usage_count + 1, updated_at = clock_timestamp()
    where id = v_coupon.id;
    if not found then raise exception 'Coupon quota debit failed.' using errcode = '23514'; end if;

    insert into public.coupon_redemptions (
      coupon_id,coupon_code,order_id,order_number,customer_id,customer_auth_id,customer_email,customer_name,
      discount_paise,order_total_paise,eligible_product_ids,quota_consumed_at
    )
    values (
      v_coupon.id,v_coupon.code,v_order_id,v_order_number,(v_coupon_evaluation->>'customerId')::uuid,
      p_customer_id,v_coupon_evaluation->>'customerEmail',btrim(p_customer->>'name'),v_discount,v_total_amount,
      array(select value::uuid from jsonb_array_elements_text(v_coupon_evaluation->'eligibleProductIds')),clock_timestamp()
    );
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

-- The existing deferred trigger allocates from the captured eligibility set.
create or replace function public.fn_allocate_order_item_discount_evidence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_eligible_products uuid[];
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
    select r.eligible_product_ids into v_eligible_products
    from public.coupon_redemptions r
    where r.order_id = v_order.id and upper(btrim(r.coupon_code)) = upper(btrim(v_order.promo_code))
      and r.discount_paise = v_order.discount_amount and r.order_total_paise = v_order.total_amount
      and r.eligible_product_ids is not null;
    if not found then
      raise exception '%', jsonb_build_object(
        'code','DISCOUNT_ALLOCATION_EVIDENCE_UNAVAILABLE',
        'message','The checkout eligibility snapshot is missing; checkout was rolled back.'
      )::text using errcode = '22023';
    end if;
  end if;

  select coalesce(sum(oi.price::numeric * oi.quantity),0)
  into v_eligible_subtotal
  from public.order_items oi
  where oi.order_id = v_order.id
    and (
      v_order.discount_amount = 0
      or coalesce(oi.product_id = any(v_eligible_products),false)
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
        or coalesce(oi.product_id = any(v_eligible_products),false)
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
revoke all on function public.fn_allocate_order_item_discount_evidence() from public, anon, authenticated, service_role;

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

  -- Batch expiry holds multiple locks. Acquire coupon locks in UUID order
  -- after all product locks, so overlapping batches use a consistent order.
  perform 1 from public.coupons c
  where exists (
    select from public.coupon_redemptions r
    where r.order_id = any(v_order_ids) and r.coupon_id = c.id and r.redemption_status = 'ACTIVE'
  ) order by c.id for update;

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
revoke all on function public.admin_release_expired_reservations(integer) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
