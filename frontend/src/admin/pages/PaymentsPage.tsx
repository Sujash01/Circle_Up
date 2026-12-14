import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CircleDollarSign, RefreshCw, Search, X } from 'lucide-react';
import { formatPrice } from '@circleup/shared';
import { adminApi, type AdminFinancialOrder } from '../services/adminApi';
import { useAdminToast } from '../context/AdminToastContext';
import { WheelSafeNumberInput } from '../components/WheelSafeNumberInput';

type RefundAction = 'approve' | 'reject' | 'pending' | 'settle' | 'fail';

export default function PaymentsPage() {
  const { showToast } = useAdminToast();
  const [orders, setOrders] = useState<AdminFinancialOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [requestOrder, setRequestOrder] = useState<AdminFinancialOrder | null>(null);
  const [requestIdempotencyKey, setRequestIdempotencyKey] = useState('');
  const [action, setAction] = useState<{ refundId: string; type: RefundAction; orderNumber: string } | null>(null);
  const [amountPaise, setAmountPaise] = useState('');
  const [requestReason, setRequestReason] = useState('');
  const [requestPassword, setRequestPassword] = useState('');
  const [sourceReturnId, setSourceReturnId] = useState('');
  const [actionReason, setActionReason] = useState('');
  const [password, setPassword] = useState('');
  const [transactionReference, setTransactionReference] = useState('');
  const [evidenceReference, setEvidenceReference] = useState('');
  const [verifiedNonExecution, setVerifiedNonExecution] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setOrders(await adminApi.getFinancialOrders(query));
    } catch (error: unknown) {
      showToast('error', error instanceof Error ? error.message : 'Failed to load payment and refund records.');
    } finally {
      setLoading(false);
    }
  }, [query, showToast]);

  useEffect(() => { void refresh(); }, [refresh]);

  const openAction = (refundId: string, type: RefundAction, orderNumber: string) => {
    setAction({ refundId, type, orderNumber });
    setActionReason('');
    setPassword('');
    setTransactionReference('');
    setEvidenceReference('');
    setVerifiedNonExecution(false);
  };

  const closeAction = () => {
    if (submitting) return;
    setAction(null);
    setPassword('');
  };

  const closeRequest = () => {
    if (submitting) return;
    setRequestOrder(null);
    setRequestPassword('');
  };

  const submitRequest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!requestOrder || submitting) return;
    const amount = Number(amountPaise);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      showToast('error', 'Enter a positive integer amount in paise.');
      return;
    }
    const idempotencyKey = requestIdempotencyKey || `refund:${crypto.randomUUID()}`;
    if (!requestIdempotencyKey) setRequestIdempotencyKey(idempotencyKey);
    setSubmitting(true);
    try {
      await adminApi.requestOrderRefund(requestOrder.orderId, {
        amountPaise: amount,
        reason: requestReason.trim(),
        idempotencyKey,
        password: requestPassword,
        ...(sourceReturnId ? { sourceReturnId } : {}),
      });
      showToast('success', 'Refund request recorded. It is not settled until approved and manually paid.');
      setRequestOrder(null);
      setRequestIdempotencyKey('');
      setAmountPaise('');
      setRequestReason('');
      setRequestPassword('');
      setSourceReturnId('');
      await refresh();
    } catch (error: unknown) {
      showToast('error', error instanceof Error ? error.message : 'Refund request could not be recorded.');
    } finally {
      setSubmitting(false);
    }
  };

  const submitAction = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!action || submitting) return;
    if (action.type === 'fail' && !verifiedNonExecution) {
      showToast('error', 'Confirm that the refund was not paid before recording a failed settlement.');
      return;
    }
    setSubmitting(true);
    try {
      if (action.type === 'approve' || action.type === 'reject') {
        await adminApi.decideRefund(action.refundId, {
          decision: action.type === 'approve' ? 'APPROVE' : 'REJECT',
          reason: actionReason.trim(),
          password,
        });
      } else if (action.type === 'pending') {
        await adminApi.markRefundPendingSettlement(action.refundId, {
          reason: actionReason.trim(),
          password,
        });
      } else if (action.type === 'settle') {
        await adminApi.settleRefund(action.refundId, {
          settlementReference: transactionReference.trim(),
          evidenceReference: evidenceReference.trim(),
          reason: actionReason.trim(),
          password,
        });
      } else {
        await adminApi.failRefund(action.refundId, {
          reason: actionReason.trim(),
          evidenceReference: evidenceReference.trim(),
          verifiedNonExecution: true,
          password,
        });
      }
      showToast('success', 'Refund status updated and recorded in the activity log.');
      setAction(null);
      setPassword('');
      await refresh();
    } catch (error: unknown) {
      showToast('error', error instanceof Error ? error.message : 'Refund action could not be completed.');
    } finally {
      setSubmitting(false);
    }
  };

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setQuery(search.trim());
  };

  const actionTitle = action?.type === 'approve' ? 'Approve refund'
    : action?.type === 'reject' ? 'Reject refund'
      : action?.type === 'pending' ? 'Mark pending settlement'
        : action?.type === 'settle' ? 'Record manual settlement'
          : 'Record failed settlement';

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold text-cocoa">Payments &amp; Refunds</h1>
          <p className="mt-1 text-xs text-cocoa/70">Confirmed payment records are authoritative. Refunds require separate approval and documented manual settlement.</p>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={loading}
          className="inline-flex items-center gap-2 self-start rounded-lg border border-border bg-card px-3 py-2 text-xs font-semibold text-cocoa disabled:opacity-50">
          <RefreshCw className="size-3.5" /> Refresh
        </button>
      </header>

      <form onSubmit={submitSearch} className="flex gap-2 rounded-xl border border-border bg-card p-3">
        <label className="relative flex-1">
          <span className="sr-only">Search orders</span>
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-cocoa/50" />
          <input value={search} onChange={(event) => setSearch(event.target.value)}
            placeholder="Search order number or customer"
            className="w-full rounded-lg border border-border bg-background py-2 pl-9 pr-3 text-xs text-cocoa" />
        </label>
        <button type="submit" className="rounded-lg bg-primary px-4 py-2 text-xs font-bold text-primary-foreground">Search</button>
      </form>

      {loading ? (
        <div role="status" className="rounded-xl border border-border bg-card p-8 text-center text-sm text-cocoa/70">Loading financial records…</div>
      ) : orders.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-10 text-center text-sm text-cocoa/70">No financial records found.</div>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const refundable = Math.max(0, order.confirmedPaymentPaise - order.refundObligationPaise - order.settledRefundPaise);
            return (
              <article key={order.orderId} className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
                <div className="flex flex-col gap-4 border-b border-border p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 rounded-xl bg-primary/10 p-2 text-primary"><CircleDollarSign className="size-5" /></span>
                    <div>
                      <h2 className="font-display text-base font-bold text-cocoa">Order {order.orderNumber}</h2>
                      <p className="text-xs text-cocoa/65">{order.customerName} · {order.customerEmail} · {order.paymentStatus}</p>
                      {order.manualReconciliationRequired && (
                        <p role="status" className="mt-1 text-xs font-semibold text-amber-800">Manual payment reconciliation required; unverified amounts are excluded.</p>
                      )}
                    </div>
                  </div>
                  {refundable > 0 && (
                    <button type="button" onClick={() => {
                      setRequestOrder(order);
                      setRequestIdempotencyKey(`refund:${crypto.randomUUID()}`);
                      setAmountPaise(String(refundable));
                      setRequestReason('');
                      setRequestPassword('');
                      setSourceReturnId('');
                    }} className="rounded-lg border border-primary px-3 py-2 text-xs font-bold text-primary hover:bg-primary/5">
                      Request refund
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3 p-4 text-xs sm:grid-cols-4 xl:grid-cols-7">
                  <FinancialMetric label="Order value" value={order.orderValuePaise} />
                  <FinancialMetric label="Confirmed" value={order.confirmedPaymentPaise} />
                  <FinancialMetric label="Outstanding" value={order.outstandingAmountPaise} />
                  <FinancialMetric label="Unresolved" value={order.unresolvedPaymentPaise} />
                  <FinancialMetric label="Refund obligation" value={order.refundObligationPaise} />
                  <FinancialMetric label="Settled refunds" value={order.settledRefundPaise} />
                  <FinancialMetric label="Net collected" value={order.netCollectedPaise} />
                </div>

                <details className="border-t border-border">
                  <summary className="cursor-pointer px-4 py-3 text-xs font-bold text-primary">Ledger history ({order.payments.length} payments, {order.refunds.length} refunds)</summary>
                  <div className="space-y-3 px-4 pb-4">
                    {order.payments.map((payment) => (
                      <div key={payment.id} className="rounded-lg border border-border bg-background p-3 text-xs">
                        <div className="flex flex-wrap justify-between gap-2 font-semibold text-cocoa">
                          <span>{payment.status} · {payment.paymentMethod} · {formatPrice(payment.amountPaise)}</span>
                          <span>{payment.evidenceClass}{payment.isUnresolved ? ' · Unresolved' : ''}</span>
                        </div>
                        <p className="mt-1 break-all text-cocoa/65">Reference: {payment.paymentId}</p>
                      </div>
                    ))}
                    {order.refunds.map((refund) => (
                      <div key={refund.id} className="rounded-lg border border-border bg-background p-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="font-semibold text-cocoa">{refund.status} · {formatPrice(refund.amountPaise)}</p>
                            <p className="mt-1 text-cocoa/65">{refund.reason}</p>
                            {refund.sourceReturnId && <p className="mt-1 break-all text-cocoa/65">Inspected return: {refund.sourceReturnId}</p>}
                            {refund.settlementReference && <p className="mt-1 break-all text-cocoa/65">Settlement: {refund.settlementReference}</p>}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {['REQUESTED', 'PENDING'].includes(refund.status) && <>
                              <button type="button" onClick={() => openAction(refund.id, 'approve', order.orderNumber)} className="rounded-md bg-primary px-2.5 py-1.5 font-bold text-primary-foreground">Approve</button>
                              <button type="button" onClick={() => openAction(refund.id, 'reject', order.orderNumber)} className="rounded-md border border-border px-2.5 py-1.5 font-bold text-cocoa">Reject</button>
                            </>}
                            {['APPROVED', 'FAILED'].includes(refund.status) && <button type="button" onClick={() => openAction(refund.id, 'pending', order.orderNumber)} className="rounded-md border border-primary px-2.5 py-1.5 font-bold text-primary">{refund.status === 'FAILED' ? 'Retry settlement' : 'Begin settlement'}</button>}
                            {refund.status === 'PENDING_SETTLEMENT' && <>
                              <button type="button" onClick={() => openAction(refund.id, 'settle', order.orderNumber)} className="rounded-md bg-primary px-2.5 py-1.5 font-bold text-primary-foreground">Record settlement</button>
                              <button type="button" onClick={() => openAction(refund.id, 'fail', order.orderNumber)} className="rounded-md border border-border px-2.5 py-1.5 font-bold text-cocoa">Record failure</button>
                            </>}
                          </div>
                        </div>
                      </div>
                    ))}
                    {order.payments.length === 0 && order.refunds.length === 0 && (
                      <p className="text-xs text-cocoa/65">No ledger records. Historical payment claims without sufficient evidence must be reconciled before refunds.</p>
                    )}
                  </div>
                </details>
              </article>
            );
          })}
        </div>
      )}

      {requestOrder && (
        <div role="dialog" aria-modal="true" aria-labelledby="refund-request-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={submitRequest} className="w-full max-w-lg space-y-4 rounded-2xl border border-border bg-card p-5 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="refund-request-title" className="font-display text-lg font-bold text-cocoa">Request refund</h2>
                <p className="text-xs text-cocoa/65">{requestOrder.orderNumber} · Confirmed {formatPrice(requestOrder.confirmedPaymentPaise)}</p>
              </div>
              <button type="button" aria-label="Close refund request" onClick={closeRequest} className="rounded-md p-1 text-cocoa/60"><X className="size-4" /></button>
            </div>
            <label className="block space-y-1 text-xs font-semibold text-cocoa">
              <span>Amount (integer paise)</span>
              <WheelSafeNumberInput min={1} step={1} max={refundableFor(requestOrder)} required value={amountPaise}
                onChange={(event) => setAmountPaise(event.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2" />
              <span className="font-normal text-cocoa/60">Remaining refundable amount: {formatPrice(refundableFor(requestOrder))}</span>
            </label>
            <label className="block space-y-1 text-xs font-semibold text-cocoa">
              <span>Reason</span>
              <textarea required minLength={5} maxLength={500} rows={3} value={requestReason}
                onChange={(event) => setRequestReason(event.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2" />
            </label>
            <label className="block space-y-1 text-xs font-semibold text-cocoa">
              <span>Owner password reauthentication</span>
              <input type="password" autoComplete="current-password" required value={requestPassword}
                onChange={(event) => setRequestPassword(event.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2" />
            </label>
            {requestOrder.returns.some((item) => item.inspectionStatus === 'PASSED') && (
              <label className="block space-y-1 text-xs font-semibold text-cocoa">
                <span>Link passed physical return (optional)</span>
                <select value={sourceReturnId} onChange={(event) => setSourceReturnId(event.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2">
                  <option value="">Not return-related</option>
                  {requestOrder.returns.filter((item) => item.inspectionStatus === 'PASSED').map((item) => (
                    <option key={item.id} value={item.id}>{item.id} · eligible {formatPrice(item.eligibleAmountPaise)}</option>
                  ))}
                </select>
              </label>
            )}
            <p className="text-xs text-cocoa/65">This records an obligation only. No gateway refund is initiated, and settlement requires separate approval and evidence.</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={closeRequest} disabled={submitting} className="rounded-lg border border-border px-3 py-2 text-xs font-bold text-cocoa">Cancel</button>
              <button type="submit" disabled={submitting} className="rounded-lg bg-primary px-3 py-2 text-xs font-bold text-primary-foreground disabled:opacity-50">{submitting ? 'Saving…' : 'Submit request'}</button>
            </div>
          </form>
        </div>
      )}

      {action && (
        <div role="dialog" aria-modal="true" aria-labelledby="refund-action-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={submitAction} className="w-full max-w-lg space-y-4 rounded-2xl border border-border bg-card p-5 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="refund-action-title" className="font-display text-lg font-bold text-cocoa">{actionTitle}</h2>
                <p className="text-xs text-cocoa/65">Order {action.orderNumber} · Owner password reauthentication required</p>
              </div>
              <button type="button" aria-label="Close refund action" onClick={closeAction} className="rounded-md p-1 text-cocoa/60"><X className="size-4" /></button>
            </div>
            <label className="block space-y-1 text-xs font-semibold text-cocoa">
              <span>{action.type === 'approve' ? 'Approval reason' : action.type === 'reject' ? 'Rejection reason' : action.type === 'pending' ? 'Settlement initiation reason' : action.type === 'settle' ? 'Settlement reason' : 'Failure reason'}</span>
              <textarea required minLength={5} maxLength={500} rows={3} value={actionReason}
                onChange={(event) => setActionReason(event.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2" />
            </label>
            {action.type === 'settle' && <>
              <TextInput label="Transaction reference" value={transactionReference} onChange={setTransactionReference} minLength={4} />
              <TextInput label="Settlement evidence URL or reference" value={evidenceReference} onChange={setEvidenceReference} minLength={4} />
            </>}
            {action.type === 'fail' && <>
              <TextInput label="Failure evidence URL or reference" value={evidenceReference} onChange={setEvidenceReference} minLength={4} />
              <label className="flex items-start gap-2 text-xs text-cocoa">
                <input type="checkbox" checked={verifiedNonExecution} onChange={(event) => setVerifiedNonExecution(event.target.checked)} className="mt-0.5 accent-primary" required />
                <span>I verified evidence that this refund was not paid.</span>
              </label>
            </>}
            <label className="block space-y-1 text-xs font-semibold text-cocoa">
              <span>Administrator password</span>
              <input type="password" autoComplete="current-password" required maxLength={256} value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2" />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={closeAction} disabled={submitting} className="rounded-lg border border-border px-3 py-2 text-xs font-bold text-cocoa">Cancel</button>
              <button type="submit" disabled={submitting || (action.type === 'fail' && !verifiedNonExecution)} className="rounded-lg bg-primary px-3 py-2 text-xs font-bold text-primary-foreground disabled:opacity-50">{submitting ? 'Saving…' : 'Confirm'}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function FinancialMetric({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-border/70 bg-background p-3">
      <p className="text-[0.65rem] font-semibold uppercase tracking-wide text-cocoa/55">{label}</p>
      <p className="mt-1 font-bold tabular-nums text-cocoa">{formatPrice(value)}</p>
    </div>
  );
}

function TextInput({ label, value, onChange, minLength }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  minLength: number;
}) {
  return (
    <label className="block space-y-1 text-xs font-semibold text-cocoa">
      <span>{label}</span>
      <input type="text" required minLength={minLength} maxLength={1000} value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-lg border border-border bg-background px-3 py-2" />
    </label>
  );
}

function refundableFor(order: AdminFinancialOrder) {
  return Math.max(0, order.confirmedPaymentPaise - order.refundObligationPaise - order.settledRefundPaise);
}
