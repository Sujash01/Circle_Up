import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Search,
  Filter,
  Eye,
  Printer,
  Calendar,
  User,
  MapPin,
  Clock,
  CheckCircle,
  Truck,
  Package,
  XCircle,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import { adminApi } from '../services/adminApi';
import { useAdminToast } from '../context/AdminToastContext';
import { useAdminAuth } from '../context/AdminAuthContext';
import { AdminTableSkeleton } from '../components/AdminSkeleton';
import { PackingSlipModal } from '../components/PackingSlipModal';
import { RazorpayReviewPanel } from '../components/RazorpayReviewPanel';
import { WheelSafeNumberInput } from '../components/WheelSafeNumberInput';
import type { AdminFinancialOrder } from '../services/adminApi';
import type { AdminCancellationInventoryReview, Order, OrderStatus, RazorpayReviewSnapshot } from '@circleup/shared';
import {
  fulfillmentSchema,
  adminCancelOrderSchema,
  adminCancellationReconciliationSchema,
  formatPrice,
  ORDER_STATUS_TRANSITIONS,
} from '@circleup/shared';

function orderLabel(order: Order) {
  if (order.status === 'REFUNDED' && order.cancellation?.refundStatus !== 'SETTLED') return 'Refund review';
  if (order.status === 'CANCELLED' || order.status === 'REFUNDED') return STATUS_CONFIG[order.status].label;
  if (order.cancellation?.status === 'REQUESTED') return 'Cancellation requested';
  if (order.requiresReview) return 'Payment review';
  if (order.paymentStatus === 'FAILED') return 'Payment failed';
  if (order.paymentStatus === 'PENDING' || order.paymentStatus === 'PARTIALLY_PAID') return 'Payment pending';
  return STATUS_CONFIG[order.status]?.label;
}

function canFulfill(order: Order) {
  return order.cancellation?.status !== 'REQUESTED' && order.paymentStatus === 'PAID' && !order.requiresReview && order.status !== 'PENDING'
    && !['CANCELLED', 'RETURNED', 'REFUNDED'].includes(order.status);
}

const STATUS_CONFIG: Record<
  OrderStatus,
  { label: string; bg: string; text: string; icon: React.ElementType }
> = {
  PENDING: {
    label: 'Payment attempts',
    bg: 'bg-amber-100',
    text: 'text-amber-800',
    icon: Clock,
  },
  CONFIRMED: {
    label: 'Confirmed',
    bg: 'bg-blue-100',
    text: 'text-blue-800',
    icon: CheckCircle,
  },
  PACKED: {
    label: 'Packed',
    bg: 'bg-indigo-100',
    text: 'text-indigo-800',
    icon: Package,
  },
  SHIPPED: {
    label: 'Shipped',
    bg: 'bg-purple-100',
    text: 'text-purple-800',
    icon: Truck,
  },
  OUT_FOR_DELIVERY: {
    label: 'Out for Delivery',
    bg: 'bg-teal-100',
    text: 'text-teal-800',
    icon: Truck,
  },
  DELIVERED: {
    label: 'Delivered',
    bg: 'bg-primary/15',
    text: 'text-primary',
    icon: Package,
  },
  CANCELLED: {
    label: 'Cancelled',
    bg: 'bg-red-100',
    text: 'text-red-800',
    icon: XCircle,
  },
  RETURN_REQUESTED: {
    label: 'Return Requested',
    bg: 'bg-orange-100',
    text: 'text-orange-800',
    icon: AlertCircle,
  },
  RETURNED: {
    label: 'Returned',
    bg: 'bg-zinc-100',
    text: 'text-zinc-800',
    icon: Package,
  },
  REFUNDED: {
    label: 'Refunded',
    bg: 'bg-emerald-100',
    text: 'text-emerald-800',
    icon: CheckCircle,
  },
};

const ALLOWED_TRANSITIONS = ORDER_STATUS_TRANSITIONS;

export default function OrdersPage() {
  const { showToast } = useAdminToast();
  const { isOwner, hasPermission } = useAdminAuth();
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const fetchRequestRef = useRef(0);
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [packingSlipOrder, setPackingSlipOrder] = useState<Order | null>(null);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [verifyPaymentOrder, setVerifyPaymentOrder] = useState<Order | null>(null);
  const [utrInput, setUtrInput] = useState('');
  const [paymentProofInput, setPaymentProofInput] = useState('');
  const [paymentAmountInput, setPaymentAmountInput] = useState('');
  const [paymentVerificationReason, setPaymentVerificationReason] = useState('');
  const [paymentVerificationPassword, setPaymentVerificationPassword] = useState('');
  const [bankStatementConfirmed, setBankStatementConfirmed] = useState(false);
  const [verifyingPayment, setVerifyingPayment] = useState(false);
  const [financialHistory, setFinancialHistory] = useState<AdminFinancialOrder | null>(null);
  const [financialHistoryError, setFinancialHistoryError] = useState('');
  const [decision, setDecision] = useState<'APPROVE' | 'REJECT'>('APPROVE');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const [inventoryReview, setInventoryReview] = useState<AdminCancellationInventoryReview | null>(null);
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [inventoryDecision, setInventoryDecision] = useState<'RESTORE_STOCK' | 'NO_STOCK_CHANGE' | ''>('');
  const [reconcileError, setReconcileError] = useState('');
  const [reconciling, setReconciling] = useState(false);
  const [razorpaySnapshot, setRazorpaySnapshot] = useState<RazorpayReviewSnapshot | null>(null);
  const [focusUnboundCancelToken, setFocusUnboundCancelToken] = useState(0);
  const cancelDialog = useRef<HTMLDialogElement>(null);
  const reconcileDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = cancelDialog.current;
    if (cancelOpen && dialog && !dialog.open) dialog.showModal();
  }, [cancelOpen]);

  useEffect(() => {
    const dialog = reconcileDialog.current;
    if (reconcileOpen && dialog && !dialog.open) dialog.showModal();
  }, [reconcileOpen]);

  const cancellationAvailable = selectedOrder && [
    'PENDING', 'CONFIRMED', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'RETURN_REQUESTED',
  ].includes(selectedOrder.status);
  const requiresReturnReview = selectedOrder?.cancellation?.shipped || selectedOrder && ['SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'RETURN_REQUESTED'].includes(selectedOrder.status);
  const requestId = selectedOrder?.cancellation?.status === 'REQUESTED' ? selectedOrder.cancellation.requestId : null;
  const rejecting = Boolean(requestId && decision === 'REJECT');
  const isUnboundUncertainRazorpay = Boolean(
    selectedOrder?.paymentMethod === 'RAZORPAY'
    && selectedOrder.status === 'PENDING'
    && selectedOrder.paymentStatus === 'PENDING'
    && !selectedOrder.razorpayOrderId
    && !requiresReturnReview
    && (!razorpaySnapshot || (
      razorpaySnapshot.orderId === selectedOrder.id
      && !razorpaySnapshot.razorpayOrderId
      && razorpaySnapshot.gatewayReviewReason === 'UNCERTAIN'
      && razorpaySnapshot.orderStatus === 'PENDING'
      && razorpaySnapshot.paymentStatus === 'PENDING'
    )),
  );
  const confirmLabel = requiresReturnReview ? 'Confirm return review'
    : rejecting ? 'Reject cancellation' : requestId ? 'Approve cancellation' : 'Confirm cancellation';
  const hasOutstandingRefund = selectedOrder?.status === 'CANCELLED' &&
    ['PAID', 'PARTIALLY_REFUNDED'].includes(selectedOrder.paymentStatus);
  const transitions = selectedOrder && canFulfill(selectedOrder) && hasPermission('orders:manage') ? (ALLOWED_TRANSITIONS[selectedOrder.status] || [])
    .filter((status) => !['CONFIRMED', 'SHIPPED', 'CANCELLED', 'RETURNED', 'REFUNDED'].includes(status)) : [];

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let active = true;
    setFinancialHistory(null);
    setFinancialHistoryError('');
    setRazorpaySnapshot(null);
    setFocusUnboundCancelToken(0);
    if (!selectedOrder?.id) return;
    void adminApi.getOrderFinancialHistory(selectedOrder.id)
      .then((history) => {
        if (active) setFinancialHistory(history);
      })
      .catch((error: unknown) => {
        if (active) setFinancialHistoryError(error instanceof Error ? error.message : 'Financial history is unavailable.');
      });
    return () => { active = false; };
  }, [selectedOrder?.id, selectedOrder?.status]);

  const fetchOrders = useCallback(async () => {
    const requestId = ++fetchRequestRef.current;
    setLoading(true);
    try {
      const res = await adminApi.getOrders({
        page,
        status: statusFilter === 'ALL' ? undefined : statusFilter,
        search: debouncedSearch.trim() || undefined,
        limit: 25,
      });
      if (requestId !== fetchRequestRef.current) return;
      setOrders(res.data);
      setTotalPages(res.meta?.totalPages || 1);
    } catch (err: unknown) {
      if (requestId !== fetchRequestRef.current) return;
      const msg = err instanceof Error ? err.message : 'Failed to fetch orders';
      showToast('error', msg);
    } finally {
      if (requestId === fetchRequestRef.current) {
        setLoading(false);
      }
    }
  }, [page, statusFilter, debouncedSearch, showToast]);

  useEffect(() => {
    void fetchOrders();
  }, [fetchOrders]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setDebouncedSearch(search);
  };

  const handleStatusTransition = async (orderId: string, nextStatus: OrderStatus) => {
    setUpdatingStatus(true);
    try {
      const updated = await adminApi.updateOrderStatus(orderId, nextStatus);
      showToast('success', `Order status updated to ${nextStatus}`);
      const mergeStatus = (order: Order) => order.id === orderId ? { ...order, status: updated.status } : order;
      setOrders((prev) => prev.map(mergeStatus));
      setSelectedOrder((prev) => prev && mergeStatus(prev));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update order status';
      showToast('error', msg);
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleConfirmPaymentVerification = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!verifyPaymentOrder) return;
    const amount = Number(paymentAmountInput);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      showToast('error', 'Enter the amount actually received as a positive integer in paise.');
      return;
    }
    const formData = new FormData(e.currentTarget);
    const password = String(formData.get('password') || '');
    if (!bankStatementConfirmed || paymentVerificationReason.trim().length < 10 || !password) {
      showToast('error', 'Confirm independent bank or cash verification, provide a reason, and re-enter your password.');
      return;
    }
    setVerifyingPayment(true);
    try {
      const updated = await adminApi.markOrderPaymentReceived(verifyPaymentOrder.id || '', {
        utrNumber: utrInput.trim(),
        paymentProofUrl: paymentProofInput.trim() || undefined,
        confirmedAmountPaise: amount,
        bankStatementConfirmed: true,
        verificationReason: paymentVerificationReason.trim(),
        password,
      });
      showToast('success', `Payment verified and recorded for ${updated.orderNumber}`);
      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
      if (selectedOrder?.id === updated.id) {
        setSelectedOrder(updated);
      }
      setPaymentVerificationPassword('');
      setBankStatementConfirmed(false);
      setPaymentVerificationReason('');
      setVerifyPaymentOrder(null);
      void adminApi.getOrderFinancialHistory(updated.id || '')
        .then(setFinancialHistory)
        .catch(() => setFinancialHistoryError('Payment was recorded, but ledger history could not be refreshed.'));
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to record payment verification.');
    } finally {
      setPaymentVerificationPassword('');
      setVerifyingPayment(false);
    }
  };

  const handleCancel = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedOrder || cancelling) return;
    if (isUnboundUncertainRazorpay && !rejecting) {
      cancelDialog.current?.close();
      setCancelOpen(false);
      setFocusUnboundCancelToken((prev) => prev + 1);
      showToast('info', 'Run Check Razorpay Status in the Razorpay Review & Evidence panel below to use Owner-authorized risk-acceptance cancellation.');
      return;
    }
    const form = event.currentTarget;
    const formData = new FormData(form);
    const input = adminCancelOrderSchema.safeParse({
      ...(requestId && { review: { requestId, decision } }),
      reason: formData.get('reason'), password: formData.get('password'),
    });
    if (!input.success) {
      setCancelError(input.error.issues[0]?.message || 'Check the cancellation fields.');
      return;
    }
    setCancelError('');
    setCancelling(true);
    const passwordField = form.elements.namedItem('password') as HTMLInputElement;
    passwordField.value = '';
    try {
      const result = await adminApi.cancelOrder(selectedOrder.id || selectedOrder.orderNumber, input.data);
      setSelectedOrder(result.order);
      cancelDialog.current?.close();
      setCancelOpen(false);
      if (result.outcome === 'INVENTORY_REVIEW') {
        if (result.inventoryReview?.manualEligible) {
          setInventoryReview(result.inventoryReview);
          setInventoryDecision('');
          setReconcileError('');
          setReconcileOpen(true);
        } else {
          showToast('error', result.inventoryReview?.message || 'Inventory evidence is incomplete. No stock or order status was changed.');
        }
        void fetchOrders();
        return;
      }
      const message = {
        REJECTED: 'Cancellation request declined. The order is unchanged.',
        CANCELLED: result.refundRequired ? 'Order cancelled. A durable refund obligation is awaiting review in Payments & Refunds.' : 'Order cancelled.',
        RETURN_REVIEW: 'Return review recorded in Activity Log. Arrange the return before restocking or refunding.',
        PAYMENT_REVIEW: 'Manual payment reconciliation is required. The order and inventory were not changed; review the Activity Log and ledger before retrying.',
      }[result.outcome];
      showToast(result.outcome === 'PAYMENT_REVIEW' ? 'error' : 'success', message);
      void fetchOrders();
    } catch (error) {
      setCancelError(error instanceof Error ? error.message : 'Order cancellation could not be recorded.');
    } finally {
      setCancelling(false);
    }
  };

  const handleInventoryReconciliation = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedOrder || !inventoryReview || reconciling) return;
    const form = event.currentTarget;
    const formData = new FormData(form);
    const input = adminCancellationReconciliationSchema.safeParse({
      ...(requestId && { requestId }),
      inventoryDecision: formData.get('inventoryDecision'),
      reason: formData.get('reason'),
      confirmed: formData.get('confirmed') === 'on',
      password: formData.get('password'),
    });
    if (!input.success) {
      setReconcileError(input.error.issues[0]?.message || 'Review the inventory reconciliation fields.');
      return;
    }

    setReconcileError('');
    setReconciling(true);
    const passwordField = form.elements.namedItem('password') as HTMLInputElement;
    passwordField.value = '';
    try {
      const result = await adminApi.reconcileCancellation(
        selectedOrder.id || selectedOrder.orderNumber,
        input.data,
      );
      setSelectedOrder(result.order);
      reconcileDialog.current?.close();
      setReconcileOpen(false);
      setInventoryReview(null);
      if (result.outcome === 'CANCELLED') {
        const stockMessage = result.inventoryDecision === 'RESTORE_STOCK'
          ? ` ${result.restoredItemsCount} units were restored.`
          : ' Inventory was left unchanged as recorded.';
        const refundMessage = result.refundRequired
          ? ' A durable refund obligation is awaiting review in Payments & Refunds.'
          : '';
        showToast('success', `Order cancelled.${stockMessage}${refundMessage}`);
      } else {
        const reviewMessages = {
          REJECTED: 'This request was declined.',
          RETURN_REVIEW: 'Shipment evidence now requires the return workflow. No inventory reconciliation was committed.',
          PAYMENT_REVIEW: 'Payment reconciliation is required. No inventory reconciliation was committed.',
          INVENTORY_REVIEW: 'Inventory evidence changed and requires a fresh review. No stock changes were committed.',
        };
        showToast('error', reviewMessages[result.outcome]);
      }
      void fetchOrders();
    } catch (error) {
      setReconcileError(error instanceof Error ? error.message : 'Inventory reconciliation could not be completed.');
    } finally {
      setReconciling(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-cocoa">Orders</h1>
          <p className="text-xs text-cocoa/70">
            Fulfill and track customer orders, update statuses, and generate packing slips.
          </p>
        </div>
        <button
          onClick={fetchOrders}
          className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card text-xs font-semibold text-cocoa hover:text-primary transition-colors"
        >
          <RefreshCw className="size-3.5" />
          Refresh
        </button>
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between rounded-xl border border-border bg-card p-3 shadow-xs">
        <form onSubmit={handleSearchSubmit} className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-cocoa/50" />
          <input
            type="text"
            placeholder="Search by Order #, customer name, email..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="w-full rounded-lg border border-border bg-background py-2 pl-9 pr-3 text-xs text-cocoa focus:border-primary focus:outline-none"
          />
        </form>

        <div className="flex items-center gap-2 overflow-x-auto">
          <Filter className="size-4 text-cocoa/50 shrink-0" />
          {['ALL', ...Object.keys(STATUS_CONFIG)].map((st) => (
            <button
              key={st}
              onClick={() => {
                setStatusFilter(st);
                setPage(1);
              }}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                statusFilter === st
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-background text-cocoa/70 border border-border hover:text-cocoa'
              }`}
            >
              {st === 'PENDING' ? 'Payment Attempts' : st === 'CONFIRMED' ? 'Confirmed Purchases' : st}
            </button>
          ))}
        </div>
      </div>

      {/* Orders Table */}
      {loading ? (
        <AdminTableSkeleton rows={6} />
      ) : orders.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-12 text-center">
          <Package className="size-10 mx-auto text-cocoa/30 mb-3" />
          <p className="text-sm font-semibold text-cocoa">No orders found</p>
          <p className="text-xs text-cocoa/60 mt-1">
            {statusFilter !== 'ALL'
              ? `No orders matching filter "${statusFilter}"`
              : 'New customer orders will appear here once placed.'}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-xs">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border bg-muted/30 text-cocoa font-bold">
              <tr>
                <th className="py-3 px-4">Order #</th>
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Customer</th>
                <th className="py-3 px-4">Items</th>
                <th className="py-3 px-4">Total</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {orders.map((order) => {
                const conf = STATUS_CONFIG[order.status] || STATUS_CONFIG.PENDING;
                const Icon = conf.icon;
                return (
                  <tr key={order.id} className="hover:bg-muted/10 transition-colors">
                    <td className="py-3 px-4 font-mono font-bold text-cocoa">
                      {order.orderNumber}
                    </td>
                    <td className="py-3 px-4 text-cocoa/70">
                      {order.createdAt
                        ? new Date(order.createdAt).toLocaleDateString('en-IN', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                          })
                        : '—'}
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-semibold text-cocoa">{order.customer.name}</p>
                      <p className="text-[0.7rem] text-cocoa/60">{order.customer.email}</p>
                    </td>
                    <td className="py-3 px-4 text-cocoa/80">{order.items.length} item(s)</td>
                    <td className="py-3 px-4 font-bold text-terracotta">
                      {formatPrice(order.totalAmount)}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.68rem] font-bold ${conf.bg} ${conf.text}`}
                      >
                        <Icon className="size-3" />
                        {orderLabel(order)}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right space-x-1">
                      <button
                        onClick={() => setSelectedOrder(order)}
                        title="View Order Details"
                        className="inline-flex size-8 items-center justify-center rounded-lg border border-border text-cocoa/70 hover:text-primary hover:border-primary transition-colors"
                      >
                        <Eye className="size-4" />
                      </button>
                      <button
                        disabled={!canFulfill(order)}
                        onClick={() => setPackingSlipOrder(order)}
                        title="Print Packing Slip"
                        className="inline-flex size-8 items-center justify-center rounded-lg border border-border text-cocoa/70 hover:text-primary hover:border-primary transition-colors"
                      >
                        <Printer className="size-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {reconcileOpen && selectedOrder && inventoryReview && (
        <dialog ref={reconcileDialog} aria-labelledby="reconcile-cancellation-title"
          className="m-auto max-h-[92vh] w-11/12 max-w-2xl overflow-y-auto rounded-2xl border border-border bg-card p-5 text-cocoa shadow-xl backdrop:bg-foreground/50 sm:p-6"
          onCancel={(event) => {
            event.preventDefault();
            if (!reconciling) {
              event.currentTarget.close();
              setReconcileOpen(false);
              setInventoryReview(null);
            }
          }}>
          <form onSubmit={handleInventoryReconciliation} className="space-y-4">
            <div className="space-y-1">
              <h2 id="reconcile-cancellation-title" className="font-display text-lg font-bold">
                Review historical inventory
              </h2>
              <p className="text-sm">{selectedOrder.orderNumber} · {selectedOrder.customer.name}</p>
              <p className="text-xs text-cocoa/70">{inventoryReview.message}</p>
            </div>

            <ul className="max-h-56 space-y-2 overflow-y-auto rounded-xl border border-border p-3">
              {inventoryReview.items.map((item) => (
                <li key={item.orderItemId} className="rounded-lg border border-border bg-background p-3">
                  <p className="text-sm font-semibold">{item.name} × {item.quantity}</p>
                  <p className="text-xs text-cocoa/70">
                    {item.serialNumber ? `${item.serialNumber} · ` : ''}
                    {item.size ? `Selection: ${item.size} · ` : ''}
                    {item.currentStock === null
                      ? `Variant stock unavailable${item.productStock !== null ? ` · Product stock: ${item.productStock}` : ''}`
                      : `Current stock: ${item.currentStock}`}
                  </p>
                </li>
              ))}
            </ul>

            <fieldset className="space-y-2" disabled={reconciling}>
              <legend className="text-sm font-semibold">Inventory decision</legend>
              <label className="flex items-start gap-2 rounded-lg border border-border p-3 text-sm">
                <input
                  type="radio"
                  name="inventoryDecision"
                  value="RESTORE_STOCK"
                  required
                  checked={inventoryDecision === 'RESTORE_STOCK'}
                  disabled={!inventoryReview.items.every((item) => item.canRestore)}
                  onChange={() => setInventoryDecision('RESTORE_STOCK')}
                  className="mt-0.5 accent-primary"
                />
                <span>
                  <span className="block font-semibold">Stock was previously deducted; restore it</span>
                  <span className="text-xs text-cocoa/70">A single audited inventory adjustment will be recorded for each item.</span>
                </span>
              </label>
              <label className="flex items-start gap-2 rounded-lg border border-border p-3 text-sm">
                <input
                  type="radio"
                  name="inventoryDecision"
                  value="NO_STOCK_CHANGE"
                  required
                  checked={inventoryDecision === 'NO_STOCK_CHANGE'}
                  onChange={() => setInventoryDecision('NO_STOCK_CHANGE')}
                  className="mt-0.5 accent-primary"
                />
                <span>
                  <span className="block font-semibold">Stock was not deducted; leave inventory unchanged</span>
                  <span className="text-xs text-cocoa/70">The decision is still recorded in the inventory ledger and activity log.</span>
                </span>
              </label>
            </fieldset>

            {!inventoryReview.items.every((item) => item.canRestore) && (
              <p className="text-xs text-cocoa/70">
                Stock restoration is disabled because at least one ordered variant cannot be matched safely. You may cancel without changing stock.
              </p>
            )}

            <label className="block space-y-1 text-sm">
              <span>Reconciliation reason</span>
              <textarea name="reason" required minLength={10} maxLength={1000} rows={3} disabled={reconciling}
                className="w-full rounded-lg border border-border bg-background p-2" />
            </label>
            <label className="flex items-start gap-2 text-xs">
              <input name="confirmed" type="checkbox" required disabled={reconciling} className="mt-0.5 accent-primary" />
              <span>I confirm this inventory decision is accurate. Cancellation will preserve payment history and create any required refund obligation.</span>
            </label>
            <label className="block space-y-1 text-sm">
              <span>Owner password</span>
              <input name="password" type="password" autoComplete="current-password" required maxLength={256} disabled={reconciling}
                className="w-full rounded-lg border border-border bg-background p-2" />
            </label>
            {reconcileError && <p role="alert" className="text-sm text-destructive">{reconcileError}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" disabled={reconciling} className="rounded-lg border border-border px-3 py-2 text-xs font-bold"
                onClick={() => {
                  reconcileDialog.current?.close();
                  setReconcileOpen(false);
                  setInventoryReview(null);
                }}>
                Back
              </button>
              <button type="submit" disabled={reconciling || !inventoryReview.manualEligible}
                className="rounded-lg border border-destructive px-3 py-2 text-xs font-bold text-destructive">
                {reconciling ? 'Reconciling…' : 'Reconcile and cancel'}
              </button>
            </div>
          </form>
        </dialog>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between pt-2 text-xs text-cocoa">
          <span className="font-medium opacity-75">
            Page {page} of {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || page <= 1}
              onClick={() => setPage((prev) => Math.max(1, prev - 1))}
              className="px-3 py-1.5 rounded-lg border border-border bg-card font-semibold hover:text-primary disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={loading || page >= totalPages}
              onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
              className="px-3 py-1.5 rounded-lg border border-border bg-card font-semibold hover:text-primary disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Order Detail Modal / Drawer */}
      {selectedOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-border bg-card p-6 shadow-2xl max-h-[90vh] overflow-y-auto space-y-6">
            <div className="flex items-start justify-between border-b border-border pb-4">
              <div>
                <h2 className="font-display text-xl font-bold text-cocoa">
                  Order #{selectedOrder.orderNumber}
                </h2>
                <div className="flex items-center gap-3 mt-1 text-xs text-cocoa/70">
                  <span className="flex items-center gap-1">
                    <Calendar className="size-3.5" />
                    {selectedOrder.createdAt
                      ? new Date(selectedOrder.createdAt).toLocaleString('en-IN')
                      : '—'}
                  </span>
                  <span>•</span>
                  <span>Payment: {selectedOrder.paymentMethod}</span>
                </div>
              </div>
              <button
                onClick={() => setSelectedOrder(null)}
                className="text-cocoa/60 hover:text-cocoa font-bold text-sm px-2 py-1"
              >
                ✕
              </button>
            </div>

            {/* Status Transition Control */}
            <div className="rounded-xl border border-border/80 bg-background p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-cocoa uppercase tracking-wider">
                  Order Status Management
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                    STATUS_CONFIG[selectedOrder.status]?.bg
                  } ${STATUS_CONFIG[selectedOrder.status]?.text}`}
                >
                  {orderLabel(selectedOrder)}
                </span>
              </div>

              {canFulfill(selectedOrder) && hasPermission('orders:manage') && ['CONFIRMED', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED'].includes(selectedOrder.status) && (
                <form key={selectedOrder.id} className="space-y-2 text-xs" onSubmit={async (event) => {
                  event.preventDefault();
                  const fields = new FormData(event.currentTarget);
                  const input = fulfillmentSchema.safeParse({
                    carrier: fields.get('carrier'), trackingNumber: fields.get('trackingNumber'),
                  });
                  if (!input.success) return showToast('error', 'Enter a courier and waybill number.');
                  setUpdatingStatus(true);
                  try {
                    await adminApi.createOrderFulfillment(selectedOrder.orderNumber, input.data);
                    showToast('success', 'Shipping details saved.');
                    setSelectedOrder(null);
                    await fetchOrders();
                  } catch (error) {
                    showToast('error', error instanceof Error ? error.message : 'Could not save shipping details.');
                  } finally {
                    setUpdatingStatus(false);
                  }
                }}>
                  <label className="block">Courier / delivery service
                    <input className="block w-full rounded-lg border border-border p-2" required maxLength={100}
                      name="carrier" defaultValue={selectedOrder.courier} />
                  </label>
                  <label className="block">Waybill / AWB
                    <input className="block w-full rounded-lg border border-border p-2" required maxLength={100}
                      name="trackingNumber" defaultValue={selectedOrder.trackingNumber} />
                  </label>
                  <button disabled={updatingStatus} className="rounded-lg bg-primary px-3 py-2 text-primary-foreground">
                    {['CONFIRMED', 'PACKED'].includes(selectedOrder.status) ? 'Save and mark shipped' : 'Update shipping details'}
                  </button>
                </form>
              )}

              {transitions.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="text-xs text-cocoa/70">Transition to:</span>
                  {transitions.map((nextSt) => (
                    <button
                      key={nextSt}
                      disabled={updatingStatus}
                      onClick={() => handleStatusTransition(selectedOrder.id || '', nextSt)}
                      className="px-3 py-1.5 rounded-lg text-xs font-bold bg-primary text-primary-foreground hover:bg-forest-deep transition-colors disabled:opacity-50"
                    >
                      Mark as {STATUS_CONFIG[nextSt]?.label}
                    </button>
                  ))}
                </div>
              )}
              {isOwner && cancellationAvailable ? (
                <div className="space-y-2">
                  {requestId && <p className="break-words text-sm text-cocoa">
                    Customer cancellation request · {selectedOrder.cancellation?.reason}
                  </p>}
                  {selectedOrder.cancellation?.status === 'REJECTED' && <p>Cancellation request declined.</p>}
                  <p className="text-xs text-cocoa/70">
                    {requiresReturnReview ? 'This order requires a return review.'
                      : isUnboundUncertainRazorpay ? 'This unbound UNCERTAIN Razorpay order uses the Owner-authorized risk-acceptance workflow below (Check Razorpay Status → Dashboard confirmation → Owner password).'
                      : 'Payment and inventory are checked before cancellation. Uncertain payments keep their reservations.'}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={updatingStatus} onClick={() => {
                      setDecision('APPROVE');
                      setCancelError('');
                      if (isUnboundUncertainRazorpay) {
                        setFocusUnboundCancelToken((prev) => prev + 1);
                        return;
                      }
                      setCancelOpen(true);
                    }} className="rounded-lg border border-primary px-3 py-2 text-xs font-bold text-primary">
                      {requiresReturnReview ? 'Request Return Review' : requestId ? 'Approve cancellation' : 'Cancel Order'}
                    </button>
                    {requestId && !requiresReturnReview && <button type="button" disabled={updatingStatus} onClick={() => {
                      setDecision('REJECT'); setCancelError(''); setCancelOpen(true);
                    }} className="rounded-lg border border-border px-3 py-2 text-xs font-bold text-cocoa">
                      Reject cancellation
                    </button>}
                  </div>
                </div>
              ) : <p className="text-xs text-cocoa/70">{isOwner ? 'Cancellation is unavailable for this status.' : 'Cancellation requires the Owner account.'}</p>}
            </div>

            {/* Payment Verification Status */}
            <div className="rounded-xl border border-border/80 bg-background p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-cocoa">Payment:</span>
                  <span className={`px-2 py-0.5 rounded text-[0.7rem] font-bold ${
                    selectedOrder.paymentStatus === 'PAID'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-amber-100 text-amber-800'
                  }`}>
                    {selectedOrder.paymentStatus === 'REFUNDED' && selectedOrder.cancellation?.refundStatus !== 'SETTLED'
                      ? 'Refund review' : selectedOrder.paymentStatus}
                  </span>
                  <span className="text-xs text-cocoa/70 font-medium">({selectedOrder.paymentMethod})</span>
                </div>
                {hasOutstandingRefund && <p className="text-xs font-semibold text-terracotta">Refund outstanding</p>}
                {financialHistory && (
                  <p className="text-xs text-cocoa/70">
                    Confirmed {formatPrice(financialHistory.confirmedPaymentPaise)} · Outstanding {formatPrice(financialHistory.outstandingAmountPaise)}
                  </p>
                )}
                {financialHistory?.manualReconciliationRequired && (
                  <p role="status" className="text-xs font-semibold text-amber-800">
                    Payment evidence requires manual reconciliation; unverified references are not counted as paid.
                  </p>
                )}
                {selectedOrder.utrNumber && (
                  <p className="text-xs text-cocoa/80 font-mono">
                    <span className="text-cocoa/60 font-sans">UTR / Ref:</span> {selectedOrder.utrNumber}
                  </p>
                )}
                {selectedOrder.paymentProofUrl && /^https?:\/\//i.test(selectedOrder.paymentProofUrl) && (
                  <p className="text-xs text-forest">
                    <a href={selectedOrder.paymentProofUrl} target="_blank" rel="noreferrer" className="underline font-semibold">
                      View Payment Proof
                    </a>
                  </p>
                )}
              </div>

              {isOwner && selectedOrder.status !== 'CANCELLED' && ['PENDING', 'PARTIALLY_PAID'].includes(selectedOrder.paymentStatus) && ['WHATSAPP_UPI', 'WHATSAPP_BANK_TRANSFER', 'CASH_ON_DELIVERY'].includes(selectedOrder.paymentMethod) && (
                <button
                  type="button"
                  onClick={() => {
                    setVerifyPaymentOrder(selectedOrder);
                    setUtrInput(selectedOrder.utrNumber || '');
                    setPaymentProofInput(selectedOrder.paymentProofUrl || '');
                    setPaymentAmountInput('');
                    setPaymentVerificationReason('');
                    setPaymentVerificationPassword('');
                    setBankStatementConfirmed(false);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 transition-colors shadow-sm"
                >
                  Verify Payment Receipt
                </button>
              )}
            </div>

            <section className="rounded-xl border border-border/80 bg-background p-4 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-cocoa">Payment & Refund History</h3>
              {financialHistoryError && <p role="alert" className="text-xs text-destructive">{financialHistoryError}</p>}
              {!financialHistory && !financialHistoryError && <p className="text-xs text-cocoa/60">Loading verified financial ledger…</p>}
              {financialHistory && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[0.7rem]">
                    <p>Order value: <strong>{formatPrice(financialHistory.orderValuePaise)}</strong></p>
                    <p>Confirmed: <strong>{formatPrice(financialHistory.confirmedPaymentPaise)}</strong></p>
                    <p>Outstanding: <strong>{formatPrice(financialHistory.outstandingAmountPaise)}</strong></p>
                    <p>Refund obligation: <strong>{formatPrice(financialHistory.refundObligationPaise)}</strong></p>
                    <p>Settled refunds: <strong>{formatPrice(financialHistory.settledRefundPaise)}</strong></p>
                    <p>Net collected: <strong>{formatPrice(financialHistory.netCollectedPaise)}</strong></p>
                  </div>
                  {financialHistory.payments.map((payment) => (
                    <div key={payment.id} className="rounded-lg border border-border bg-card p-3 text-xs">
                      <p className="font-semibold">{payment.status} · {formatPrice(payment.amountPaise)} · {payment.paymentMethod}</p>
                      <p className="mt-1 break-all text-cocoa/70">Reference: {payment.paymentId} · {payment.evidenceClass}{payment.isUnresolved ? ' · Needs reconciliation' : ''}</p>
                    </div>
                  ))}
                  {financialHistory.refunds.map((refund) => (
                    <div key={refund.id} className="rounded-lg border border-border bg-card p-3 text-xs">
                      <p className="font-semibold">{refund.status} · {formatPrice(refund.amountPaise)}</p>
                      <p className="mt-1 text-cocoa/70">{refund.reason}</p>
                      {refund.settlementReference && <p className="mt-1 break-all text-cocoa/70">Settlement reference: {refund.settlementReference}</p>}
                    </div>
                  ))}
                  {financialHistory.payments.length === 0 && financialHistory.refunds.length === 0 && (
                    <p className="text-xs text-cocoa/70">
                      {selectedOrder.paymentMethod === 'RAZORPAY'
                        ? 'No verified capture recorded yet. Use "Check Razorpay Status" in the Razorpay Review & Evidence panel below to query Razorpay via order ID or receipt correlation.'
                        : 'No verified payment or refund ledger entries yet.'}
                    </p>
                  )}
                </>
              )}
            </section>

            {selectedOrder.id && selectedOrder.paymentMethod === 'RAZORPAY' && (
              <RazorpayReviewPanel
                orderId={selectedOrder.id}
                isOwner={isOwner}
                cancellationRequestId={selectedOrder.cancellation?.status === 'REQUESTED' ? selectedOrder.cancellation.requestId : null}
                focusUnboundCancelToken={focusUnboundCancelToken}
                onSnapshotLoaded={setRazorpaySnapshot}
                onOrderCancelled={(updatedOrder) => {
                  setSelectedOrder(updatedOrder);
                }}
                onRequestCancel={isOwner ? () => {
                  setDecision('APPROVE');
                  setCancelError('');
                  setCancelOpen(true);
                } : undefined}
                onUpdated={() => {
                  if (selectedOrder.id) {
                    void adminApi.getOrderFinancialHistory(selectedOrder.id)
                      .then(setFinancialHistory)
                      .catch(() => undefined);
                  }
                  void fetchOrders();
                }}
              />
            )}

            {/* Customer & Shipping Information */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="rounded-xl border border-border/80 bg-background p-4 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-primary">
                  <User className="size-4" />
                  Customer Details
                </div>
                <p className="text-xs font-semibold text-cocoa">{selectedOrder.customer.name}</p>
                <p className="text-xs text-cocoa/70">{selectedOrder.customer.email}</p>
                <p className="text-xs text-cocoa/70">{selectedOrder.customer.phone}</p>
              </div>

              <div className="rounded-xl border border-border/80 bg-background p-4 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-primary">
                  <MapPin className="size-4" />
                  Shipping Address
                </div>
                <p className="text-xs text-cocoa/80 leading-relaxed">
                  {selectedOrder.shippingAddress.addressLine}
                  {selectedOrder.shippingAddress.landmark && (
                    <>, Near {selectedOrder.shippingAddress.landmark}</>
                  )}
                  <br />
                  {selectedOrder.shippingAddress.city}, {selectedOrder.shippingAddress.state} -{' '}
                  {selectedOrder.shippingAddress.postalCode}
                  <br />
                  {selectedOrder.shippingAddress.country}
                </p>
              </div>
            </div>

            {/* Order Items */}
            <div className="space-y-3">
              <h3 className="text-xs font-bold text-cocoa uppercase tracking-wider">Order Items</h3>
              <div className="divide-y divide-border rounded-xl border border-border bg-background overflow-hidden">
                {selectedOrder.items.map((item, idx) => (
                  <div key={idx} className="flex items-center gap-3 p-3 text-xs">
                    {item.image && (
                      <img
                        src={item.image}
                        alt={item.name}
                        className="size-12 rounded object-cover border border-border shrink-0"
                      />
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold text-cocoa truncate">{item.name}</p>
                      <p className="text-[0.7rem] text-cocoa/60">
                        {item.size ? `Size: ${item.size} • ` : ''}Qty: {item.quantity}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-bold text-terracotta">
                        {formatPrice(item.price * item.quantity)}
                      </p>
                      <p className="text-[0.65rem] text-cocoa/50">
                        {formatPrice(item.price)} each
                      </p>
                    </div>
                  </div>
                ))}
              </div>

              {/* Price Breakdown */}
              <div className="rounded-xl border border-border bg-background p-4 space-y-1.5 text-xs text-cocoa/80">
                <div className="flex justify-between">
                  <span>Subtotal:</span>
                  <span>{formatPrice(selectedOrder.subtotal)}</span>
                </div>
                {selectedOrder.discount > 0 && (
                  <div className="flex justify-between text-green-700 font-semibold">
                    <span>Discount {selectedOrder.promoCode ? `(${selectedOrder.promoCode})` : ''}:</span>
                    <span>-{formatPrice(selectedOrder.discount)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Shipping:</span>
                  <span>
                    {selectedOrder.deliveryFee === 0
                      ? 'FREE'
                      : formatPrice(selectedOrder.deliveryFee)}
                  </span>
                </div>
                <div className="flex justify-between pt-2 border-t border-border font-bold text-sm text-cocoa">
                  <span>Total Amount:</span>
                  <span className="text-terracotta">{formatPrice(selectedOrder.totalAmount)}</span>
                </div>
              </div>
            </div>

            {/* Modal Actions */}
            <div className="flex justify-between items-center pt-2">
              <button
                disabled={!canFulfill(selectedOrder)}
                onClick={() => {
                  setPackingSlipOrder(selectedOrder);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-4 py-2 text-xs font-semibold text-cocoa hover:text-primary transition-colors"
              >
                <Printer className="size-4" />
                Print Packing Slip
              </button>
              <button
                onClick={() => setSelectedOrder(null)}
                className="rounded-lg bg-primary px-4 py-2 text-xs font-bold text-primary-foreground hover:bg-forest-deep transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {cancelOpen && selectedOrder && (
        <dialog ref={cancelDialog} aria-labelledby="cancel-order-title"
          className="m-auto max-h-[90vh] w-11/12 max-w-md overflow-y-auto rounded-2xl border border-border bg-card p-6 text-cocoa shadow-xl backdrop:bg-foreground/50"
          onCancel={(event) => {
            event.preventDefault();
            if (!cancelling) { event.currentTarget.close(); setCancelOpen(false); }
          }}>
          <form onSubmit={handleCancel} className="space-y-4">
          <h2 id="cancel-order-title" className="font-display text-lg font-bold">
            {confirmLabel}
          </h2>
            <p className="text-sm">{selectedOrder.orderNumber} · {selectedOrder.customer.name} · {formatPrice(selectedOrder.totalAmount)}</p>
            <p className="text-xs text-cocoa/70">{selectedOrder.status} · Payment {selectedOrder.paymentStatus}</p>
            <p className="text-xs text-cocoa/70">
              {requiresReturnReview ? 'This records a return review and preserves fulfilment and stock.'
                : rejecting ? 'This declines the customer request without changing inventory or payment.'
            : 'Verified payments create a refund obligation. Uncertain payments keep stock on hold. Historical inventory may need reconciliation.'}
            </p>
            <label className="block space-y-1 text-sm">
              <span>{requiresReturnReview || rejecting ? 'Review reason' : 'Cancellation reason'}</span>
              <textarea name="reason" required maxLength={1000} rows={3} disabled={cancelling}
                className="w-full rounded-lg border border-border bg-background p-2" />
            </label>
            <label className="block space-y-1 text-sm">
              <span>Administrator password</span>
              <input name="password" type="password" autoComplete="current-password" required maxLength={256} disabled={cancelling}
                className="w-full rounded-lg border border-border bg-background p-2" />
            </label>
            {cancelError && <p role="alert" className="text-sm text-destructive">{cancelError}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" disabled={cancelling} className="rounded-lg border border-border px-3 py-2 text-xs font-bold"
                onClick={() => { cancelDialog.current?.close(); setCancelOpen(false); }}>Back</button>
              <button type="submit" disabled={cancelling} className="rounded-lg border border-destructive px-3 py-2 text-xs font-bold text-destructive">
                {cancelling ? 'Submitting…' : confirmLabel}
              </button>
            </div>
          </form>
        </dialog>
      )}

      {/* Printable Packing Slip */}
      {packingSlipOrder && (
        <PackingSlipModal
          order={packingSlipOrder}
          onClose={() => setPackingSlipOrder(null)}
        />
      )}

      {/* Manual Payment Verification Modal (P2-8) */}
      {verifyPaymentOrder && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          onClick={() => setVerifyPaymentOrder(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h2 className="font-display text-lg font-bold text-cocoa">
                Verify Manual Payment Receipt
              </h2>
              <p className="text-xs text-cocoa/70 mt-0.5">
                Order {verifyPaymentOrder.orderNumber} • Total {formatPrice(verifyPaymentOrder.totalAmount)}
              </p>
            </div>

            <form onSubmit={handleConfirmPaymentVerification} className="space-y-4">
              <p className="text-xs text-cocoa/70">
                A UTR or screenshot is not payment confirmation. Reconcile the bank statement or cash receipt independently. Partial payments are supported; the server enforces the remaining balance.
              </p>
              <label className="block space-y-1 text-xs font-semibold">
                <span>Amount actually received (integer paise)</span>
                <WheelSafeNumberInput min={1} step={1} required value={paymentAmountInput}
                  onChange={(event) => setPaymentAmountInput(event.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2" />
              </label>
              <div>
                <label className="block text-xs font-semibold text-cocoa mb-1">
                  UPI Reference / UTR Number
                </label>
                <input
                  type="text"
                  required
                  minLength={6}
                  value={utrInput}
                  onChange={(e) => setUtrInput(e.target.value)}
                  placeholder="e.g. 432819284712 (12-digit UPI UTR)"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs font-mono text-cocoa focus:border-primary focus:outline-none"
                />
              </div>

              <label className="flex items-start gap-2 text-xs">
                <input type="checkbox" checked={bankStatementConfirmed}
                  onChange={(event) => setBankStatementConfirmed(event.target.checked)}
                  className="mt-0.5 accent-primary" />
                <span>I independently confirmed this credit in the bank statement or confirmed cash receipt.</span>
              </label>
              <label className="block space-y-1 text-xs font-semibold">
                <span>Verification reason</span>
                <textarea required minLength={10} maxLength={1000} rows={2}
                  value={paymentVerificationReason}
                  onChange={(event) => setPaymentVerificationReason(event.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2" />
              </label>
              <label className="block space-y-1 text-xs font-semibold">
                <span>Administrator password</span>
                <input name="password" type="password" required maxLength={256}
                  value={paymentVerificationPassword}
                  onChange={(event) => setPaymentVerificationPassword(event.target.value)}
                  autoComplete="current-password"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2" />
              </label>

              <div>
                <label className="block text-xs font-semibold text-cocoa mb-1">
                  Payment Proof URL / Receipt Reference
                </label>
                <input
                  type="text"
                  value={paymentProofInput}
                  onChange={(e) => setPaymentProofInput(e.target.value)}
                  placeholder="https://... receipt image or payment notes"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-cocoa focus:border-primary focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setVerifyPaymentOrder(null)}
                  className="px-4 py-2 text-xs font-semibold text-cocoa/70 hover:text-cocoa border border-border rounded-lg bg-background"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={verifyingPayment}
                  className="px-4 py-2 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-50 transition-colors"
                >
                  {verifyingPayment ? 'Verifying...' : 'Confirm Payment Received'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
