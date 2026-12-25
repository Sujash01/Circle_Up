-- Existing production schema, before or after the patch. No changes or customer details.
-- Review candidates only. Never treat absence of capture rows as proof of provider closure.
begin transaction read only;

-- Identify open orders which need provider reconciliation, and any released too early.
select o.order_number,o.status,o.payment_status,o.created_at,o.razorpay_mode,
       o.razorpay_order_id is not null as provider_order_bound,
       o.is_payment_unresolved,o.is_reservation_held,
       count(*) filter (where r.status='HELD') as held_lines,
       count(*) filter (where r.status='RELEASED') as released_lines
from public.orders o left join public.inventory_reservations r on r.order_id=o.id
where o.payment_method='RAZORPAY' and o.payment_status in ('PENDING','FAILED')
  and o.status in ('PENDING','CONFIRMED','PROCESSING','PACKED','CANCELLED')
  and (o.status<>'CANCELLED' or o.razorpay_order_id is not null)
group by o.id order by o.created_at desc;

-- Paid cancellations. Compare gross capture, committed refunds and verified settlement.
-- A requested, approved, failed or pending refund is not settlement.
select o.order_number,o.status,o.payment_status,o.total_amount,o.amount_paid_paise,
       p.captured_paise,f.committed_paise,f.settled_paise,
       greatest(p.captured_paise-f.committed_paise,0) as unallocated_paise,
       greatest(p.captured_paise-f.settled_paise,0) as unsettled_paise,
       f.cancellation_obligations
from public.orders o
cross join lateral (
  select coalesce(sum(amount_paise),0) as captured_paise from public.payment_records
  where order_id=o.id and status in ('CAPTURED','REFUNDED') and not is_unresolved and currency='INR'
    and (o.payment_method<>'RAZORPAY' or (payment_method='RAZORPAY' and evidence_class='GATEWAY_VERIFIED'
      and payment_id=o.razorpay_payment_id and gateway_order_id=o.razorpay_order_id and amount_paise=o.total_amount))
) p
cross join lateral (
  select coalesce(sum(amount_paise) filter (where status<>'REJECTED'),0) committed_paise,
         coalesce(sum(amount_paise) filter (where not coalesce(is_unresolved,false) and coalesce(amount_paise,0)>0 and (
           (status='COMPLETED' and settlement_evidence is not null and nullif(btrim(settlement_reference),'') is not null)
           or (status='PROCESSED' and o.payment_method='RAZORPAY' and o.razorpay_payment_id is not null
             and razorpay_payment_id=o.razorpay_payment_id and razorpay_refund_id is not null
             and settlement_reference=razorpay_refund_id and settlement_evidence is not null
             and settlement_evidence->>'paymentId'=o.razorpay_payment_id
             and settlement_evidence->>'refundId'=razorpay_refund_id))),0) settled_paise,
         count(*) filter (where status<>'REJECTED' and idempotency_key like 'cancel:'||o.id::text||'%') cancellation_obligations
  from public.refunds where order_id=o.id
) f
where o.status in ('CANCELLED','REFUNDED') and (o.amount_paid_paise>0 or p.captured_paise>0
  or o.payment_status in ('PAID','REFUNDED','PARTIALLY_REFUNDED'))
order by o.created_at desc;

-- Review any cancelled order with shipment evidence, duplicate release movements,
-- or a remaining active coupon on an eligible unpaid cancellation.
select o.order_number,o.payment_status,
       public.inventory_has_shipped(o.id) as has_shipment,
       exists(select from public.inventory_movements m where m.order_id=o.id and m.movement_type='RELEASE'
         group by m.reservation_id having count(*)>1) as duplicate_release,
       public.coupon_order_has_unpaid_evidence(o) and exists(select from public.coupon_redemptions c
         where c.order_id=o.id and c.redemption_status='ACTIVE') as unpaid_coupon_still_active
from public.orders o
where o.status='CANCELLED' and (
  public.inventory_has_shipped(o.id)
  or exists(select from public.inventory_movements m where m.order_id=o.id and m.movement_type='RELEASE'
    group by m.reservation_id having count(*)>1)
  or (public.coupon_order_has_unpaid_evidence(o) and exists(select from public.coupon_redemptions c
    where c.order_id=o.id and c.redemption_status='ACTIVE')));
rollback;
