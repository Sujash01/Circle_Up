-- READ ONLY production checkout diagnostics.
-- Run each query in the Supabase SQL editor with a read-only role. This file is not a migration.

-- 1. Confirm the checkout/evidence migrations recorded by this database.
select version, name
from supabase_migrations.schema_migrations
where version in (
  '20261219010000', -- inventory transaction integrity + checkout idempotency
  '20261224000000', -- standard Razorpay checkout contract/provider creation claim
  '20261225000000'  -- durable evidence journal and observation RPC
)
order by version;

-- 2. Inspect the installed callable signatures and whether service_role may execute them.
with expected(signature) as (values
  ('public.process_storefront_checkout(text,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)'),
  ('public.process_storefront_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)'),
  ('public.checkout_bind_razorpay(text,text,text)'),
  ('public.checkout_flag_razorpay_review(text,text,text)'),
  ('public.checkout_release_denied_creation(text,text,uuid,text,text,integer)'),
  ('public.razorpay_record_order_observation(text,text,text,text,bigint,text,text,text,text,bytea,text)')
)
select e.signature,
       to_regprocedure(e.signature) is not null as installed,
       case when to_regprocedure(e.signature) is not null
         then has_function_privilege('service_role', to_regprocedure(e.signature), 'execute')
         else false end as service_role_can_execute
from expected e
order by e.signature;

-- 3. Inspect only status/association metadata for the reported order. No customer PII,
-- idempotency key hashes, fingerprints, evidence bytes, or secret creation tokens are returned.
select o.order_number, o.status, o.payment_status, o.payment_method,
       o.razorpay_mode,
       (o.razorpay_order_id is not null) as provider_order_bound,
       o.razorpay_review_reason,
       o.is_payment_unresolved,
       o.is_reservation_held,
       (o.razorpay_creation_hash is not null) as provider_creation_claim_present,
       o.created_at, o.updated_at
from public.orders o
where o.order_number = 'ORD-261224-50F80FA552134DEA9F00A99BD5D98CA4';

-- 4. Check the associated idempotency state without exposing its key or fingerprint.
select k.status, k.customer_id, k.order_id, k.created_at, k.updated_at, k.expires_at
from public.checkout_idempotency_keys k
join public.orders o on o.id = k.order_id
where o.order_number = 'ORD-261224-50F80FA552134DEA9F00A99BD5D98CA4'
order by k.updated_at desc;

-- 5. Check journal/evidence counts and review/hold states for the order.
select o.order_number,
       (select count(*) from public.razorpay_evidence_observations e where e.claimed_order_id = o.id) as evidence_observation_count,
       (select count(*) from public.razorpay_claimed_associations a where a.claimed_order_id = o.id) as evidence_association_count,
       (select count(*) from public.razorpay_review_cases r where r.order_id = o.id and r.status = 'OPEN') as open_review_count,
       (select count(*) from public.razorpay_order_holds h where h.order_id = o.id) as hold_count
from public.orders o
where o.order_number = 'ORD-261224-50F80FA552134DEA9F00A99BD5D98CA4';
