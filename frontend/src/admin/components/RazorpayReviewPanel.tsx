import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle, Eye, RefreshCw, ShieldAlert } from 'lucide-react';
import { formatPrice, type Order, type RazorpayReviewSnapshot, type RazorpayStatusCheckResult } from '@circleup/shared';
import { adminApi } from '../services/adminApi';
import { useAdminToast } from '../context/AdminToastContext';

interface RazorpayReviewPanelProps {
  orderId: string;
  isOwner: boolean;
  cancellationRequestId?: string | null;
  focusUnboundCancelToken?: number;
  onSnapshotLoaded?: (snapshot: RazorpayReviewSnapshot | null) => void;
  onOrderCancelled?: (order: Order) => void;
  onUpdated?: () => void;
  onRequestCancel?: () => void;
}

function makeKey(prefix: string): string {
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

export const RazorpayReviewPanel: React.FC<RazorpayReviewPanelProps> = ({
  orderId,
  isOwner,
  cancellationRequestId,
  focusUnboundCancelToken,
  onSnapshotLoaded,
  onOrderCancelled,
  onUpdated,
  onRequestCancel,
}) => {
  const { showToast } = useAdminToast();
  const panelRef = useRef<HTMLElement>(null);
  const [snapshot, setSnapshot] = useState<RazorpayReviewSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [statusCheckResult, setStatusCheckResult] = useState<RazorpayStatusCheckResult | null>(null);
  const [error, setError] = useState('');
  const [showEvidence, setShowEvidence] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [staleNotice, setStaleNotice] = useState(false);
  const [unboundFlowPrompted, setUnboundFlowPrompted] = useState(false);

  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  const [decision, setDecision] = useState<'ACKNOWLEDGE' | 'REJECT'>('ACKNOWLEDGE');
  const [decisionReason, setDecisionReason] = useState('');
  const [decisionPassword, setDecisionPassword] = useState('');
  const [decisionKey, setDecisionKey] = useState('');

  const [showClearForm, setShowClearForm] = useState(false);
  const [clearReason, setClearReason] = useState('');
  const [clearPassword, setClearPassword] = useState('');
  const [clearKey, setClearKey] = useState('');

  const [showUnboundCancelForm, setShowUnboundCancelForm] = useState(false);
  const [unboundDashboardConfirmed, setUnboundDashboardConfirmed] = useState(false);
  const [unboundReason, setUnboundReason] = useState('');
  const [unboundPassword, setUnboundPassword] = useState('');
  const [unboundKey, setUnboundKey] = useState('');

  const loadSnapshot = useCallback(async () => {
    if (!isOwner || !orderId) return;
    setLoading(true);
    setError('');
    try {
      const data = await adminApi.getRazorpayReviewSnapshot(orderId);
      setSnapshot(data);
      onSnapshotLoaded?.(data);
      setStaleNotice(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Razorpay review evidence.');
      onSnapshotLoaded?.(null);
    } finally {
      setLoading(false);
    }
  }, [isOwner, orderId, onSnapshotLoaded]);

  useEffect(() => {
    setStatusCheckResult(null);
    setShowUnboundCancelForm(false);
    setUnboundFlowPrompted(false);
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    if (!focusUnboundCancelToken) return;
    setUnboundFlowPrompted(true);
    if (statusCheckResult?.outcome === 'NO_PROVIDER_ORDER_FOUND') {
      setShowUnboundCancelForm(true);
      setUnboundKey((prev) => prev || makeKey('rzp-unbound-cancel'));
    }
    panelRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }, [focusUnboundCancelToken, statusCheckResult?.outcome]);

  if (!isOwner) return null;

  if (snapshot && snapshot.paymentMethod !== 'RAZORPAY') return null;

  const openCase = snapshot?.reviewCases.find((c) => c.status === 'OPEN') ?? null;
  const resolvedCases = snapshot?.reviewCases.filter((c) => c.status !== 'OPEN') ?? [];
  const hasConflict = Boolean(
    snapshot && (
      snapshot.hasBlockingAssociation
      || snapshot.hasCaptureException
      || snapshot.observations.some((o) => o.associationState === 'CONFLICT')
    ),
  );

  const handleCheckRazorpayStatus = async () => {
    if (!isOwner || !orderId || checkingStatus) return;
    setCheckingStatus(true);
    setError('');
    try {
      const result = await adminApi.checkRazorpayStatus(orderId);
      setStatusCheckResult(result);
      if (result.snapshot) {
        setSnapshot(result.snapshot);
        onSnapshotLoaded?.(result.snapshot);
      }
      showToast(result.explanation, result.outcome === 'CAPTURE_RECORDED' ? 'success' : 'info');
      onUpdated?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to query Razorpay status.';
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setCheckingStatus(false);
    }
  };

  const handleOpenDecision = (caseId: string, nextDecision: 'ACKNOWLEDGE' | 'REJECT') => {
    setActiveCaseId(caseId);
    setDecision(nextDecision);
    setDecisionReason('');
    setDecisionPassword('');
    setDecisionKey(makeKey(`rzp-rev-${nextDecision.toLowerCase()}`));
  };

  const handleSubmitDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshot || !activeCaseId || submitting) return;
    const targetCase = snapshot.reviewCases.find((c) => c.id === activeCaseId);
    if (!targetCase || decisionReason.trim().length < 10 || !decisionPassword) return;
    setSubmitting(true);
    try {
      await adminApi.resolveRazorpayReview(snapshot.orderId, targetCase.id, {
        decision,
        reason: decisionReason.trim(),
        reviewedRevision: targetCase.revision,
        idempotencyKey: decisionKey || makeKey(`rzp-rev-${decision.toLowerCase()}`),
        password: decisionPassword,
      });
      showToast(`Review case ${decision.toLowerCase()}d.`, 'success');
      setActiveCaseId(null);
      setDecisionReason('');
      setDecisionPassword('');
      await loadSnapshot();
      onUpdated?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to record review decision.';
      if (/refresh|revision|changed/i.test(msg)) setStaleNotice(true);
      showToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitUnboundCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshot || submitting || !unboundDashboardConfirmed) return;
    if (unboundReason.trim().length < 10 || !unboundPassword) return;
    setSubmitting(true);
    try {
      const res = await adminApi.cancelUnboundUncertainOrder(snapshot.orderId, {
        requestId: cancellationRequestId ?? null,
        reason: unboundReason.trim(),
        idempotencyKey: unboundKey || makeKey('rzp-unbound-cancel'),
        dashboardVerifiedNoOrder: true,
        password: unboundPassword,
      });
      showToast(
        res.duplicate
          ? 'Order was already cancelled under this attestation.'
          : `Unbound order cancelled. Restored ${res.restoredItemsCount} item(s).`,
        'success',
      );
      setShowUnboundCancelForm(false);
      setUnboundFlowPrompted(false);
      setUnboundDashboardConfirmed(false);
      setUnboundReason('');
      setUnboundPassword('');
      setStatusCheckResult(null);
      if (res.order) onOrderCancelled?.(res.order);
      await loadSnapshot();
      onUpdated?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to cancel unbound uncertain order.';
      showToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitClearance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshot || submitting || !snapshot.eligibleForFulfillmentClearance) return;
    if (clearReason.trim().length < 10 || !clearPassword) return;
    setSubmitting(true);
    try {
      await adminApi.clearRazorpayFulfillment(snapshot.orderId, {
        holdIds: snapshot.activeHoldIds,
        reviewedRevision: snapshot.holdRevision,
        reason: clearReason.trim(),
        idempotencyKey: clearKey || makeKey('rzp-clear'),
        password: clearPassword,
      });
      showToast('Fulfillment holds cleared for verified order.', 'success');
      setShowClearForm(false);
      setClearReason('');
      setClearPassword('');
      await loadSnapshot();
      onUpdated?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to clear fulfillment holds.';
      if (/refresh|revision|changed/i.test(msg)) setStaleNotice(true);
      showToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      ref={panelRef}
      className={`rounded-xl border bg-background p-4 space-y-3 ${
        unboundFlowPrompted ? 'border-amber-500 ring-2 ring-amber-300/60' : 'border-border/80'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <ShieldAlert className="size-4 text-primary" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-cocoa">
            Razorpay Review & Evidence
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCheckRazorpayStatus()}
            disabled={checkingStatus || loading}
            className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-[0.7rem] font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            <RefreshCw className={`size-3.5 ${checkingStatus ? 'animate-spin' : ''}`} />
            {checkingStatus ? 'Checking…' : 'Check Razorpay Status'}
          </button>
          {snapshot && (
            <button
              type="button"
              onClick={() => setShowEvidence((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[0.7rem] font-medium text-cocoa hover:bg-card"
            >
              <Eye className="size-3.5" />
              {showEvidence ? 'Hide evidence' : 'View evidence'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[0.7rem] font-medium text-cocoa hover:bg-card disabled:opacity-50"
          >
            <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {unboundFlowPrompted && statusCheckResult?.outcome !== 'NO_PROVIDER_ORDER_FOUND' && (
        <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 space-y-1.5">
          <p className="font-semibold">
            Owner-Authorized Risk-Acceptance Cancellation Required
          </p>
          <p>
            This order has no bound Razorpay order ID and an <code>UNCERTAIN</code> creation state.
            Click <strong>Check Razorpay Status</strong> above to record a fresh server-side receipt lookup.
            If no provider order exists, the attested cancellation form (<code>OWNER_AUTHORIZED_RISK_ACCEPTANCE</code>)
            will unlock right here with Owner password reauthentication.
          </p>
        </div>
      )}
      {statusCheckResult && (
        <div
          role="status"
          className={`rounded-lg border p-3 text-xs space-y-1.5 ${
            statusCheckResult.outcome === 'CAPTURE_RECORDED'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
              : statusCheckResult.outcome === 'CONFLICT_REQUIRES_REVIEW' || statusCheckResult.outcome === 'PROVIDER_LOOKUP_FAILED'
                ? 'border-red-300 bg-red-50 text-red-950'
                : 'border-amber-300 bg-amber-50 text-amber-950'
          }`}
        >
          <p className="font-semibold">
            {statusCheckResult.outcome.replaceAll('_', ' ')} ·{' '}
            {statusCheckResult.lookupMode === 'ORDER_ID_RECONCILIATION'
              ? 'Order ID lookup'
              : statusCheckResult.lookupMode === 'RECEIPT_RECONCILIATION'
                ? 'Receipt lookup'
                : 'No lookup'}
          </p>
          <p>{statusCheckResult.explanation}</p>
          <p className="font-medium">
            Next step: {statusCheckResult.recommendedAction}
          </p>
          <p className="text-[0.68rem] opacity-80">
            Provider order: {statusCheckResult.providerOrderId || 'none'}
            {statusCheckResult.providerOrderStatus ? ` (${statusCheckResult.providerOrderStatus})` : ''}
            {' · '}Payments: {statusCheckResult.paymentCount}
            {statusCheckResult.capturedPaymentId ? ` · Capture: ${statusCheckResult.capturedPaymentId}` : ''}
            {statusCheckResult.authorizedCount > 0 ? ` · Authorized: ${statusCheckResult.authorizedCount}` : ''}
            {statusCheckResult.failedCount > 0 ? ` · Failed: ${statusCheckResult.failedCount}` : ''}
            {statusCheckResult.mismatchedCount > 0 ? ` · Mismatched: ${statusCheckResult.mismatchedCount}` : ''}
            {' · '}Reservation: {statusCheckResult.reservationRetained ? 'Retained' : 'Verified'}
          </p>
          {statusCheckResult.safeToCancel && onRequestCancel && (
            <div className="pt-1">
              <button
                type="button"
                onClick={onRequestCancel}
                className="rounded-lg border border-emerald-700 bg-white px-2.5 py-1 text-[0.7rem] font-semibold text-emerald-900 hover:bg-emerald-100"
              >
                Cancel Order (Owner Reauth)
              </button>
            </div>
          )}
          {statusCheckResult.outcome === 'NO_PROVIDER_ORDER_FOUND'
            && snapshot
            && !snapshot.razorpayOrderId
            && snapshot.gatewayReviewReason === 'UNCERTAIN'
            && snapshot.orderStatus === 'PENDING'
            && snapshot.paymentStatus === 'PENDING' && (
            <div className="pt-2 border-t border-amber-300 space-y-2">
              <p className="text-[0.7rem] text-amber-950">
                <strong>Classification: OWNER_AUTHORIZED_RISK_ACCEPTANCE</strong> (not definitive gateway closure).
                Razorpay has no order-close API — a 30-minute cooldown and empty receipt lookup do not guarantee
                permanent non-payment. Residual risk: if a late payment capture arrives later, it will remain on
                the cancelled order as an actionable financial review (<code>LATE_CAPTURE_ON_TERMINAL_ORDER</code>).
              </p>
              <button
                type="button"
                onClick={() => {
                  setShowUnboundCancelForm((prev) => !prev);
                  setUnboundKey(makeKey('rzp-unbound-cancel'));
                }}
                className="rounded-lg border border-red-400 bg-white px-2.5 py-1 text-[0.7rem] font-semibold text-red-800 hover:bg-red-50"
              >
                {showUnboundCancelForm ? 'Hide Risk-Acceptance Cancel Form' : 'Owner-Authorized Risk-Acceptance Cancel'}
              </button>
              {showUnboundCancelForm && (
                <form onSubmit={handleSubmitUnboundCancel} className="space-y-2 pt-1">
                  <p className="text-[0.68rem] font-semibold text-red-900">
                    OWNER_AUTHORIZED_RISK_ACCEPTANCE — Acknowledge residual late-payment risk before approving.
                  </p>
                  <label className="flex items-start gap-2 text-[0.7rem] text-red-950">
                    <input
                      type="checkbox"
                      checked={unboundDashboardConfirmed}
                      onChange={(e) => setUnboundDashboardConfirmed(e.target.checked)}
                      className="mt-0.5 accent-red-700"
                    />
                    <span>I verified in Razorpay Dashboard that no order or payment exists for this receipt, and I accept the residual risk of a late capture requiring manual refund/reconciliation.</span>
                  </label>
                  <textarea
                    required
                    minLength={10}
                    maxLength={1000}
                    rows={2}
                    value={unboundReason}
                    onChange={(e) => setUnboundReason(e.target.value)}
                    placeholder="Record justification & Dashboard check notes (min 10 characters)…"
                    className="w-full rounded-lg border border-border bg-white px-2.5 py-1.5 text-xs text-cocoa"
                  />
                  <input
                    required
                    type="password"
                    value={unboundPassword}
                    onChange={(e) => setUnboundPassword(e.target.value)}
                    placeholder="Confirm owner password"
                    className="w-full rounded-lg border border-border bg-white px-2.5 py-1.5 text-xs text-cocoa"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={submitting || !unboundDashboardConfirmed || unboundReason.trim().length < 10 || !unboundPassword}
                      className="rounded-lg bg-red-700 px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
                    >
                      {submitting ? 'Cancelling…' : 'Confirm Attested Cancellation'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowUnboundCancelForm(false)}
                      className="rounded-lg border border-border bg-white px-3 py-1 text-xs text-cocoa"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      )}
      {staleNotice && (
        <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 flex items-center justify-between gap-2">
          <span>Evidence changed since it was loaded. Refresh before submitting another decision.</span>
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            className="rounded border border-amber-400 px-2 py-0.5 text-[0.7rem] font-semibold hover:bg-amber-100"
          >
            Refresh stale evidence
          </button>
        </div>
      )}

      {!snapshot && !error && loading && (
        <p className="text-xs text-cocoa/60">Loading durable review evidence…</p>
      )}

      {snapshot && (
        <>
          <div className="flex flex-wrap gap-1.5 text-[0.68rem] font-semibold">
            {snapshot.paymentStatus === 'PAID' && !snapshot.isPaymentUnresolved && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-emerald-800">
                <CheckCircle className="size-3" /> Payment verified
              </span>
            )}
            {snapshot.paymentStatus === 'PENDING' && (
              <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-amber-800">Payment pending</span>
            )}
            {(snapshot.hasOpenJournalReview || snapshot.gatewayReviewReason || snapshot.isPaymentUnresolved) && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-amber-900">
                <AlertCircle className="size-3" /> Payment under review
              </span>
            )}
            {hasConflict && (
              <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-red-800">Conflicting payment evidence</span>
            )}
            {(snapshot.isReservationHeld || snapshot.hasActiveHold) && (
              <span className="rounded-full bg-orange-100 px-2.5 py-0.5 text-orange-800">Inventory held</span>
            )}
            {snapshot.fulfillmentBlocked && (
              <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-red-800">Fulfillment blocked</span>
            )}
            {snapshot.eligibleForFulfillmentClearance && (
              <span className="rounded-full bg-blue-100 px-2.5 py-0.5 text-blue-800">Owner clearance required</span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[0.7rem] text-cocoa/80">
            <p>Mode: <strong className="uppercase">{snapshot.razorpayMode ?? 'unset'}</strong></p>
            <p>Open cases: <strong>{snapshot.openReviewCaseCount}</strong></p>
            <p>Active holds: <strong>{snapshot.activeHoldCount}</strong></p>
            <p>Hold revision: <strong>{snapshot.holdRevision}</strong></p>
            <p>Observations: <strong>{snapshot.observations.length}</strong></p>
            <p>Capture exceptions: <strong>{snapshot.captureExceptions.length}</strong></p>
          </div>

          {openCase && (
            <div className="rounded-lg border border-amber-300 bg-amber-50/70 p-3 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-amber-950">
                  Open Review Case · Revision {openCase.revision}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleOpenDecision(openCase.id, 'ACKNOWLEDGE')}
                    className="rounded-lg bg-primary px-2.5 py-1 text-[0.7rem] font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    Acknowledge review
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleOpenDecision(openCase.id, 'REJECT')}
                    className="rounded-lg border border-red-300 bg-card px-2.5 py-1 text-[0.7rem] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                  >
                    Reject review
                  </button>
                </div>
              </div>
              {activeCaseId === openCase.id && (
                <form onSubmit={handleSubmitDecision} className="space-y-2 border-t border-amber-200 pt-2">
                  <p className="text-[0.7rem] font-semibold text-amber-900">
                    Confirm {decision} for revision {openCase.revision} (does not auto-release stock or authorize fulfillment)
                  </p>
                  <textarea
                    required
                    minLength={10}
                    maxLength={1000}
                    rows={2}
                    value={decisionReason}
                    onChange={(e) => setDecisionReason(e.target.value)}
                    placeholder="Provide justification (minimum 10 characters)…"
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
                  />
                  <input
                    required
                    type="password"
                    value={decisionPassword}
                    onChange={(e) => setDecisionPassword(e.target.value)}
                    placeholder="Confirm owner password"
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={submitting || decisionReason.trim().length < 10 || !decisionPassword}
                      className="rounded-lg bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground disabled:opacity-50"
                    >
                      {submitting ? 'Submitting…' : `Confirm ${decision}`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveCaseId(null)}
                      className="rounded-lg border border-border px-3 py-1 text-xs text-cocoa"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {snapshot.eligibleForFulfillmentClearance && (
            <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-blue-950">
                  Verified paid order eligible for fulfillment clearance (Hold revision {snapshot.holdRevision})
                </p>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setShowClearForm((prev) => !prev);
                    setClearKey(makeKey('rzp-clear'));
                  }}
                  className="rounded-lg bg-primary px-2.5 py-1 text-[0.7rem] font-semibold text-primary-foreground disabled:opacity-50"
                >
                  Clear fulfillment
                </button>
              </div>
              {showClearForm && (
                <form onSubmit={handleSubmitClearance} className="space-y-2 border-t border-blue-200 pt-2">
                  <textarea
                    required
                    minLength={10}
                    maxLength={1000}
                    rows={2}
                    value={clearReason}
                    onChange={(e) => setClearReason(e.target.value)}
                    placeholder="Provide justification for clearing active fulfillment holds (min 10 characters)…"
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
                  />
                  <input
                    required
                    type="password"
                    value={clearPassword}
                    onChange={(e) => setClearPassword(e.target.value)}
                    placeholder="Confirm owner password"
                    className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={submitting || clearReason.trim().length < 10 || !clearPassword}
                      className="rounded-lg bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground disabled:opacity-50"
                    >
                      {submitting ? 'Clearing…' : 'Confirm fulfillment clearance'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowClearForm(false)}
                      className="rounded-lg border border-border px-3 py-1 text-xs text-cocoa"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {showEvidence && (
            <div className="space-y-2 border-t border-border pt-2 text-[0.7rem]">
              <p className="font-semibold text-cocoa">Evidence Observations ({snapshot.observations.length})</p>
              {snapshot.observations.length === 0 ? (
                <p className="text-cocoa/60">No evidence observations recorded.</p>
              ) : (
                snapshot.observations.map((obs) => (
                  <div key={obs.id} className="rounded-lg border border-border bg-card p-2">
                    <p className="font-semibold">
                      {obs.observationKind} · {obs.source} · {obs.associationState}
                      {obs.observedAmountPaise ? ` · ${formatPrice(obs.observedAmountPaise)}` : ''}
                    </p>
                    <p className="text-cocoa/70 break-all">
                      {obs.observedProviderOrderId || '—'}
                      {obs.observedPaymentId ? ` · ${obs.observedPaymentId}` : ''}
                      {obs.observedProviderStatus ? ` · ${obs.observedProviderStatus}` : ''}
                      {obs.associationReason ? ` · ${obs.associationReason}` : ''}
                    </p>
                  </div>
                ))
              )}

              {snapshot.captureExceptions.length > 0 && (
                <>
                  <p className="font-semibold text-red-800 pt-1">
                    Unbound Capture Exceptions ({snapshot.captureExceptions.length})
                  </p>
                  {snapshot.captureExceptions.map((ex) => (
                    <div key={ex.id} className="rounded-lg border border-red-200 bg-red-50/60 p-2">
                      <p className="font-semibold text-red-900">
                        {ex.eventType} · {formatPrice(ex.amountPaise)}
                      </p>
                      <p className="text-red-800 break-all">
                        {ex.providerOrderId} · {ex.paymentId}
                      </p>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          {resolvedCases.length > 0 && (
            <div className="space-y-1.5 border-t border-border pt-2">
              <p className="text-[0.7rem] font-semibold uppercase tracking-wide text-cocoa/70">
                Resolved review history
              </p>
              {resolvedCases.map((c) => (
                <div key={c.id} className="rounded-lg border border-border bg-card p-2 text-[0.7rem]">
                  <p className="font-semibold text-cocoa">
                    {c.status} ({c.resolutionCode}) · Revision {c.revision}
                  </p>
                  {c.resolutionReason && <p className="text-cocoa/70 mt-0.5">{c.resolutionReason}</p>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
};
