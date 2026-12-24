begin;

-- Forward-only, narrowly scoped read-only RPC for CRM Razorpay review snapshots.
-- service_role intentionally has NO direct SELECT privilege on the durable evidence
-- journal or hold tables; this SECURITY DEFINER function returns a single consistent
-- transactional snapshot without exposing secrets, signatures, tokens, or extra PII.

create function public.razorpay_admin_get_review_snapshot(p_order_ref text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  o public.orders%rowtype;
  v_ref text;
  v_summary jsonb;
  v_active_hold_ids uuid[];
  v_hold_rev bigint;
  v_has_active_hold boolean;
  v_has_open_review boolean;
  v_has_blocking_assoc boolean;
  v_has_capture_exception boolean;
  v_eligible boolean;
  v_review_cases jsonb;
  v_holds jsonb;
  v_observations jsonb;
  v_associations jsonb;
  v_capture_exceptions jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise insufficient_privilege;
  end if;

  v_ref := nullif(btrim(coalesce(p_order_ref, '')), '');
  if v_ref is null then
    raise exception 'Invalid order reference' using errcode = '22023';
  end if;

  select * into o
  from public.orders
  where id::text = lower(v_ref) or order_number = upper(v_ref)
  limit 1;

  if not found then
    return null;
  end if;

  v_summary := public.admin_get_order_financial_summary(o.id);
  v_active_hold_ids := public.razorpay_active_hold_ids(o.id);
  v_hold_rev := public.razorpay_order_hold_revision(o.id);
  v_has_active_hold := public.razorpay_has_active_hold(o.id);
  v_has_open_review := public.razorpay_has_open_review(o.id);
  v_has_blocking_assoc := (
    public.razorpay_order_has_blocking_association(o.id)
    and not public.razorpay_all_holds_cleared_for(o.id, 'CLEARED_FOR_FULFILLMENT')
  );
  v_has_capture_exception := public.razorpay_has_capture_exception(o);

  v_eligible := (
    o.payment_method = 'RAZORPAY'
    and o.razorpay_mode in ('test', 'live')
    and o.payment_status = 'PAID'
    and o.total_amount > 0
    and o.amount_paid_paise = o.total_amount
    and o.razorpay_order_id is not null
    and o.razorpay_payment_id is not null
    and not coalesce(o.is_payment_unresolved, false)
    and not coalesce(o.is_reservation_held, false)
    and o.reservation_held_reason is null
    and not v_has_open_review
    and not v_has_capture_exception
    and v_has_active_hold
    and cardinality(v_active_hold_ids) > 0
    and v_hold_rev >= 1
  );

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id,
    'mode', r.mode,
    'status', r.status,
    'revision', r.revision,
    'openedAt', r.opened_at,
    'resolvedAt', r.resolved_at,
    'resolvedBy', r.resolved_by,
    'resolutionCode', r.resolution_code,
    'resolutionReason', r.resolution_reason,
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id,
        'reason', e.reason,
        'evidenceObservationId', e.evidence_observation_id,
        'createdAt', e.created_at
      ) order by e.created_at asc, e.id asc)
      from public.razorpay_review_case_events e
      where e.case_id = r.id
    ), '[]'::jsonb)
  ) order by (r.status = 'OPEN') desc, r.opened_at desc, r.id desc), '[]'::jsonb)
  into v_review_cases
  from public.razorpay_review_cases r
  where r.order_id = o.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', h.id,
    'mode', h.mode,
    'holdCategory', h.hold_category,
    'sourceOperation', h.source_operation,
    'originalReason', h.original_reason,
    'openedAt', h.opened_at,
    'latestEventType', coalesce(ev.event_type, 'OPENED'),
    'latestEventSeq', coalesce(ev.event_seq, 0),
    'active', coalesce(ev.event_type, 'OPENED') not in ('CLEARED_FOR_FULFILLMENT', 'CLEARED_FOR_RELEASE')
  ) order by h.opened_at desc, h.id desc), '[]'::jsonb)
  into v_holds
  from public.razorpay_order_holds h
  left join lateral (
    select e.event_type, e.event_seq
    from public.razorpay_order_hold_events e
    where e.hold_id = h.id
    order by e.event_seq desc
    limit 1
  ) ev on true
  where h.order_id = o.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', sub.id,
    'source', sub.source,
    'observationKind', sub.observation_kind,
    'bindingOutcome', sub.binding_outcome,
    'observedProviderOrderId', sub.observed_provider_order_id,
    'observedPaymentId', sub.observed_payment_id,
    'observedPaymentOrderId', sub.observed_payment_order_id,
    'observedAmountPaise', sub.observed_amount_paise,
    'observedCurrency', sub.observed_currency,
    'observedProviderStatus', sub.observed_provider_status,
    'observedCaptured', sub.observed_captured,
    'associationState', sub.association_state,
    'associationReason', sub.association_reason,
    'observedAt', sub.observed_at
  ) order by sub.observed_at desc, sub.id desc), '[]'::jsonb)
  into v_observations
  from (
    select *
    from public.razorpay_evidence_observations
    where claimed_order_id = o.id
    order by observed_at desc, id desc
    limit 100
  ) sub;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id,
    'associationState', a.association_state,
    'source', a.source,
    'createdAt', a.created_at,
    'consistentAt', a.consistent_at
  ) order by a.created_at desc, a.id desc), '[]'::jsonb)
  into v_associations
  from public.razorpay_claimed_associations a
  where a.claimed_order_id = o.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id,
    'providerOrderId', x.provider_order_id,
    'paymentId', x.payment_id,
    'eventId', x.event_id,
    'eventType', x.event_type,
    'claimedNumber', x.claimed_number,
    'amountPaise', x.amount_paise,
    'receivedAt', x.received_at
  ) order by x.received_at desc, x.id desc), '[]'::jsonb)
  into v_capture_exceptions
  from public.razorpay_capture_exceptions x
  where x.mode = o.razorpay_mode
    and (
      x.claimed_number = o.order_number
      or x.provider_order_id = o.razorpay_order_id
      or x.payment_id = o.razorpay_payment_id
      or exists (
        select 1
        from public.razorpay_evidence_observations e
        where e.claimed_order_id = o.id
          and e.mode = x.mode
          and (
            x.provider_order_id in (e.observed_provider_order_id, e.observed_payment_order_id)
            or e.observed_payment_id = x.payment_id
          )
      )
    );

  return jsonb_build_object(
    'orderId', o.id,
    'orderNumber', o.order_number,
    'paymentMethod', o.payment_method,
    'razorpayMode', o.razorpay_mode,
    'orderStatus', o.status,
    'paymentStatus', o.payment_status,
    'totalAmountPaise', o.total_amount,
    'amountPaidPaise', o.amount_paid_paise,
    'razorpayOrderId', o.razorpay_order_id,
    'razorpayPaymentId', o.razorpay_payment_id,
    'gatewayReviewReason', o.razorpay_review_reason,
    'isPaymentUnresolved', coalesce(o.is_payment_unresolved, false),
    'isReservationHeld', coalesce(o.is_reservation_held, false),
    'reservationHeldReason', o.reservation_held_reason,
    'openReviewCaseCount', coalesce((v_summary->>'openReviewCaseCount')::integer, 0),
    'activeHoldCount', cardinality(v_active_hold_ids),
    'activeHoldIds', to_jsonb(v_active_hold_ids),
    'holdRevision', v_hold_rev,
    'hasActiveHold', v_has_active_hold,
    'hasOpenJournalReview', v_has_open_review,
    'hasBlockingAssociation', v_has_blocking_assoc,
    'hasCaptureException', v_has_capture_exception,
    'fulfillmentBlocked', coalesce((v_summary->>'fulfillmentBlocked')::boolean, false),
    'manualReconciliationRequired', coalesce((v_summary->>'manualReconciliationRequired')::boolean, false),
    'eligibleForFulfillmentClearance', v_eligible,
    'reviewCases', v_review_cases,
    'holds', v_holds,
    'observations', v_observations,
    'associations', v_associations,
    'captureExceptions', v_capture_exceptions
  );
end;
$$;

revoke all on function public.razorpay_admin_get_review_snapshot(text)
  from public, anon, authenticated;
grant execute on function public.razorpay_admin_get_review_snapshot(text)
  to service_role;

notify pgrst, 'reload schema';
commit;
