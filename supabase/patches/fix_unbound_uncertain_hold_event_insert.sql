-- Targeted RPC replacement patch: fix INSERT into public.razorpay_order_hold_events
-- inside public.razorpay_owner_cancel_unbound_uncertain_order.
--
-- Fixes:
--   - Supplies NOT NULL source_operation ('OWNER_CANCEL_UNBOUND_UNCERTAIN', matching the
--     existing 'OWNER_CLEAR_FULFILLMENT' naming convention in the durable evidence journal).
--   - Supplies NOT NULL reason (btrim(p_reason)).
--   - Guarantees evidence_revision >= 1 via greatest(v_hold_rev, 1).
--   - Omits event_seq (GENERATED ALWAYS AS IDENTITY NOT NULL in canonical schema; populated automatically).
--   - Preserves hold_id, actor_id, clearance_key, clearance_fingerprint, and clearance_evidence.
--
-- Does NOT alter any table, constraint, trigger, or existing evidence record.
begin;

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

  -- Resolve order ID for canonical lock ordering (clearance-key -> receipt -> order row lock).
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
