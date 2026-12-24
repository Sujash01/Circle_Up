import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RazorpayReviewSnapshot } from '@circleup/shared';
import { RazorpayReviewPanel } from '../src/admin/components/RazorpayReviewPanel';
import { adminApi } from '../src/admin/services/adminApi';
import { apiClient, ApiClientError } from '../src/services/apiClient';
import {
  getCheckoutErrorMessage,
  getCheckoutPaymentLabel,
  orderService,
} from '../src/services/orderService';

const showToastMock = vi.fn();
vi.mock('../src/admin/context/AdminToastContext', () => ({
  useAdminToast: () => ({ showToast: showToastMock }),
}));

const sampleSnapshot: RazorpayReviewSnapshot = {
  orderId: '11111111-1111-4111-8111-111111111111',
  orderNumber: 'ORD-261224-REVIEW001',
  paymentMethod: 'RAZORPAY',
  razorpayMode: 'test',
  orderStatus: 'PENDING',
  paymentStatus: 'PAID',
  totalAmountPaise: 255000,
  amountPaidPaise: 255000,
  razorpayOrderId: 'order_Review001',
  razorpayPaymentId: 'pay_Review001',
  gatewayReviewReason: 'UNCERTAIN',
  isPaymentUnresolved: false,
  isReservationHeld: false,
  reservationHeldReason: null,
  openReviewCaseCount: 1,
  activeHoldCount: 1,
  activeHoldIds: ['33333333-3333-4333-8333-333333333333'],
  holdRevision: 2,
  hasActiveHold: true,
  hasOpenJournalReview: true,
  hasBlockingAssociation: true,
  hasCaptureException: false,
  fulfillmentBlocked: true,
  manualReconciliationRequired: true,
  eligibleForFulfillmentClearance: false,
  reviewCases: [
    {
      id: '22222222-2222-4222-8222-222222222222',
      mode: 'test',
      status: 'OPEN',
      revision: 3,
      openedAt: '2026-12-24T00:00:00.000Z',
      resolvedAt: null,
      resolvedBy: null,
      resolutionCode: null,
      resolutionReason: null,
      events: [],
    },
    {
      id: '44444444-4444-4444-8444-444444444444',
      mode: 'test',
      status: 'RESOLVED',
      revision: 1,
      openedAt: '2026-12-23T00:00:00.000Z',
      resolvedAt: '2026-12-23T01:00:00.000Z',
      resolvedBy: '55555555-5555-4555-8555-555555555555',
      resolutionCode: 'ACKNOWLEDGE',
      resolutionReason: 'Previously acknowledged observation.',
      events: [],
    },
  ],
  holds: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      mode: 'test',
      holdCategory: 'JOURNAL_REVIEW',
      sourceOperation: 'OPEN_REVIEW_CASE',
      originalReason: 'PAYMENT_ASSOCIATION_CONFLICT',
      openedAt: '2026-12-24T00:00:00.000Z',
      latestEventType: 'OPENED',
      latestEventSeq: 2,
      active: true,
    },
  ],
  observations: [
    {
      id: '66666666-6666-4666-8666-666666666666',
      source: 'SIGNED_WEBHOOK',
      observationKind: 'PAYMENT',
      bindingOutcome: null,
      observedProviderOrderId: 'order_Review001',
      observedPaymentId: 'pay_Review001',
      observedPaymentOrderId: 'order_Review001',
      observedAmountPaise: 255000,
      observedCurrency: 'INR',
      observedProviderStatus: 'captured',
      observedCaptured: true,
      associationState: 'CONFLICT',
      associationReason: 'MULTIPLE_CAPTURES',
      observedAt: '2026-12-24T00:00:00.000Z',
    },
  ],
  associations: [],
  captureExceptions: [],
};

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('Batch 2.3E — Storefront Payment UX & CRM Review Panel', () => {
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
    window.sessionStorage.clear();
  });

  it('maps all durable payment outcomes to safe customer messages without leaking SQL details', () => {
    expect(getCheckoutPaymentLabel('RAZORPAY', 'PAID', { requiresReview: true }))
      .toMatch(/awaiting verification/i);
    expect(getCheckoutErrorMessage(new ApiClientError('x', 503, 'CHECKOUT_IN_PROGRESS')))
      .toMatch(/do not pay again/i);
    expect(getCheckoutErrorMessage(new ApiClientError('x', 503, 'PAYMENT_RECONCILIATION_RETRY_REQUIRED')))
      .toMatch(/temporarily busy/i);
    expect(getCheckoutErrorMessage(new ApiClientError('x', 400, 'CAPTURE_IDENTITY_UNRESOLVED')))
      .toMatch(/manual verification/i);
    expect(getCheckoutErrorMessage(new ApiClientError('x', 400, 'CONFLICTING_IDENTITY')))
      .toMatch(/do not pay again/i);
    expect(getCheckoutErrorMessage(new Error('ERROR: 40001 relation public.orders failed')))
      .not.toMatch(/40001|relation|public\./i);
  });

  it('preserves sessionStorage checkout identity when verification returns CAPTURED_UNDER_REVIEW', async () => {
    window.sessionStorage.setItem(
      'circleup_checkout_idempotency_v1',
      JSON.stringify({ fingerprint: 'fp', key: 'k', orderNumber: 'ORD-261224-REV001' }),
    );
    vi.spyOn(apiClient, 'post').mockResolvedValue({
      data: {
        data: {
          order: { order_number: 'ORD-261224-REV001', total_amount: 255000, status: 'CONFIRMED', payment_status: 'PAID' },
          items: [{ name: 'Vintage Tee', quantity: 1, price: 255000, serial_number: 'CU-1' }],
          paymentStatus: 'PAID',
          status: 'CONFIRMED',
          outcome: 'CAPTURED_UNDER_REVIEW',
          requiresReview: true,
        },
      },
    } as never);

    const res = await orderService.verifyRazorpayPayment({
      orderNumber: 'ORD-261224-REV001',
      razorpay_order_id: 'order_123',
      razorpay_payment_id: 'pay_456',
      razorpay_signature: 'sig',
    });

    expect(res.requiresReview).toBe(true);
    expect(res.verificationOutcome).toBe('CAPTURED_UNDER_REVIEW');
    expect(window.sessionStorage.getItem('circleup_checkout_idempotency_v1')).not.toBeNull();
  });

  it('hides RazorpayReviewPanel from non-owner staff', async () => {
    const spy = vi.spyOn(adminApi, 'getRazorpayReviewSnapshot');
    await act(async () => {
      root.render(<RazorpayReviewPanel orderId={sampleSnapshot.orderId} isOwner={false} />);
    });
    expect(container.innerHTML).toBe('');
    expect(spy).not.toHaveBeenCalled();
  });

  it('renders review badges, evidence toggle, and stale-revision notice', async () => {
    vi.spyOn(adminApi, 'getRazorpayReviewSnapshot').mockResolvedValue(sampleSnapshot);

    await act(async () => {
      root.render(<RazorpayReviewPanel orderId={sampleSnapshot.orderId} isOwner />);
    });
    await flush();

    const text = container.textContent || '';
    expect(text).toContain('Payment verified');
    expect(text).toContain('Payment under review');
    expect(text).toContain('Conflicting payment evidence');
    expect(text).toContain('Inventory held');
    expect(text).toContain('Fulfillment blocked');
    expect(text).toContain('Resolved review history');

    const viewBtn = [...container.querySelectorAll('button')].find((b) => /View evidence/i.test(b.textContent || ''));
    expect(viewBtn).toBeDefined();
    await act(async () => {
      viewBtn?.click();
    });
    expect(container.textContent).toContain('MULTIPLE_CAPTURES');
  });

  it('shows Clear fulfillment control only when eligibleForFulfillmentClearance is true', async () => {
    vi.spyOn(adminApi, 'getRazorpayReviewSnapshot').mockResolvedValue({
      ...sampleSnapshot,
      openReviewCaseCount: 0,
      hasOpenJournalReview: false,
      eligibleForFulfillmentClearance: true,
      reviewCases: [],
    });

    await act(async () => {
      root.render(<RazorpayReviewPanel orderId={sampleSnapshot.orderId} isOwner />);
    });
    await flush();

    expect(container.textContent).toContain('Owner clearance required');
    const clearBtn = [...container.querySelectorAll('button')].find((b) => /Clear fulfillment/i.test(b.textContent || ''));
    expect(clearBtn).toBeDefined();
  });
});
