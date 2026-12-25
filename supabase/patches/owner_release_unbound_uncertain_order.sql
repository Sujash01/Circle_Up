-- Consolidated patch: Owner-authorized risk-acceptance cancellation for aged unbound UNCERTAIN Razorpay orders.
-- DO NOT execute automatically against production; review first.
--
-- IMPORTANT CLASSIFICATION: OWNER_AUTHORIZED_RISK_ACCEPTANCE (NOT definitive gateway closure).
-- Razorpay does NOT expose an order-cancel/close API. A 30-minute cooldown and an empty receipt
-- lookup (GET /v1/orders?receipt=...) do NOT guarantee permanent non-payment.
--
-- Protections enforced:
--   1. Server-generated receipt reconciliation evidence stored in public.razorpay_receipt_reconciliation_checks
--      (via public.razorpay_record_empty_receipt_check) — arbitrary JSON alone is NEVER trusted.
--      Validates order identity, mode, receipt, lookup completeness, hold/evidence revision, freshness (<=15m),
--      and absence of subsequent conflicting or payment evidence.
--   2. Transaction advisory lock on (mode, receipt) + public.razorpay_lock_orders + orders FOR UPDATE
--      serializes cancellation with provider binding, payment capture, and evidence ingestion.
--   3. Strict idempotent replay validates clearance fingerprint, actor ID, request ID, and reason;
--      conflicting reuse of the same clearance key is rejected (CLEARANCE_KEY_CONFLICT).
--   4. Enforces existing production live-mode policy via public.razorpay_mode_policy
--      (no session-settable GUC bypass).
--   5. Preserves razorpay_review_reason='UNCERTAIN' immutably; existing coupon_restore_after_cancellation
--      trigger restores eligible ACTIVE coupon redemptions exactly once.
--   6. Creates ZERO refund obligations for genuinely unpaid orders; late captures after cancellation
--      continue to enter review via razorpay_capture_exceptions / LATE_CAPTURE_ON_TERMINAL_ORDER.
begin;

-- Append-only server-recorded empty receipt lookups produced by the backend Check Razorpay Status flow.
create table if not exists public.razorpay_receipt_reconciliation_checks (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id),
  mode text not null check (mode in ('test', 'live')),
  receipt text not null check (length(btrim(receipt)) between 1 and 40),
  matching_orders_count integer not null check (matching_orders_count = 0),
  lookup_complete boolean not null check (lookup_complete = true),
  hold_revision_snapshot bigint not null check (hold_revision_snapshot >= 0),
  checked_by uuid not null references public.admin_users(id),
  checked_at timestamptz not null default clock_timestamp()
);
create index if not exists idx_rzp_receipt_checks_order_time
  on public.razorpay_receipt_reconciliation_checks (order_id, checked_at desc);

alter table public.razorpay_receipt_reconciliation_checks enable row level security;
revoke all on public.razorpay_receipt_reconciliation_checks from public, anon, authenticated, service_role;

-- Hard uniqueness table preventing concurrent clearance-key reuse across different orders.
create table if not exists public.razorpay_unbound_clearance_keys (
  mode text not null check (mode in ('test', 'live')),
  clearance_key text not null check (length(btrim(clearance_key)) between 1 and 200),
  order_id uuid not null references public.orders(id),
  clearance_fingerprint bytea not null check (octet_length(clearance_fingerprint) = 32),
  actor_id uuid not null references public.admin_users(id),
  request_id uuid,
  reason text not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (mode, clearance_key)
);
alter table public.razorpay_unbound_clearance_keys enable row level security;
revoke all on public.razorpay_unbound_clearance_keys from public, anon, authenticated, service_role;

-- Records a fresh, server-observed empty receipt lookup (0 matching orders, lookup complete).
create or replace function public.razorpay_record_empty_receipt_check(
  p_order_ref text,
  p_mode text,
  p_actor_id uuid,
  p_receipt text,
  p_matching_orders_count integer,
  p_lookup_complete boolean
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders%rowtype;
  v_hold_rev bigint;
  v_check_id uuid;
  v_checked_at timestamptz;
begin
  if auth.role() is distinct from 'service_role' then
    raise insufficient_privilege;
  end if;
  if nullif(btrim(coalesce(p_order_ref, '')), '') is null
    or p_mode is null or p_mode not in ('test', 'live')
    or p_actor_id is null
    or p_matching_orders_count is distinct from 0
    or p_lookup_complete is not true then
    raise exception 'Invalid empty receipt reconciliation evidence' using errcode = '22023';
  end if;

  if p_mode = 'test' and not exists (
    select 1 from public.razorpay_mode_policy mp where mp.id and mp.allow_test_mode
  ) then
    raise exception 'Test mode is disabled by production razorpay_mode_policy' using errcode = '23514';
  end if;

  perform 1 from public.admin_users where id = p_actor_id and role = 'owner' and is_active for share;
  if not found then
    raise exception 'An active Owner is required' using errcode = '42501';
  end if;

  select * into o
  from public.orders
  where id::text = lower(btrim(p_order_ref)) or order_number = upper(btrim(p_order_ref))
  for update;
  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;

  if o.payment_method <> 'RAZORPAY'
    or o.razorpay_mode is distinct from p_mode
    or p_receipt is distinct from right(o.order_number, 40) then
    raise exception 'Receipt reconciliation check identity mismatch' using errcode = '22023';
  end if;

  v_hold_rev := public.razorpay_order_hold_revision(o.id);

  insert into public.razorpay_receipt_reconciliation_checks(
    order_id, mode, receipt, matching_orders_count, lookup_complete, hold_revision_snapshot, checked_by
  ) values (
    o.id, p_mode, p_receipt, 0, true, v_hold_rev, p_actor_id
  ) returning id, checked_at into v_check_id, v_checked_at;

  return jsonb_build_object(
    'receiptCheckId', v_check_id,
    'orderId', o.id,
    'mode', p_mode,
    'receipt', p_receipt,
    'holdRevisionSnapshot', v_hold_rev,
    'checkedAt', v_checked_at
  );
end;
$$;

revoke all on function public.razorpay_record_empty_receipt_check(text, text, uuid, text, integer, boolean)
  from public, anon, authenticated;
grant execute on function public.razorpay_record_empty_receipt_check(text, text, uuid, text, integer, boolean)
  to service_role;

-- Owner-authorized risk-acceptance cancellation for aged unbound UNCERTAIN orders.
create or replace function public.razorpay_owner_cancel_unbound_uncertain_order(
  p_order_ref text,
  p_mode text,
  p_actor_id uuid,
  p_request_id uuid,
  p_clearance_key text,
  p_reason text,
  p_attestation_evidence jsonb,
  p_clearance_fingerprint bytea,
  p_ip_address text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders%rowtype;
  r public.order_cancellation_requests%rowtype;
  v_check public.razorpay_receipt_reconciliation_checks%rowtype;
  v_email text;
  v_expected_receipt text;
  v_check_id uuid;
  v_hold_ids uuid[];
  v_hold_id uuid;
  v_hold_rev bigint;
  v_restored integer := 0;
  v_items jsonb;
  v_fp_hex text;
  v_audit jsonb;
  v_order_id uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise insufficient_privilege;
  end if;

  if nullif(btrim(coalesce(p_order_ref, '')), '') is null
    or p_mode is null or p_mode not in ('test', 'live')
    or p_actor_id is null
    or p_clearance_key is null or length(btrim(p_clearance_key)) not between 1 and 200
    or p_reason is null or length(btrim(p_reason)) not between 10 and 1000
    or p_attestation_evidence is null or jsonb_typeof(p_attestation_evidence) <> 'object'
    or p_clearance_fingerprint is null or octet_length(p_clearance_fingerprint) <> 32 then
    raise exception 'Invalid unbound cancellation attestation parameters' using errcode = '22023';
  end if;

  -- Enforce existing production live-mode policy (zero session-GUC bypass).
  if p_mode = 'test' and not exists (
    select 1 from public.razorpay_mode_policy mp where mp.id and mp.allow_test_mode
  ) then
    raise exception 'Test mode is disabled by production razorpay_mode_policy' using errcode = '23514';
  end if;

  select email into v_email
  from public.admin_users
  where id = p_actor_id and role = 'owner' and is_active
  for share;
  if not found then
    raise exception 'An active Owner is required' using errcode = '42501';
  end if;

  -- Resolve order ID for canonical lock ordering (receipt advisory lock -> order row lock).
  select id, right(order_number, 40) into v_order_id, v_expected_receipt
  from public.orders
  where id::text = lower(btrim(p_order_ref)) or order_number = upper(btrim(p_order_ref));
  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_mode || ':unbound-clearance-key:' || btrim(p_clearance_key), 0));
  perform pg_advisory_xact_lock(hashtextextended(p_mode || ':receipt:' || v_expected_receipt, 0));
  perform public.razorpay_lock_orders(array[v_order_id]);

  select * into o from public.orders where id = v_order_id for update;
  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;

  if o.payment_method <> 'RAZORPAY' or o.razorpay_mode is distinct from p_mode then
    raise exception 'Order payment method or mode mismatch' using errcode = '22023';
  end if;

  v_fp_hex := encode(p_clearance_fingerprint, 'hex');

  -- Strict idempotent replay: validate original clearance fingerprint, actor, request ID, and reason.
  if o.status = 'CANCELLED' and o.payment_status = 'PENDING' and o.amount_paid_paise = 0
    and o.razorpay_order_id is null and o.razorpay_payment_id is null then
    select after_state into v_audit
    from public.activity_audit_logs
    where table_name = 'Order' and record_id = o.id::text
      and after_state->>'event' = 'UNBOUND_UNCERTAIN_ORDER_CANCELLED_BY_OWNER'
      and after_state->>'clearanceKey' = btrim(p_clearance_key)
    order by id desc
    limit 1;
    if found then
      if (v_audit->>'clearanceFingerprint') is distinct from v_fp_hex
        or (v_audit->>'actorId') is distinct from p_actor_id::text
        or (v_audit->>'requestId') is distinct from p_request_id::text
        or (v_audit->>'reason') is distinct from btrim(p_reason) then
        raise exception 'CLEARANCE_KEY_CONFLICT: Reused clearance key does not match original fingerprint or request identity.'
          using errcode = 'P0001';
      end if;
      select coalesce(jsonb_agg(to_jsonb(i) order by i.id), '[]'::jsonb)
        into v_items from public.order_items i where i.order_id = o.id;
      return jsonb_build_object(
        'outcome', 'CANCELLED',
        'classification', 'OWNER_AUTHORIZED_RISK_ACCEPTANCE',
        'duplicate', true,
        'refund_required', false,
        'restored_items_count', 0,
        'order', to_jsonb(o),
        'order_items', v_items
      );
    end if;
    raise exception 'Order is already cancelled under a different workflow' using errcode = 'P0001';
  end if;

  -- Reject reuse of a clearance key that was already used on any other order (enforced under lock + PK).
  if exists (
    select 1 from public.razorpay_unbound_clearance_keys
    where mode = p_mode and clearance_key = btrim(p_clearance_key) and order_id <> o.id
  ) or exists (
    select 1 from public.activity_audit_logs
    where table_name = 'Order'
      and after_state->>'event' = 'UNBOUND_UNCERTAIN_ORDER_CANCELLED_BY_OWNER'
      and after_state->>'clearanceKey' = btrim(p_clearance_key)
      and record_id <> o.id::text
  ) then
    raise exception 'CLEARANCE_KEY_CONFLICT: Clearance key was already used for a different order.'
      using errcode = 'P0001';
  end if;

  -- Strict eligibility: only aged, unbound, UNCERTAIN, completely unpaid orders.
  if o.status <> 'PENDING'
    or o.payment_status <> 'PENDING'
    or coalesce(o.amount_paid_paise, 0) <> 0
    or o.razorpay_order_id is not null
    or o.razorpay_payment_id is not null
    or o.razorpay_review_reason is distinct from 'UNCERTAIN'
    or coalesce(o.is_payment_unresolved, false)
    or coalesce(o.is_reservation_held, false)
    or o.reservation_held_reason is not null then
    raise exception 'Order is not eligible for unbound UNCERTAIN cancellation' using errcode = 'P0001';
  end if;

  -- Cooldown guard (risk reduction only; does NOT guarantee permanent non-payment).
  if o.created_at > clock_timestamp() - interval '30 minutes' then
    raise exception 'COOLDOWN_ACTIVE: Wait at least 30 minutes after order creation before owner-authorized risk-acceptance cancellation.'
      using errcode = 'P0001';
  end if;

  if public.inventory_has_shipped(o.id) then
    raise exception 'Cannot cancel a shipped order' using errcode = 'P0001';
  end if;

  -- Require explicit Owner risk-acceptance checkbox + genuine server-generated receipt check record.
  if (p_attestation_evidence->>'dashboardVerifiedNoOrder') is distinct from 'true'
    or nullif(btrim(coalesce(p_attestation_evidence->>'receiptCheckId', '')), '') is null then
    raise exception 'INSUFFICIENT_ATTESTATION_EVIDENCE: Server-generated empty receipt check ID and Dashboard confirmation are required.'
      using errcode = '22023';
  end if;
  begin
    v_check_id := (p_attestation_evidence->>'receiptCheckId')::uuid;
  exception when invalid_text_representation then
    raise exception 'INSUFFICIENT_ATTESTATION_EVIDENCE: Invalid receiptCheckId UUID.' using errcode = '22023';
  end;

  select * into v_check
  from public.razorpay_receipt_reconciliation_checks
  where id = v_check_id
    and order_id = o.id
    and mode = p_mode
    and receipt = v_expected_receipt
    and matching_orders_count = 0
    and lookup_complete = true;
  if not found then
    raise exception 'RECEIPT_CHECK_INVALID: Matching server-generated empty receipt check not found in durable journal.'
      using errcode = 'P0001';
  end if;

  if v_check.checked_at > clock_timestamp() + interval '1 minute'
    or v_check.checked_at < clock_timestamp() - interval '15 minutes' then
    raise exception 'ATTESTATION_STALE: Re-run Check Razorpay Status before approving cancellation.'
      using errcode = 'P0001';
  end if;

  v_hold_rev := public.razorpay_order_hold_revision(o.id);
  if v_check.hold_revision_snapshot is distinct from v_hold_rev then
    raise exception 'REVIEW_REFRESH_REQUIRED: Hold or evidence revision changed after receipt check.'
      using errcode = 'P0001';
  end if;

  -- Reject if ANY payment, capture, refund, known provider association, conflict, open review, or post-check evidence exists.
  if exists (select 1 from public.payment_records where order_id = o.id)
    or exists (select 1 from public.refunds where order_id = o.id)
    or exists (select 1 from public.order_cancellation_reconciliations where order_id = o.id)
    or public.razorpay_has_open_review(o.id, null)
    or public.razorpay_has_capture_exception(o)
    or exists (
      select 1 from public.razorpay_claimed_associations a
      where a.claimed_order_id = o.id and a.mode = p_mode
    )
    or exists (
      select 1 from public.razorpay_evidence_observations e
      where e.claimed_order_id = o.id and e.mode = p_mode
        and (
          e.observed_provider_order_id is not null
          or e.observed_at >= v_check.checked_at
          or e.observation_kind in ('PAYMENT', 'ASSOCIATION_CONFLICT')
          or coalesce(e.observed_captured, false)
          or e.observed_provider_status in ('attempted', 'authorized', 'captured', 'refunded', 'paid')
        )
    )
    or exists (
      select 1 from public.checkout_gateway_events g
      where g.mode = p_mode and g.payment_id is not null and g.provider_order_id is not null
        and exists (
          select 1 from public.razorpay_evidence_observations e
          where e.claimed_order_id = o.id and e.mode = p_mode
            and e.observed_provider_order_id = g.provider_order_id
        )
    ) then
    raise exception 'PAYMENT_ACTIVITY_REQUIRES_REVIEW: Conflicting, payment, or post-check evidence exists for this order.'
      using errcode = 'P0001';
  end if;

  -- Validate optional customer cancellation request.
  if p_request_id is not null then
    select * into r from public.order_cancellation_requests
    where id = p_request_id and order_id = o.id and customer_id = o.customer_id
    for update;
    if not found or r.status <> 'REQUESTED' then
      raise exception 'Customer cancellation request is not open' using errcode = 'P0001';
    end if;
  end if;

  -- Reserve clearance key atomically under PRIMARY KEY (mode, clearance_key).
  insert into public.razorpay_unbound_clearance_keys(
    mode, clearance_key, order_id, clearance_fingerprint, actor_id, request_id, reason
  ) values (
    p_mode, btrim(p_clearance_key), o.id, p_clearance_fingerprint, p_actor_id, p_request_id, btrim(p_reason)
  );

  -- Restore HELD inventory exactly once.
  v_restored := public.inventory_release_order(o.id, btrim(p_reason), p_actor_id::text);
  if v_restored is null then
    raise exception 'INVENTORY_REVIEW: Inventory reservations could not be safely released.'
      using errcode = 'P0001';
  end if;

  -- Append CLEARED_FOR_RELEASE hold events without mutating historical hold/review records.
  v_hold_ids := public.razorpay_active_hold_ids(o.id, null);
  if cardinality(v_hold_ids) > 0 then
    foreach v_hold_id in array v_hold_ids loop
      insert into public.razorpay_order_hold_events(
        hold_id, event_type, source_operation, evidence_revision, reason,
        actor_id, clearance_key, clearance_fingerprint, clearance_evidence
      ) values (
        v_hold_id, 'CLEARED_FOR_RELEASE', 'OWNER_CANCEL_UNBOUND_UNCERTAIN',
        greatest(v_hold_rev, 1), btrim(p_reason), p_actor_id,
        btrim(p_clearance_key), p_clearance_fingerprint,
        jsonb_build_object(
          'classification', 'OWNER_AUTHORIZED_RISK_ACCEPTANCE',
          'receiptCheckId', v_check.id,
          'receipt', v_check.receipt,
          'checkedAt', v_check.checked_at,
          'holdRevisionSnapshot', v_check.hold_revision_snapshot,
          'dashboardVerifiedNoOrder', true
        )
      );
    end loop;
  end if;

  -- Approve customer cancellation request before updating orders.status so guard_cancellation_request allows it.
  if p_request_id is not null then
    update public.order_cancellation_requests
    set status = 'APPROVED',
        decided_by = p_actor_id,
        decided_at = now(),
        decision_reason = btrim(p_reason)
    where id = p_request_id;
  elsif exists (
    select 1 from public.order_cancellation_requests
    where order_id = o.id and status = 'REQUESTED'
  ) then
    raise exception 'Specify the open customer cancellation request ID when approving cancellation.'
      using errcode = 'P0001';
  end if;

  -- Cancel order while preserving razorpay_review_reason='UNCERTAIN' immutably for audit history.
  -- Existing coupon_restore_after_cancellation trigger restores eligible ACTIVE coupon redemptions once.
  update public.orders
  set status = 'CANCELLED',
      razorpay_creation_hash = null,
      updated_at = now()
  where id = o.id
  returning * into o;

  -- Synchronous audit record explicitly classified as OWNER_AUTHORIZED_RISK_ACCEPTANCE (zero refunds).
  insert into public.activity_audit_logs(
    actor_id, actor_email, actor_role, table_name, record_id, action, ip_address, before_state, after_state
  ) values (
    p_actor_id::text, v_email, 'owner', 'Order', o.id::text, 'ORDER_STATUS_UPDATE', p_ip_address,
    jsonb_build_object('status', 'PENDING', 'paymentStatus', 'PENDING', 'razorpayReviewReason', o.razorpay_review_reason),
    jsonb_build_object(
      'event', 'UNBOUND_UNCERTAIN_ORDER_CANCELLED_BY_OWNER',
      'classification', 'OWNER_AUTHORIZED_RISK_ACCEPTANCE',
      'orderNumber', o.order_number,
      'status', 'CANCELLED',
      'paymentStatus', 'PENDING',
      'actorId', p_actor_id,
      'requestId', p_request_id,
      'clearanceKey', btrim(p_clearance_key),
      'clearanceFingerprint', v_fp_hex,
      'reason', btrim(p_reason),
      'restoredItemsCount', v_restored,
      'refundRequired', false,
      'receiptCheckId', v_check.id,
      'receiptCheckedAt', v_check.checked_at,
      'holdRevisionSnapshot', v_check.hold_revision_snapshot
    )
  );

  select coalesce(jsonb_agg(to_jsonb(i) order by i.id), '[]'::jsonb)
    into v_items from public.order_items i where i.order_id = o.id;

  return jsonb_build_object(
    'outcome', 'CANCELLED',
    'classification', 'OWNER_AUTHORIZED_RISK_ACCEPTANCE',
    'duplicate', false,
    'refund_required', false,
    'restored_items_count', v_restored,
    'order', to_jsonb(o),
    'order_items', v_items
  );
end;
$$;

revoke all on function public.razorpay_owner_cancel_unbound_uncertain_order(
  text, text, uuid, uuid, text, text, jsonb, bytea, text
) from public, anon, authenticated;
grant execute on function public.razorpay_owner_cancel_unbound_uncertain_order(
  text, text, uuid, uuid, text, text, jsonb, bytea, text
) to service_role;

notify pgrst, 'reload schema';
commit;
