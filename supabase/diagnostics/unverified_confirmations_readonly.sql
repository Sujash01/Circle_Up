-- Independent of the proposed patch. Review candidates only. No customer details.
begin transaction read only;
select o.order_number,o.created_at,o.status,o.payment_status,o.razorpay_mode,
       o.total_amount,o.amount_paid_paise,e.captures,e.matches
from public.orders o
cross join lateral (
  select count(*) captures, count(*) filter (
    where p.payment_method='RAZORPAY' and p.evidence_class='GATEWAY_VERIFIED'
      and not p.is_unresolved and p.currency='INR' and p.amount_paise=o.total_amount
      and p.gateway_order_id=o.razorpay_order_id and p.payment_id=o.razorpay_payment_id
      and (p.status='CAPTURED' or o.payment_status in ('PARTIALLY_REFUNDED','REFUNDED'))
  ) matches
  from public.payment_records p where p.order_id=o.id and p.status in ('CAPTURED','REFUNDED')
) e
where o.payment_method='RAZORPAY'
  and o.status in ('CONFIRMED','PROCESSING','PACKED','SHIPPED','OUT_FOR_DELIVERY','DELIVERED')
  and (e.captures<>1 or e.matches<>1 or o.is_payment_unresolved
    or o.razorpay_mode is distinct from 'live' or o.total_amount<=0
    or o.amount_paid_paise is distinct from o.total_amount
    or coalesce(o.payment_status,'') not in ('PAID','PARTIALLY_REFUNDED','REFUNDED'))
order by o.created_at desc;
rollback;
