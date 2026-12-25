import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../src/config/env.js';
import { orderService } from '../../src/modules/orders/order.service.js';
import { adminOrderService } from '../../src/services/adminOrder.service.js';
import * as supabaseService from '../../src/services/supabase.service.js';
import {
  providerReceipt,
  setRazorpayGatewayClientForTesting,
  type IRazorpayGatewayClient,
} from '../../src/services/razorpay.service.js';

const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const BOUND_ORDER_ID = '22222222-2222-4222-8222-222222222222';
const UNBOUND_ORDER_ID = '33333333-3333-4333-8333-333333333333';
const COD_CANCELLED_ID = '44444444-4444-4444-8444-444444444444';
const OWNER_ID = '55555555-5555-4555-8555-555555555555';

const BOUND_ORDER_NUMBER = 'ORD-261224-UFXNVBTZSYNCY800000000000000';
const BOUND_RZP_ORDER_ID = 'order_UFxNVbTZsYNCY8';
const UNBOUND_ORDER_NUMBER = 'ORD-261224-UNCERTAIN0000000000000000000';

const ownerActor = {
  userId: OWNER_ID,
  email: 'owner@example.invalid',
  role: 'owner' as const,
  name: 'Owner',
  permissions: ['*'],
};

function makeGateway(overrides: Partial<IRazorpayGatewayClient> = {}): IRazorpayGatewayClient {
  return {
    createOrder: vi.fn(async () => {
      throw new Error('createOrder MUST NOT be called');
    }),
    fetchOrder: vi.fn(async () => null),
    fetchOrderByReceipt: vi.fn(async () => null),
    fetchOrderPayments: vi.fn(async () => []),
    fetchPayment: vi.fn(async () => null),
    fetchPaymentRefunds: vi.fn(async () => {
      throw new Error('fetchPaymentRefunds MUST NOT be called');
    }),
    ...overrides,
  };
}

function makeSnapshot(orderId: string, orderNumber: string, razorpayOrderId: string | null) {
  return {
    orderId,
    orderNumber,
    paymentMethod: 'RAZORPAY',
    razorpayMode: 'test',
    orderStatus: 'PENDING',
    paymentStatus: 'PENDING',
    totalAmountPaise: 44000,
    amountPaidPaise: 0,
    razorpayOrderId,
    razorpayPaymentId: null,
    gatewayReviewReason: razorpayOrderId ? null : 'UNCERTAIN',
    isPaymentUnresolved: false,
    isReservationHeld: false,
    reservationHeldReason: null,
    openReviewCaseCount: 0,
    activeHoldCount: 0,
    activeHoldIds: [],
    holdRevision: 0,
    hasActiveHold: false,
    hasOpenJournalReview: false,
    hasBlockingAssociation: false,
    hasCaptureException: false,
    fulfillmentBlocked: false,
    manualReconciliationRequired: !razorpayOrderId,
    eligibleForFulfillmentClearance: false,
    reviewCases: [],
    holds: [],
    observations: [],
    associations: [],
    captureExceptions: [],
  };
}

describe('Customer visibility, safe payment resume & Owner reconciliation next steps', () => {
  const savedEnv = {
    RAZORPAY_ENABLED: env.RAZORPAY_ENABLED,
    RAZORPAY_MODE: env.RAZORPAY_MODE,
    RAZORPAY_KEY_ID: env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: env.RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET: env.RAZORPAY_WEBHOOK_SECRET,
    VERCEL_ENV: env.VERCEL_ENV,
  };

  beforeEach(() => {
    env.RAZORPAY_ENABLED = true;
    env.RAZORPAY_MODE = 'test';
    env.RAZORPAY_KEY_ID = 'rzp_test_fixture12345';
    env.RAZORPAY_KEY_SECRET = 'fixture-secret-key-only';
    env.RAZORPAY_WEBHOOK_SECRET = 'fixture-webhook-secret-only';
    env.VERCEL_ENV = 'development';
    vi.spyOn(supabaseService, 'isSupabaseConfigured').mockReturnValue(true);
  });

  afterEach(() => {
    Object.assign(env, savedEnv);
    setRazorpayGatewayClientForTesting(null);
    vi.restoreAllMocks();
  });

  it('returns bound pending ₹440 Razorpay, unbound UNCERTAIN Razorpay, and cancelled COD CU-32197 orders for the customer', async () => {
    const prodLikeRows = [
      {
        id: BOUND_ORDER_ID,
        order_number: BOUND_ORDER_NUMBER,
        customer_id: CUSTOMER_ID,
        customer_name: 'Buyer',
        customer_email: 'buyer@example.invalid',
        customer_phone: '9000000001',
        status: 'PENDING',
        payment_status: 'PENDING',
        payment_method: 'RAZORPAY',
        razorpay_order_id: BOUND_RZP_ORDER_ID,
        razorpay_mode: 'test',
        total_amount: 44000,
        subtotal: 35000,
        shipping_amount: 9000,
        order_requires_review: false,
        order_items: [],
        fulfillments: [],
        created_at: '2026-12-24T10:00:00.000Z',
      },
      {
        id: UNBOUND_ORDER_ID,
        order_number: UNBOUND_ORDER_NUMBER,
        customer_id: CUSTOMER_ID,
        customer_name: 'Buyer',
        customer_email: 'buyer@example.invalid',
        customer_phone: '9000000001',
        status: 'PENDING',
        payment_status: 'PENDING',
        payment_method: 'RAZORPAY',
        razorpay_order_id: null,
        razorpay_review_reason: 'UNCERTAIN',
        razorpay_mode: 'test',
        total_amount: 89000,
        subtotal: 80000,
        shipping_amount: 9000,
        order_requires_review: true,
        order_items: [],
        fulfillments: [],
        created_at: '2026-12-24T09:00:00.000Z',
      },
      {
        id: COD_CANCELLED_ID,
        order_number: 'CU-32197',
        customer_id: CUSTOMER_ID,
        customer_name: 'Buyer',
        customer_email: 'buyer@example.invalid',
        customer_phone: '9000000001',
        status: 'CANCELLED',
        payment_status: 'PENDING',
        payment_method: 'CASH_ON_DELIVERY',
        total_amount: 120000,
        subtotal: 120000,
        shipping_amount: 0,
        order_requires_review: false,
        order_items: [],
        fulfillments: [],
        created_at: '2026-11-20T09:00:00.000Z',
      },
    ];

    const chain = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      range: async () => ({ data: prodLikeRows, error: null, count: prodLikeRows.length }),
    };
    vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ from: () => chain } as never);

    const res = await orderService.listCustomerOrders(CUSTOMER_ID, { page: 1, limit: 20 });
    expect(res.orders).toHaveLength(3);
    expect(res.orders.map((o) => o.orderNumber)).toEqual([
      BOUND_ORDER_NUMBER,
      UNBOUND_ORDER_NUMBER,
      'CU-32197',
    ]);
    expect(res.orders[0].razorpayOrderId).toBe(BOUND_RZP_ORDER_ID);
    expect(res.orders[0].requiresReview).toBe(false);
    expect(res.orders[1].razorpayOrderId).toBeNull();
    expect(res.orders[1].requiresReview).toBe(true);
    expect(res.orders[2].status).toBe('CANCELLED');
  });

  it('resumes bound eligible pending Razorpay order without creating a new order or reservation, and blocks UNCERTAIN orders', async () => {
    const gateway = makeGateway();
    setRazorpayGatewayClientForTesting(gateway);

    const boundRow = {
      id: BOUND_ORDER_ID,
      order_number: BOUND_ORDER_NUMBER,
      customer_id: CUSTOMER_ID,
      status: 'PENDING',
      payment_status: 'PENDING',
      payment_method: 'RAZORPAY',
      razorpay_mode: 'test',
      razorpay_order_id: BOUND_RZP_ORDER_ID,
      razorpay_payment_id: null,
      razorpay_review_reason: null,
      is_payment_unresolved: false,
      is_reservation_held: false,
      reservation_held_reason: null,
      order_requires_review: false,
      total_amount: 44000,
      fulfillments: [],
    };
    const unboundRow = {
      ...boundRow,
      id: UNBOUND_ORDER_ID,
      order_number: UNBOUND_ORDER_NUMBER,
      razorpay_order_id: null,
      razorpay_review_reason: 'UNCERTAIN',
      order_requires_review: true,
    };

    const rpc = vi.fn();
    const makeClient = (row: Record<string, unknown> | null) => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: row, error: null }),
            }),
          }),
        }),
      }),
      rpc,
    });

    vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue(makeClient(boundRow) as never);
    const resumed = await orderService.resumeCustomerPayment(BOUND_ORDER_NUMBER, CUSTOMER_ID);
    expect(resumed.razorpay.orderId).toBe(BOUND_RZP_ORDER_ID);
    expect(resumed.razorpay.amount).toBe(44000);
    expect(gateway.createOrder).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();

    vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue(makeClient(unboundRow) as never);
    await expect(orderService.resumeCustomerPayment(UNBOUND_ORDER_NUMBER, CUSTOMER_ID)).rejects.toMatchObject({
      code: 'PAYMENT_RESUME_UNAVAILABLE',
      statusCode: 409,
    });

    vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue(makeClient(null) as never);
    await expect(orderService.resumeCustomerPayment(BOUND_ORDER_NUMBER, '99999999-9999-4999-8999-999999999999')).rejects.toMatchObject({
      code: 'ORDER_NOT_FOUND',
      statusCode: 404,
    });
  });

  it('Check Razorpay Status reports actionable next steps, blocks unsafe cancel, and never initiates payments or refunds', async () => {
    const boundRow = {
      id: BOUND_ORDER_ID,
      order_number: BOUND_ORDER_NUMBER,
      status: 'PENDING',
      payment_method: 'RAZORPAY',
      payment_status: 'PENDING',
      razorpay_mode: 'test',
      razorpay_order_id: BOUND_RZP_ORDER_ID,
      razorpay_payment_id: null,
      total_amount: 44000,
      is_payment_unresolved: false,
      is_reservation_held: false,
    };
    const unboundRow = {
      ...boundRow,
      id: UNBOUND_ORDER_ID,
      order_number: UNBOUND_ORDER_NUMBER,
      razorpay_order_id: null,
    };

    const obsOk = {
      evidenceId: '66666666-6666-4666-8666-666666666666',
      recorded: true,
      duplicate: false,
      associationState: 'CONSISTENT_CLAIM',
      reviewRequired: false,
      caseId: null,
      reviewRevision: null,
    };

    const rpc = vi.fn(async (fn: string) => {
      if (fn === 'razorpay_record_order_observation') return { data: obsOk, error: null };
      if (fn === 'razorpay_admin_get_review_snapshot') return { data: makeSnapshot(BOUND_ORDER_ID, BOUND_ORDER_NUMBER, BOUND_RZP_ORDER_ID), error: null };
      return { data: true, error: null };
    });

    const gatewayOpen = makeGateway({
      fetchOrder: vi.fn(async () => ({
        id: BOUND_RZP_ORDER_ID,
        amount: 44000,
        currency: 'INR',
        receipt: providerReceipt(BOUND_ORDER_NUMBER),
        status: 'attempted',
      })),
      fetchOrderPayments: vi.fn(async () => [
        { id: 'pay_failed1', order_id: BOUND_RZP_ORDER_ID, amount: 44000, currency: 'INR', status: 'failed', captured: false },
      ]),
    });
    setRazorpayGatewayClientForTesting(gatewayOpen);
    vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: boundRow, error: null }) }) }) }),
      rpc,
    } as never);

    const openResult = await adminOrderService.checkRazorpayStatus(BOUND_ORDER_NUMBER, ownerActor);
    expect(openResult.outcome).toBe('ORDER_STILL_PAYABLE');
    expect(openResult.lookupMode).toBe('ORDER_ID_RECONCILIATION');
    expect(openResult.reservationRetained).toBe(true);
    expect(openResult.safeToCancel).toBe(false);
    expect(openResult.recommendedAction.length).toBeGreaterThan(10);
    expect(gatewayOpen.createOrder).not.toHaveBeenCalled();
    expect(gatewayOpen.fetchPaymentRefunds).not.toHaveBeenCalled();

    const gatewayMissing = makeGateway({ fetchOrderByReceipt: vi.fn(async () => null) });
    setRazorpayGatewayClientForTesting(gatewayMissing);
    vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: unboundRow, error: null }) }) }) }),
      rpc,
    } as never);

    const missingResult = await adminOrderService.checkRazorpayStatus(UNBOUND_ORDER_NUMBER, ownerActor);
    expect(missingResult.outcome).toBe('NO_PROVIDER_ORDER_FOUND');
    expect(missingResult.lookupMode).toBe('RECEIPT_RECONCILIATION');
    expect(missingResult.reservationRetained).toBe(true);
    expect(missingResult.safeToCancel).toBe(false);
    expect(missingResult.recommendedAction.length).toBeGreaterThan(10);
    expect(gatewayMissing.createOrder).not.toHaveBeenCalled();
    expect(gatewayMissing.fetchPaymentRefunds).not.toHaveBeenCalled();
  });

  it('cancelUnboundUncertainOrder binds receiptCheckId from server lookup, rejects failures, and aborts on concurrent order', async () => {
    const unboundRow = {
      id: UNBOUND_ORDER_ID,
      order_number: UNBOUND_ORDER_NUMBER,
      status: 'PENDING',
      payment_method: 'RAZORPAY',
      payment_status: 'PENDING',
      razorpay_mode: 'test',
      razorpay_order_id: null,
      razorpay_payment_id: null,
      razorpay_review_reason: 'UNCERTAIN',
    };
    const CHECK_UUID = '77777777-7777-4777-8777-777777777777';
    const REQ_UUID = '88888888-8888-4888-8888-888888888888';

    // 1. Failed/timed-out receipt lookup MUST NOT record clearance evidence or call cancellation RPC.
    const rpcFail = vi.fn();
    setRazorpayGatewayClientForTesting(makeGateway({
      fetchOrderByReceipt: vi.fn(async () => { throw new Error('timeout'); }),
    }));
    vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: unboundRow, error: null }) }) }) }),
      rpc: rpcFail,
    } as never);
    await expect(adminOrderService.cancelUnboundUncertainOrder(
      UNBOUND_ORDER_NUMBER,
      { requestId: REQ_UUID, reason: 'Owner checked dashboard thoroughly', idempotencyKey: 'k-timeout', dashboardVerifiedNoOrder: true },
      ownerActor,
    )).rejects.toMatchObject({ code: 'PAYMENT_PROVIDER_UNAVAILABLE', statusCode: 503 });
    expect(rpcFail).not.toHaveBeenCalled();

    // 2. Concurrent provider order found MUST abort cancellation without recording empty receipt check.
    const rpcRace = vi.fn();
    setRazorpayGatewayClientForTesting(makeGateway({
      fetchOrderByReceipt: vi.fn(async () => ({
        id: 'order_concurrent_race',
        amount: 44000,
        currency: 'INR',
        receipt: providerReceipt(UNBOUND_ORDER_NUMBER),
        status: 'created',
      })),
    }));
    vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: unboundRow, error: null }) }) }) }),
      rpc: rpcRace,
    } as never);
    await expect(adminOrderService.cancelUnboundUncertainOrder(
      UNBOUND_ORDER_NUMBER,
      { requestId: REQ_UUID, reason: 'Owner checked dashboard thoroughly', idempotencyKey: 'k-race', dashboardVerifiedNoOrder: true },
      ownerActor,
    )).rejects.toMatchObject({ code: 'PAYMENT_ACTIVITY_REQUIRES_REVIEW', statusCode: 409 });
    expect(rpcRace).not.toHaveBeenCalled();

    // 3. Clean empty receipt lookup records server receiptCheckId and passes it to cancellation RPC.
    const rpcOk = vi.fn(async (fn: string) => {
      if (fn === 'razorpay_record_empty_receipt_check') {
        return { data: { receiptCheckId: CHECK_UUID }, error: null };
      }
      if (fn === 'razorpay_owner_cancel_unbound_uncertain_order') {
        return {
          data: {
            outcome: 'CANCELLED',
            classification: 'OWNER_AUTHORIZED_RISK_ACCEPTANCE',
            duplicate: false,
            refund_required: false,
            restored_items_count: 1,
            order: { ...unboundRow, status: 'CANCELLED', total_amount: 44000, subtotal: 35000, shipping_amount: 9000, customer_name: 'Buyer', customer_email: 'b@example.invalid', customer_phone: '9000000001' },
            order_items: [],
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });
    setRazorpayGatewayClientForTesting(makeGateway({ fetchOrderByReceipt: vi.fn(async () => null) }));
    vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: unboundRow, error: null }) }) }) }),
      rpc: rpcOk,
    } as never);

    const res = await adminOrderService.cancelUnboundUncertainOrder(
      UNBOUND_ORDER_NUMBER,
      { requestId: REQ_UUID, reason: 'Owner verified zero orders in Dashboard', idempotencyKey: 'k-ok', dashboardVerifiedNoOrder: true },
      ownerActor,
    );
    expect(res.outcome).toBe('CANCELLED');
    expect(res.classification).toBe('OWNER_AUTHORIZED_RISK_ACCEPTANCE');
    expect(res.receiptCheckId).toBe(CHECK_UUID);
    expect(res.refundRequired).toBe(false);
    expect(rpcOk).toHaveBeenNthCalledWith(1, 'razorpay_record_empty_receipt_check', expect.objectContaining({
      p_matching_orders_count: 0,
      p_lookup_complete: true,
    }));
    expect(rpcOk).toHaveBeenNthCalledWith(2, 'razorpay_owner_cancel_unbound_uncertain_order', expect.objectContaining({
      p_request_id: REQ_UUID,
      p_attestation_evidence: expect.objectContaining({
        classification: 'OWNER_AUTHORIZED_RISK_ACCEPTANCE',
        receiptCheckId: CHECK_UUID,
        dashboardVerifiedNoOrder: true,
      }),
    }));
  });
});
