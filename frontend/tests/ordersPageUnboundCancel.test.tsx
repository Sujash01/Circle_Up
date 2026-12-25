import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order, RazorpayReviewSnapshot, RazorpayStatusCheckResult } from '@circleup/shared';
import OrdersPage from '../src/admin/pages/OrdersPage';
import { adminApi } from '../src/admin/services/adminApi';

const showToastMock = vi.fn();
vi.mock('../src/admin/context/AdminToastContext', () => ({
  useAdminToast: () => ({ showToast: showToastMock }),
}));

vi.mock('../src/admin/context/AdminAuthContext', () => ({
  useAdminAuth: () => ({
    isOwner: true,
    hasPermission: () => true,
  }),
}));

const affectedOrder: Order = {
  id: '786071bb-4b40-4d60-8b5d-5c24f958f39e',
  orderNumber: 'ORD-261224-786071BB4B404D608B5D5C24F958F39E',
  status: 'PENDING',
  paymentStatus: 'PENDING',
  paymentMethod: 'RAZORPAY',
  requiresReview: true,
  subtotal: 44000,
  discount: 0,
  deliveryFee: 0,
  totalAmount: 44000,
  createdAt: '2026-12-24T05:00:00.000Z',
  customer: {
    name: 'Test Customer',
    email: 'customer@example.invalid',
    phone: '9999999999',
  },
  shippingAddress: {
    addressLine: '123 Vintage Lane',
    city: 'Bengaluru',
    state: 'KA',
    postalCode: '560001',
    country: 'India',
  },
  items: [
    {
      productId: 'prod-1',
      serialNumber: 'CU-TEST-001',
      name: 'Vintage Tee',
      quantity: 1,
      price: 44000,
      image: '',
    },
  ],
  cancellation: {
    status: 'REQUESTED',
    requestId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    reason: 'Ordered by mistake',
    eligible: true,
    shipped: false,
    refundStatus: null,
  },
};

const affectedSnapshot: RazorpayReviewSnapshot = {
  orderId: affectedOrder.id!,
  orderNumber: affectedOrder.orderNumber,
  paymentMethod: 'RAZORPAY',
  razorpayMode: 'live',
  orderStatus: 'PENDING',
  paymentStatus: 'PENDING',
  totalAmountPaise: 44000,
  amountPaidPaise: 0,
  razorpayOrderId: null,
  razorpayPaymentId: null,
  gatewayReviewReason: 'UNCERTAIN',
  isPaymentUnresolved: false,
  isReservationHeld: false,
  reservationHeldReason: null,
  openReviewCaseCount: 0,
  activeHoldCount: 0,
  activeHoldIds: [],
  holdRevision: 1,
  hasActiveHold: false,
  hasOpenJournalReview: false,
  hasBlockingAssociation: false,
  hasCaptureException: false,
  fulfillmentBlocked: true,
  manualReconciliationRequired: true,
  eligibleForFulfillmentClearance: false,
  reviewCases: [],
  holds: [],
  observations: [],
  associations: [],
  captureExceptions: [],
};

const emptyReceiptResult: RazorpayStatusCheckResult = {
  outcome: 'NO_PROVIDER_ORDER_FOUND',
  lookupMode: 'RECEIPT_RECONCILIATION',
  providerOrderId: null,
  providerOrderStatus: null,
  paymentCount: 0,
  capturedPaymentId: null,
  authorizedCount: 0,
  failedCount: 0,
  mismatchedCount: 0,
  reservationRetained: true,
  safeToCancel: false,
  recommendedAction: 'Check Razorpay Dashboard by receipt.',
  explanation: 'No Razorpay order was found for this receipt.',
  snapshot: affectedSnapshot,
};

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('OrdersPage — unbound UNCERTAIN Razorpay cancellation routing', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
    showToastMock.mockClear();
  });

  it('routes Approve cancellation to razorpay-cancel-unbound with requestId instead of legacy cancelOrder', async () => {
    const cancelOrderSpy = vi.spyOn(adminApi, 'cancelOrder').mockRejectedValue(new Error('Must not call legacy cancelOrder'));
    const getOrdersSpy = vi.spyOn(adminApi, 'getOrders').mockResolvedValue({
      data: [affectedOrder],
      meta: { total: 1, page: 1, limit: 25, totalPages: 1, hasNext: false },
    });
    vi.spyOn(adminApi, 'getOrderFinancialHistory').mockResolvedValue({
      orderId: affectedOrder.id!,
      orderNumber: affectedOrder.orderNumber,
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      paymentMethod: 'RAZORPAY',
      orderValuePaise: 44000,
      confirmedPaymentPaise: 0,
      outstandingAmountPaise: 44000,
      unresolvedPaymentPaise: 0,
      refundObligationPaise: 0,
      settledRefundPaise: 0,
      netCollectedPaise: 0,
      manualReconciliationRequired: true,
      customerName: affectedOrder.customer.name,
      customerEmail: affectedOrder.customer.email,
      payments: [],
      refunds: [],
      returns: [],
    });
    vi.spyOn(adminApi, 'getRazorpayReviewSnapshot').mockResolvedValue(affectedSnapshot);
    const checkSpy = vi.spyOn(adminApi, 'checkRazorpayStatus').mockResolvedValue(emptyReceiptResult);
    const unboundCancelSpy = vi.spyOn(adminApi, 'cancelUnboundUncertainOrder').mockResolvedValue({
      outcome: 'CANCELLED',
      duplicate: false,
      refundRequired: false,
      restoredItemsCount: 1,
      order: {
        ...affectedOrder,
        status: 'CANCELLED',
        cancellation: { ...affectedOrder.cancellation!, status: 'APPROVED' },
      },
    });

    await act(async () => {
      root.render(<OrdersPage />);
    });
    await flush();

    // 1. Open affected order detail modal
    const viewBtn = container.querySelector('button[title="View Order Details"]') as HTMLButtonElement | null;
    expect(viewBtn).not.toBeNull();
    await act(async () => {
      viewBtn!.click();
    });
    await flush();
    expect(container.textContent).toContain(affectedOrder.orderNumber);

    // 2. Click top "Approve cancellation" button -> must NOT open legacy cancelDialog or call cancelOrder
    const approveBtn = [...container.querySelectorAll('button')].find((b) => /^Approve cancellation$/i.test(b.textContent?.trim() || ''));
    expect(approveBtn).toBeDefined();
    await act(async () => {
      approveBtn!.click();
    });
    await flush();
    expect(cancelOrderSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Owner-Authorized Risk-Acceptance Cancellation Required');

    // 3. Click "Check Razorpay Status"
    const checkBtn = [...container.querySelectorAll('button')].find((b) => /Check Razorpay Status/i.test(b.textContent?.trim() || ''));
    expect(checkBtn).toBeDefined();
    await act(async () => {
      checkBtn!.click();
    });
    await flush();
    expect(checkSpy).toHaveBeenCalledWith(affectedOrder.id);
    expect(container.textContent).toContain('OWNER_AUTHORIZED_RISK_ACCEPTANCE');

    // 4. Form auto-opens after Check Razorpay Status returns NO_PROVIDER_ORDER_FOUND when prompted by Approve cancellation
    const form = [...container.querySelectorAll('form')].find((f) => /Confirm Attested Cancellation/i.test(f.textContent || ''));
    expect(form).toBeDefined();
    const checkbox = form!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const reason = form!.querySelector('textarea') as HTMLTextAreaElement;
    const password = form!.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      checkbox.click();
      setInputValue(reason, 'Verified in Razorpay Dashboard: no order or payment for receipt.');
      setInputValue(password, 'owner-secret-password');
    });
    await flush();

    const submitBtn = [...form!.querySelectorAll('button[type="submit"]')][0] as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(false);
    await act(async () => {
      submitBtn.click();
    });
    await flush();

    expect(cancelOrderSpy).not.toHaveBeenCalled();
    expect(unboundCancelSpy).toHaveBeenCalledTimes(1);
    expect(unboundCancelSpy).toHaveBeenCalledWith(
      affectedOrder.id,
      expect.objectContaining({
        requestId: affectedOrder.cancellation!.requestId,
        dashboardVerifiedNoOrder: true,
        reason: 'Verified in Razorpay Dashboard: no order or payment for receipt.',
        password: 'owner-secret-password',
      }),
    );
    expect(container.textContent).toContain('Cancelled');
    expect(getOrdersSpy).toHaveBeenCalledTimes(3); // initial load + check update + cancel refresh
  });
});
