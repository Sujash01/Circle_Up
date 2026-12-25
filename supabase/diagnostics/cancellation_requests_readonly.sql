-- Post-patch only. Open requests and inconsistent decisions, without private reasons.
begin transaction read only;
select o.order_number,o.status as order_status,o.payment_status,r.status as request_status,
       r.requested_at,r.decided_at,public.inventory_has_shipped(o.id) as has_shipment,
       public.order_cancellation_info(o)->>'refundStatus' as refund_status,
       o.customer_id is distinct from r.customer_id as customer_mismatch
from public.order_cancellation_requests r join public.orders o on o.id=r.order_id
where r.status='REQUESTED' or (r.status='APPROVED' and o.status not in ('CANCELLED','REFUNDED'))
   or o.customer_id is distinct from r.customer_id
order by r.requested_at;
rollback;
