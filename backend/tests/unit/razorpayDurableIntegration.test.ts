import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import {
  razorpayOrderObservationResultSchema,
  razorpayPaymentObservationResultSchema,
  razorpayProviderOrderSchema,
  razorpayProviderPaymentSchema,
  razorpayUnboundCaptureExceptionResultSchema,
} from '@circleup/shared';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { emailService } from '../../src/services/email.service.js';
import { adminOrderService } from '../../src/services/adminOrder.service.js';
import { orderService } from '../../src/modules/orders/order.service.js';
import * as supabaseService from '../../src/services/supabase.service.js';
import {
  bindRazorpayOrder,
  buildOrderObservationKey,
  buildPaymentObservationKey,
  computeOrderEvidenceFingerprintHex,
  computePaymentEvidenceFingerprintHex,
  providerReceipt,
  reconcileRazorpayOrder,
  recordOrderObservation,
  recordPaymentObservation,
  setRazorpayGatewayClientForTesting,
  toPostgresByteaHex,
  type IRazorpayGatewayClient,
} from '../../src/services/razorpay.service.js';

const ORDER_ID_UUID = '11111111-1111-4111-8111-111111111111';
const OBS_ID_UUID = '22222222-2222-4222-8222-222222222222';
const CASE_ID_UUID = '33333333-3333-4333-8333-333333333333';
const ORDER_NUMBER = 'ORD-261224-0123456789ABCDEF0123456789ABCDEF';
const PROVIDER_ORDER_ID = 'order_TestOrder001';
const PAYMENT_ID_1 = 'pay_TestPay001';
const PAYMENT_ID_2 = 'pay_TestPay002';
const TEST_KEY_SECRET = 'synthetic-test-key-secret-fixture-only';
const TEST_WEBHOOK_SECRET = 'synthetic-test-webhook-secret-fixture-only';

function hmacHex(secret: string, value: string | Buffer): string {
  return createHmac('sha256', secret).update(value).digest('hex');
}

function makeGatewayMock(overrides: Partial<IRazorpayGatewayClient> = {}): IRazorpayGatewayClient {
  return {
    createOrder: vi.fn(async (input) => ({
      id: PROVIDER_ORDER_ID,
      amount: input.amountPaise,
      currency: 'INR',
      receipt: providerReceipt(input.internalOrderNumber),
      status: 'created',
    })),
    fetchPayment: vi.fn(async () => null),
    fetchOrder: vi.fn(async () => null),
    fetchOrderByReceipt: vi.fn(async () => null),
    fetchOrderPayments: vi.fn(async () => []),
    createRefund: vi.fn(async () => {
      throw new Error('Unexpected refund call');
    }),
    fetchPaymentRefunds: vi.fn(async () => []),
    ...overrides,
  };
}

function makeFreshOrderObs(overrides: Record<string, unknown> = {}) {
  return {
    recorded: true,
    duplicate: false,
    associationState: 'CONSISTENT_CLAIM',
    reviewRequired: false,
    reviewRevision: null,
    evidenceId: OBS_ID_UUID,
    caseId: null,
    ...overrides,
  };
}

function makeFreshPaymentObs(overrides: Record<string, unknown> = {}) {
  return {
    recorded: true,
    duplicate: false,
    associationState: 'CONSISTENT_CLAIM',
    reviewRequired: false,
    reviewRevision: null,
    observationId: OBS_ID_UUID,
    caseId: null,
    ...overrides,
  };
}

function makeDuplicatePaymentObs(overrides: Record<string, unknown> = {}) {
  return {
    recorded: false,
    duplicate: true,
    observationState: 'CLAIMED',
    associationState: 'CONFLICT',
    currentAssociationMissing: false,
    reviewRequired: true,
    caseId: CASE_ID_UUID,
    reviewCaseId: CASE_ID_UUID,
    reviewRevision: 2,
    reviewCaseStatus: 'OPEN',
    observationId: OBS_ID_UUID,
    ...overrides,
  };
}

function makeCaptureLedgerResponse(overrides: Record<string, unknown> = {}) {
  return {
    fresh: true,
    requiresReview: false,
    order: {
      order_number: ORDER_NUMBER,
      customer_name: 'Aarav Test',
      customer_email: 'aarav@example.com',
      customer_phone: '+919876543210',
      shipping_address: { addressLine: '1 MG Road', city: 'Bengaluru', state: 'KA', postalCode: '560001' },
      created_at: '2026-12-24T00:00:00.000Z',
      subtotal: 255000,
      discount_amount: 0,
      shipping_amount: 0,
      total_amount: 255000,
      status: 'CONFIRMED',
      payment_status: 'PAID',
    },
    items: [{ name: 'Vintage Jacket', quantity: 1, price: 255000, size: 'M' }],
    ...overrides,
  };
}

describe('Batch 2.3B — Durable Razorpay Backend Integration', () => {
  const app = createApp();
  const originalEnv = { ...env };

  beforeEach(() => {
    Object.assign(env, {
      NODE_ENV: 'test',
      VERCEL_ENV: 'preview',
      SUPABASE_URL: 'https://circleup-qa.invalid',
      SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role-key-for-unit-tests',
      RAZORPAY_ENABLED: true,
      RAZORPAY_MODE: 'test',
      RAZORPAY_KEY_ID: 'rzp_test_synthetic_fixture_only',
      RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
      RAZORPAY_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      STOREFRONT_CHECKOUT_ENABLED: true,
      MONETARY_RECONCILIATION_VERIFIED: true,
    });
  });

  afterEach(() => {
    Object.assign(env, originalEnv);
    env.VERCEL_ENV = originalEnv.VERCEL_ENV;
    env.RAZORPAY_KEY_ID = originalEnv.RAZORPAY_KEY_ID;
    env.RAZORPAY_KEY_SECRET = originalEnv.RAZORPAY_KEY_SECRET;
    env.RAZORPAY_WEBHOOK_SECRET = originalEnv.RAZORPAY_WEBHOOK_SECRET;
    setRazorpayGatewayClientForTesting(null);
    supabaseService.resetSupabaseClientForTesting();
    vi.restoreAllMocks();
  });

  describe('Phase 2: Shared Zod evidence contracts', () => {
    it('validates provider orders and payments and rejects malformed responses', () => {
      expect(razorpayProviderOrderSchema.safeParse({
        id: PROVIDER_ORDER_ID,
        amount: 255000,
        currency: 'INR',
        receipt: providerReceipt(ORDER_NUMBER),
        status: 'created',
      }).success).toBe(true);

      expect(razorpayProviderOrderSchema.safeParse({
        id: 'bad_order_id',
        amount: 255000,
        currency: 'INR',
        receipt: 'r1',
        status: 'created',
      }).success).toBe(false);

      expect(razorpayProviderOrderSchema.safeParse({
        id: PROVIDER_ORDER_ID,
        amount: 255.5,
        currency: 'INR',
        receipt: 'r1',
        status: 'created',
      }).success).toBe(false);

      expect(razorpayProviderPaymentSchema.safeParse({
        id: PAYMENT_ID_1,
        order_id: PROVIDER_ORDER_ID,
        amount: 255000,
        currency: 'INR',
        status: 'captured',
        captured: true,
      }).success).toBe(true);

      expect(razorpayProviderPaymentSchema.safeParse({
        id: PAYMENT_ID_1,
        order_id: PROVIDER_ORDER_ID,
        amount: -1,
        currency: 'INR',
        status: 'captured',
      }).success).toBe(false);
    });

    it('keeps historical observationState distinct from associationState and review state', () => {
      const parsedOrderFresh = razorpayOrderObservationResultSchema.parse(makeFreshOrderObs());
      expect(parsedOrderFresh.recorded).toBe(true);

      const parsedPayDup = razorpayPaymentObservationResultSchema.parse(makeDuplicatePaymentObs());
      expect(parsedPayDup.duplicate).toBe(true);
      if (parsedPayDup.duplicate) {
        expect(parsedPayDup.observationState).toBe('CLAIMED');
        expect(parsedPayDup.associationState).toBe('CONFLICT');
        expect(parsedPayDup.reviewCaseStatus).toBe('OPEN');
      }

      const unbound = razorpayUnboundCaptureExceptionResultSchema.parse({
        fresh: false,
        duplicate: false,
        requiresReview: true,
        reconciliationRequired: true,
        reason: 'CAPTURE_IDENTITY_UNRESOLVED',
      });
      expect(unbound.reason).toBe('CAPTURE_IDENTITY_UNRESOLVED');
    });
  });

  describe('Phase 3: Observation keys, fingerprints, and 11/12-arg RPC wrappers', () => {
    it('produces deterministic observation keys and canonical 32-byte fingerprints without sensitive fields', () => {
      const key1 = buildOrderObservationKey({
        mode: 'test',
        source: 'CREATE_RESPONSE',
        orderNumber: ORDER_NUMBER,
        providerOrderId: PROVIDER_ORDER_ID,
        bindingOutcome: 'CREATED_UNBOUND',
        providerStatus: 'created',
      });
      const key2 = buildOrderObservationKey({
        mode: 'test',
        source: 'CREATE_RESPONSE',
        orderNumber: ORDER_NUMBER,
        providerOrderId: PROVIDER_ORDER_ID,
        bindingOutcome: 'CREATED_UNBOUND',
        providerStatus: 'created',
      });
      const keyDifferentOutcome = buildOrderObservationKey({
        mode: 'test',
        source: 'CREATE_RESPONSE',
        orderNumber: ORDER_NUMBER,
        providerOrderId: PROVIDER_ORDER_ID,
        bindingOutcome: 'BIND_FAILED',
        providerStatus: 'created',
      });
      expect(key1).toBe(key2);
      expect(key1).not.toBe(keyDifferentOutcome);
      expect(key1.length).toBeLessThanOrEqual(200);

      const fp1 = computeOrderEvidenceFingerprintHex({
        mode: 'test',
        orderNumber: ORDER_NUMBER,
        providerOrderId: PROVIDER_ORDER_ID,
        receipt: providerReceipt(ORDER_NUMBER),
        amountPaise: 255000,
        currency: 'INR',
        providerStatus: 'created',
        source: 'CREATE_RESPONSE',
        bindingOutcome: 'CREATED_UNBOUND',
      });
      const fpChanged = computeOrderEvidenceFingerprintHex({
        mode: 'test',
        orderNumber: ORDER_NUMBER,
        providerOrderId: PROVIDER_ORDER_ID,
        receipt: providerReceipt(ORDER_NUMBER),
        amountPaise: 254999,
        currency: 'INR',
        providerStatus: 'created',
        source: 'CREATE_RESPONSE',
        bindingOutcome: 'CREATED_UNBOUND',
      });
      expect(fp1).toMatch(/^[0-9a-f]{64}$/);
      expect(fp1).not.toBe(fpChanged);
      expect(toPostgresByteaHex(fp1)).toBe(`\\x${fp1}`);

      const payKey1 = buildPaymentObservationKey({
        mode: 'test',
        source: 'SIGNED_WEBHOOK',
        orderNumber: ORDER_NUMBER,
        providerOrderId: PROVIDER_ORDER_ID,
        paymentId: PAYMENT_ID_1,
        providerStatus: 'captured',
        eventId: 'evt_1',
      });
      const payKey2 = buildPaymentObservationKey({
        mode: 'test',
        source: 'SIGNED_WEBHOOK',
        orderNumber: ORDER_NUMBER,
        providerOrderId: PROVIDER_ORDER_ID,
        paymentId: PAYMENT_ID_1,
        providerStatus: 'captured',
        eventId: 'evt_2',
      });
      expect(payKey1).not.toBe(payKey2);

      const payFp1 = computePaymentEvidenceFingerprintHex({
        mode: 'test',
        orderNumber: ORDER_NUMBER,
        providerOrderId: PROVIDER_ORDER_ID,
        paymentId: PAYMENT_ID_1,
        paymentOrderId: PROVIDER_ORDER_ID,
        amountPaise: 255000,
        currency: 'INR',
        providerStatus: 'captured',
        captured: true,
        source: 'SIGNED_WEBHOOK',
      });
      const payFpMismatch = computePaymentEvidenceFingerprintHex({
        mode: 'test',
        orderNumber: ORDER_NUMBER,
        providerOrderId: PROVIDER_ORDER_ID,
        paymentId: PAYMENT_ID_1,
        paymentOrderId: 'order_Other999',
        amountPaise: 255000,
        currency: 'INR',
        providerStatus: 'captured',
        captured: true,
        source: 'SIGNED_WEBHOOK',
      });
      expect(payFp1).not.toBe(payFpMismatch);
    });

    it('passes all 11 args to razorpay_record_order_observation and all 12 args to razorpay_record_payment_observation', async () => {
      const rpc = vi.fn(async (fnName: string) => {
        if (fnName === 'razorpay_record_order_observation') {
          return { data: makeFreshOrderObs(), error: null };
        }
        return { data: makeFreshPaymentObs(), error: null };
      });
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);

      const ordRes = await recordOrderObservation({
        mode: 'test',
        orderNumber: ORDER_NUMBER,
        providerOrderId: PROVIDER_ORDER_ID,
        receipt: providerReceipt(ORDER_NUMBER),
        amountPaise: 255000,
        currency: 'INR',
        providerStatus: 'created',
        source: 'CREATE_RESPONSE',
        bindingOutcome: 'CREATED_UNBOUND',
      });
      expect(ordRes.ok).toBe(true);
      expect(Object.keys(rpc.mock.calls[0]?.[1] as Record<string, unknown>)).toHaveLength(11);
      expect((rpc.mock.calls[0]?.[1] as Record<string, unknown>).p_evidence_fingerprint).toMatch(/^\\x[0-9a-f]{64}$/);

      const payRes = await recordPaymentObservation({
        mode: 'test',
        orderNumber: ORDER_NUMBER,
        providerOrderId: PROVIDER_ORDER_ID,
        paymentId: PAYMENT_ID_1,
        paymentOrderId: 'order_Mismatch999',
        amountPaise: 100000,
        currency: 'USD',
        providerStatus: 'authorized',
        captured: false,
        source: 'BROWSER_VERIFICATION',
      });
      expect(payRes.ok).toBe(true);
      const payArgs = rpc.mock.calls[1]?.[1] as Record<string, unknown>;
      expect(Object.keys(payArgs)).toHaveLength(12);
      expect(payArgs.p_payment_order_id).toBe('order_Mismatch999');
      expect(payArgs.p_amount_paise).toBe(100000);
      expect(payArgs.p_currency).toBe('USD');
      expect(payArgs.p_captured).toBe(false);
    });
  });

  describe('Phase 4: Bounded database serialization retries', () => {
    it('retries SQLSTATE 40001 up to 3 attempts and succeeds when a retry commits', async () => {
      let calls = 0;
      const sleep = vi.fn(async () => undefined);
      const result = await supabaseService.executeRpcWithSerializationRetry(
        async () => {
          calls++;
          if (calls < 3) {
            return { data: null, error: { code: '40001', message: 'CANDIDATE_SET_CHANGED_RETRY_REQUIRED' } };
          }
          return { data: { ok: true }, error: null };
        },
        { baseDelayMs: 10, maxDelayMs: 40, sleep, random: () => 0.5 },
      );

      expect(calls).toBe(3);
      expect(result.retryExhausted).toBe(false);
      expect(result.data).toEqual({ ok: true });
      expect(sleep).toHaveBeenCalledTimes(2);
    });

    it('stops after 3 attempts and marks retryExhausted when 40001 persists', async () => {
      let calls = 0;
      const result = await supabaseService.executeRpcWithSerializationRetry(
        async () => {
          calls++;
          return { data: null, error: { code: '40001', message: 'CANDIDATE_SET_CHANGED_RETRY_REQUIRED' } };
        },
        { maxAttempts: 10, baseDelayMs: 0, maxDelayMs: 0 },
      );

      expect(calls).toBe(3);
      expect(result.retryExhausted).toBe(true);
      expect(result.error?.code).toBe('40001');
    });

    it('never retries invalid inputs, auth failures, conflicting decisions, or REVIEW_REFRESH_REQUIRED', async () => {
      const nonRetryable = [
        { code: '22023', message: 'Invalid provider-order observation' },
        { code: '42501', message: 'An active Owner is required' },
        { code: 'P0001', message: 'Review case has a conflicting resolution' },
        { code: 'P0001', message: 'REVIEW_REFRESH_REQUIRED' },
      ];
      for (const err of nonRetryable) {
        let calls = 0;
        const result = await supabaseService.executeRpcWithSerializationRetry(async () => {
          calls++;
          return { data: null, error: err };
        });
        expect(calls).toBe(1);
        expect(result.retryExhausted).toBe(false);
        expect(result.error).toEqual(err);
      }
    });
  });

  describe('Phase 5: Order creation and binding recovery', () => {
    const baseCheckoutPayload = {
      customer: { name: 'Aarav Test', email: 'aarav@example.com', phone: '+919876543210' },
      shippingAddress: { addressLine: '1 MG Road', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001', country: 'India' },
      items: [{ serialNumber: 'CU-001', quantity: 1 }],
      paymentMethod: 'RAZORPAY' as const,
      idempotencyKey: 'idemp-durable-test-001',
    };

    const checkoutRpcRow = {
      initiateProvider: true,
      creationToken: ORDER_ID_UUID,
      providerOrderId: null,
      id: ORDER_ID_UUID,
      orderNumber: ORDER_NUMBER,
      customerId: null,
      customer: baseCheckoutPayload.customer,
      shippingAddress: baseCheckoutPayload.shippingAddress,
      items: [{
        productId: 'prod-1',
        serialNumber: 'CU-001',
        name: 'Vintage Jacket',
        price: 255000,
        quantity: 1,
        size: 'M',
        image: '',
      }],
      subtotal: 255000,
      discount: 0,
      deliveryFee: 0,
      totalAmount: 255000,
      status: 'PENDING' as const,
      paymentMethod: 'RAZORPAY' as const,
      paymentStatus: 'PENDING' as const,
      createdAt: '2026-12-24T00:00:00.000Z',
    };

    it('records CREATE_RESPONSE observation, binds provider order, and returns checkout modal payload on clean path', async () => {
      vi.spyOn(supabaseService, 'executeStorefrontCheckoutRpc').mockResolvedValue(checkoutRpcRow);
      const rpc = vi.fn(async (fnName: string) => {
        if (fnName === 'razorpay_record_order_observation') return { data: makeFreshOrderObs(), error: null };
        if (fnName === 'checkout_bind_razorpay') return { data: true, error: null };
        return { data: true, error: null };
      });
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);
      const gateway = makeGatewayMock();
      setRazorpayGatewayClientForTesting(gateway);

      const res = await orderService.createOrderSupabase(baseCheckoutPayload);
      expect(res.razorpay?.orderId).toBe(PROVIDER_ORDER_ID);
      expect(gateway.createOrder).toHaveBeenCalledTimes(1);
      expect(rpc).toHaveBeenCalledWith('razorpay_record_order_observation', expect.objectContaining({
        p_source: 'CREATE_RESPONSE',
        p_binding_outcome: 'CREATED_UNBOUND',
      }));
      expect(rpc).toHaveBeenCalledWith('checkout_bind_razorpay', expect.objectContaining({
        p_razorpay_order_id: PROVIDER_ORDER_ID,
      }));
    });

    it.each(['authorized', 'captured', 'failed'] as const)('retries the bound order safely after %s', async (status) => {
      vi.spyOn(supabaseService, 'executeStorefrontCheckoutRpc').mockResolvedValue({
        ...checkoutRpcRow, initiateProvider: false, providerOrderId: PROVIDER_ORDER_ID,
      });
      const rpc = vi.fn(async () => ({ data: makeFreshOrderObs(), error: null }));
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);
      const gateway = makeGatewayMock({
        fetchOrder: vi.fn(async () => ({
          id: PROVIDER_ORDER_ID, amount: 255000, currency: 'INR', receipt: providerReceipt(ORDER_NUMBER),
          status: status === 'captured' ? 'paid' : 'attempted',
        })),
        fetchOrderPayments: vi.fn(async () => [{
          id: PAYMENT_ID_1, order_id: PROVIDER_ORDER_ID, amount: 255000,
          currency: 'INR', status, captured: status === 'captured',
        }]),
      });
      setRazorpayGatewayClientForTesting(gateway);
      const result = orderService.createOrderSupabase(baseCheckoutPayload);
      if (status === 'failed') {
        await expect(result).resolves.toMatchObject({ orderNumber: ORDER_NUMBER, razorpay: { orderId: PROVIDER_ORDER_ID } });
      } else {
        await expect(result).rejects.toMatchObject({ code: 'CHECKOUT_IN_PROGRESS' });
        expect(rpc).not.toHaveBeenCalled();
      }
      expect(gateway.createOrder).not.toHaveBeenCalled();
    });

    it('does not recreate provider order or expose modal when binding fails', async () => {
      vi.spyOn(supabaseService, 'executeStorefrontCheckoutRpc').mockResolvedValue(checkoutRpcRow);
      const rpc = vi.fn(async (fnName: string) => {
        if (fnName === 'razorpay_record_order_observation') return { data: makeFreshOrderObs(), error: null };
        if (fnName === 'checkout_bind_razorpay') return { data: null, error: { code: 'P0001', message: 'Provider binding rejected' } };
        if (fnName === 'checkout_flag_razorpay_review') return { data: true, error: null };
        return { data: null, error: null };
      });
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);
      const gateway = makeGatewayMock();
      setRazorpayGatewayClientForTesting(gateway);

      await expect(orderService.createOrderSupabase(baseCheckoutPayload))
        .rejects.toMatchObject({ code: 'CHECKOUT_IN_PROGRESS' });
      expect(gateway.createOrder).toHaveBeenCalledTimes(1);
      expect(rpc).toHaveBeenCalledWith('razorpay_record_order_observation', expect.objectContaining({
        p_binding_outcome: 'BIND_FAILED',
      }));
      expect(rpc).toHaveBeenCalledWith('checkout_flag_razorpay_review', expect.objectContaining({
        p_reason: 'UNCERTAIN',
      }));
    });

    it('does not recreate provider order on timeout and flags review', async () => {
      vi.spyOn(supabaseService, 'executeStorefrontCheckoutRpc').mockResolvedValue(checkoutRpcRow);
      const rpc = vi.fn(async () => ({ data: true, error: null }));
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);
      const gateway = makeGatewayMock({
        createOrder: vi.fn(async () => {
          throw new Error('AbortError: timeout');
        }),
      });
      setRazorpayGatewayClientForTesting(gateway);

      await expect(orderService.createOrderSupabase(baseCheckoutPayload))
        .rejects.toMatchObject({ code: 'CHECKOUT_IN_PROGRESS' });
      expect(gateway.createOrder).toHaveBeenCalledTimes(1);
      expect(rpc).toHaveBeenCalledWith('checkout_flag_razorpay_review', expect.objectContaining({
        p_reason: 'UNCERTAIN',
      }));
    });

    it('classifies bind ambiguity separately from explicit rejection', async () => {
      const rpc = vi.fn(async () => ({ data: null, error: { code: '08006', message: 'connection failure' } }));
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);
      const bindResult = await bindRazorpayOrder(ORDER_NUMBER, PROVIDER_ORDER_ID);
      expect(bindResult.bound).toBe(false);
      expect(bindResult.status).toBe('BIND_AMBIGUOUS');
    });
  });

  describe('Phase 6 & 7: Payment verification & webhooks', () => {
    const validOrderRecord = {
      id: ORDER_ID_UUID,
      orderNumber: ORDER_NUMBER,
      customerId: 'cust-1',
      paymentMethod: 'RAZORPAY',
      paymentStatus: 'PENDING',
      razorpayOrderId: PROVIDER_ORDER_ID,
      totalAmount: 255000,
    };

    it.each(['authorized', 'failed', 'captured'] as const)('only confirms a verified captured payment (%s)', async (status) => {
      const notify = vi.spyOn(emailService, 'sendOrderConfirmation').mockResolvedValue(true as never);
      vi.spyOn(emailService, 'sendOwnerOrderAlert').mockResolvedValue(true as never);
      vi.spyOn(orderService, 'getOrderByNumber').mockResolvedValue(validOrderRecord as never);
      vi.spyOn(orderService, 'verifyGuestAccessToken').mockReturnValue(true);
      setRazorpayGatewayClientForTesting(makeGatewayMock({
        fetchPayment: vi.fn(async () => ({
          id: PAYMENT_ID_1, order_id: PROVIDER_ORDER_ID, amount: 255000, currency: 'INR',
          status, captured: status === 'captured', notes: { internalOrderNumber: ORDER_NUMBER },
        })),
      }));
      const rpc = vi.fn(async (name: string) => ({
        data: name === 'razorpay_record_payment_observation' ? makeFreshPaymentObs({}) : makeCaptureLedgerResponse({}),
        error: null,
      }));
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);
      const response = await request(app).post('/api/v1/payments/razorpay/verify')
        .set('x-guest-order-token', orderService.issueGuestAccessToken(ORDER_NUMBER))
        .send({
          orderNumber: ORDER_NUMBER, razorpay_order_id: PROVIDER_ORDER_ID, razorpay_payment_id: PAYMENT_ID_1,
          razorpay_signature: hmacHex(TEST_KEY_SECRET, PROVIDER_ORDER_ID + '|' + PAYMENT_ID_1),
        });
      expect(response.status).toBe(status === 'captured' ? 200 : 400);
      expect(notify).toHaveBeenCalledTimes(status === 'captured' ? 1 : 0);
      expect(rpc.mock.calls.some(([name]) => name === 'checkout_record_razorpay')).toBe(status === 'captured');
    });

    it.each(['authorized', 'failed', 'captured'] as const)('reconciles %s before Owner cancellation', async (status) => {
      const gateway = makeGatewayMock({
        fetchOrder: vi.fn(async () => ({
          id: PROVIDER_ORDER_ID, amount: 255000, currency: 'INR', receipt: providerReceipt(ORDER_NUMBER),
          status: status === 'captured' ? 'paid' : 'attempted',
        })),
        fetchOrderPayments: vi.fn(async () => [{
          id: PAYMENT_ID_1, order_id: PROVIDER_ORDER_ID, amount: 255000,
          currency: 'INR', status, captured: status === 'captured',
        }]),
      });
      setRazorpayGatewayClientForTesting(gateway);
      const row = {
        order_number: ORDER_NUMBER, payment_method: 'RAZORPAY', payment_status: 'PENDING', status: 'PENDING',
        razorpay_mode: env.RAZORPAY_MODE, razorpay_order_id: PROVIDER_ORDER_ID, total_amount: 255000,
      };
      const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: row }) };
      const rpc = vi.fn(async (name: string) => {
        if (name === 'razorpay_record_payment_observation') return { data: makeFreshPaymentObs({}) };
        if (name === 'checkout_record_razorpay') return { data: makeCaptureLedgerResponse({}) };
        return { data: { outcome: status === 'captured' ? 'CANCELLED' : 'PAYMENT_REVIEW', order: row,
          refund_required: status === 'captured' } };
      });
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ from: () => chain, rpc } as never);
      const result = await adminOrderService.cancelOrder(ORDER_NUMBER, 'customer request', { userId: ORDER_ID_UUID } as never);
      expect(gateway.fetchOrderPayments).toHaveBeenCalledWith(PROVIDER_ORDER_ID);
      expect(rpc.mock.calls.map(([name]) => name)).toEqual(status === 'captured'
        ? ['razorpay_record_payment_observation', 'checkout_record_razorpay', 'admin_cancel_order'] : ['admin_cancel_order']);
      expect(result.refundRequired).toBe(status === 'captured');
    });

    it('suppresses confirmation notifications for review-flagged paid captures', async () => {
      const confirmSpy = vi.spyOn(emailService, 'sendOrderConfirmation').mockResolvedValue({ success: true } as never);
      const ownerSpy = vi.spyOn(emailService, 'sendOwnerOrderAlert').mockResolvedValue({ success: true } as never);
      vi.spyOn(orderService, 'getOrderByNumber').mockResolvedValue(validOrderRecord as never);
      setRazorpayGatewayClientForTesting(makeGatewayMock({
        fetchPayment: vi.fn(async () => ({
          id: PAYMENT_ID_1,
          order_id: PROVIDER_ORDER_ID,
          amount: 255000,
          currency: 'INR',
          status: 'captured',
          captured: true,
          notes: { internalOrderNumber: ORDER_NUMBER },
        })),
      }));
      const rpc = vi.fn(async (fnName: string) => {
        if (fnName === 'razorpay_record_payment_observation') {
          return { data: makeFreshPaymentObs({ reviewRequired: true, associationState: 'CONFLICT', caseId: CASE_ID_UUID, reviewRevision: 1 }), error: null };
        }
        return { data: makeCaptureLedgerResponse({ fresh: true, requiresReview: true }), error: null };
      });
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);

      const guestToken = orderService.issueGuestAccessToken(ORDER_NUMBER);
      const guestHash = createHmac('sha256', 'unused').digest('hex');
      void guestHash;
      vi.spyOn(orderService, 'verifyGuestAccessToken').mockReturnValue(true);

      const res = await request(app)
        .post('/api/v1/payments/razorpay/verify')
        .set('x-guest-order-token', guestToken)
        .send({
          orderNumber: ORDER_NUMBER,
          razorpay_order_id: PROVIDER_ORDER_ID,
          razorpay_payment_id: PAYMENT_ID_1,
          razorpay_signature: hmacHex(TEST_KEY_SECRET, `${PROVIDER_ORDER_ID}|${PAYMENT_ID_1}`),
        });

      expect(res.status).toBe(200);
      expect(res.body.data.outcome).toBe('CONFLICTING_IDENTITY');
      expect(res.body.data.requiresReview).toBe(true);
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(ownerSpy).not.toHaveBeenCalled();
    });

    it('returns HTTP 503 on webhook when journal succeeds but ledger fails so Razorpay redelivers', async () => {
      const confirmSpy = vi.spyOn(emailService, 'sendOrderConfirmation').mockResolvedValue({ success: true } as never);
      setRazorpayGatewayClientForTesting(makeGatewayMock({
        fetchPayment: vi.fn(async () => ({
          id: PAYMENT_ID_1,
          order_id: PROVIDER_ORDER_ID,
          amount: 255000,
          currency: 'INR',
          status: 'captured',
          captured: true,
          notes: { internalOrderNumber: ORDER_NUMBER },
        })),
      }));
      const rpc = vi.fn(async (fnName: string) => {
        if (fnName === 'razorpay_record_payment_observation') {
          return { data: makeFreshPaymentObs(), error: null };
        }
        return { data: null, error: { code: '40001', message: 'serialization failure' } };
      });
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);

      const rawBody = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: PAYMENT_ID_1,
              order_id: PROVIDER_ORDER_ID,
              amount: 255000,
              currency: 'INR',
            },
          },
        },
      });
      const sig = hmacHex(TEST_WEBHOOK_SECRET, rawBody);

      const res = await request(app)
        .post('/api/v1/payments/razorpay/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', sig)
        .set('x-razorpay-event-id', 'evt_partial_001')
        .send(rawBody);

      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('PAYMENT_RECONCILIATION_RETRY_REQUIRED');
      expect(confirmSpy).not.toHaveBeenCalled();
    });

    it('recovers journal idempotently when webhook ledger already returned duplicate:true', async () => {
      setRazorpayGatewayClientForTesting(makeGatewayMock({
        fetchPayment: vi.fn(async () => ({
          id: PAYMENT_ID_1,
          order_id: PROVIDER_ORDER_ID,
          amount: 255000,
          currency: 'INR',
          status: 'captured',
          captured: true,
          notes: { internalOrderNumber: ORDER_NUMBER },
        })),
      }));
      const rpc = vi.fn(async (fnName: string) => {
        if (fnName === 'razorpay_record_payment_observation') {
          return { data: makeFreshPaymentObs(), error: null };
        }
        return { data: { duplicate: true }, error: null };
      });
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);

      const rawBody = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: PAYMENT_ID_1,
              order_id: PROVIDER_ORDER_ID,
              amount: 255000,
              currency: 'INR',
            },
          },
        },
      });
      const sig = hmacHex(TEST_WEBHOOK_SECRET, rawBody);

      const res = await request(app)
        .post('/api/v1/payments/razorpay/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', sig)
        .set('x-razorpay-event-id', 'evt_dup_recover_001')
        .send(rawBody);

      expect(res.status).toBe(200);
      expect(res.body.data.received).toBe(true);
      expect(rpc).toHaveBeenCalledWith('razorpay_record_payment_observation', expect.objectContaining({
        p_source: 'SIGNED_WEBHOOK',
      }));
    });

    it('handles unbound capture exceptions durably without confirmation email', async () => {
      const confirmSpy = vi.spyOn(emailService, 'sendOrderConfirmation').mockResolvedValue({ success: true } as never);
      setRazorpayGatewayClientForTesting(makeGatewayMock({
        fetchPayment: vi.fn(async () => ({
          id: PAYMENT_ID_1,
          order_id: PROVIDER_ORDER_ID,
          amount: 255000,
          currency: 'INR',
          status: 'captured',
          captured: true,
          notes: { internalOrderNumber: ORDER_NUMBER },
        })),
      }));
      const rpc = vi.fn(async (fnName: string) => {
        if (fnName === 'razorpay_record_payment_observation') {
          return { data: makeFreshPaymentObs({ associationState: 'CONFLICT', reviewRequired: true, caseId: CASE_ID_UUID, reviewRevision: 1 }), error: null };
        }
        return {
          data: {
            fresh: false,
            duplicate: false,
            requiresReview: true,
            reconciliationRequired: true,
            reason: 'CAPTURE_IDENTITY_UNRESOLVED',
          },
          error: null,
        };
      });
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);

      const rawBody = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: PAYMENT_ID_1,
              order_id: PROVIDER_ORDER_ID,
              amount: 255000,
              currency: 'INR',
            },
          },
        },
      });
      const sig = hmacHex(TEST_WEBHOOK_SECRET, rawBody);

      const res = await request(app)
        .post('/api/v1/payments/razorpay/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', sig)
        .set('x-razorpay-event-id', 'evt_unbound_001')
        .send(rawBody);

      expect(res.status).toBe(200);
      expect(res.body.data.outcome).toBe('UNBOUND_CAPTURE_EXCEPTION');
      expect(res.body.data.requiresReview).toBe(true);
      expect(confirmSpy).not.toHaveBeenCalled();
    });
  });

  describe('Phase 8: Reservation reconciliation', () => {
    it.each([{ currency: 'USD' }, { captured: false }, { amount: 255001 }])(
      'journals a rejected capture without forwarding it to the capture ledger (%j)', async (override) => {
        setRazorpayGatewayClientForTesting(makeGatewayMock({
          fetchOrder: vi.fn(async () => ({
            id: PROVIDER_ORDER_ID, amount: 255000, currency: 'INR',
            receipt: providerReceipt(ORDER_NUMBER), status: 'paid',
          })),
          fetchOrderPayments: vi.fn(async () => [{
            id: PAYMENT_ID_1, order_id: PROVIDER_ORDER_ID, amount: 255000,
            currency: 'INR', status: 'captured', captured: true, ...override,
          }]),
        }));
        const rpc = vi.fn(async (name: string) => ({
          data: name === 'razorpay_record_order_observation' ? makeFreshOrderObs() : makeFreshPaymentObs({}),
          error: null,
        }));
        const chain = {
          select: () => chain, eq: () => chain,
          lt: async () => ({
            data: [{ order_number: ORDER_NUMBER, razorpay_order_id: PROVIDER_ORDER_ID, total_amount: 255000 }],
            error: null,
          }),
        };
        vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ from: () => chain, rpc } as never);
        const summary = await orderService.expireStaleReservations(24);
        expect(summary.reconciled).toBe(0);
        expect(rpc.mock.calls.some(([name]) => name === 'checkout_record_razorpay')).toBe(false);
        expect(summary.inventoryReviewCount).toBe(1);
      },
    );

    it('retains and records multiple captures instead of picking only the first', async () => {
      setRazorpayGatewayClientForTesting(makeGatewayMock({
        fetchOrder: vi.fn(async () => ({
          id: PROVIDER_ORDER_ID,
          amount: 255000,
          currency: 'INR',
          receipt: providerReceipt(ORDER_NUMBER),
          status: 'paid',
        })),
        fetchOrderPayments: vi.fn(async () => [
          { id: PAYMENT_ID_1, order_id: PROVIDER_ORDER_ID, amount: 255000, currency: 'INR', status: 'captured', captured: true },
          { id: PAYMENT_ID_2, order_id: PROVIDER_ORDER_ID, amount: 255000, currency: 'INR', status: 'captured', captured: true },
        ]),
      }));

      const recon = await reconcileRazorpayOrder(ORDER_NUMBER, PROVIDER_ORDER_ID);
      expect(recon.status).toBe('UNCERTAIN');
      expect(recon.capturedPayments).toHaveLength(2);

      const rpc = vi.fn(async (fnName: string) => {
        if (fnName === 'razorpay_record_order_observation') return { data: makeFreshOrderObs(), error: null };
        if (fnName === 'razorpay_record_payment_observation') return { data: makeFreshPaymentObs({ associationState: 'CONFLICT', reviewRequired: true, caseId: CASE_ID_UUID, reviewRevision: 1 }), error: null };
        return { data: true, error: null };
      });
      const chain = {
        select: () => chain,
        eq: () => chain,
        lt: async () => ({
          data: [{ order_number: ORDER_NUMBER, razorpay_order_id: PROVIDER_ORDER_ID, total_amount: 255000 }],
          error: null,
        }),
      };
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({
        from: () => chain,
        rpc,
      } as never);

      const summary = await orderService.expireStaleReservations(24);
      expect(summary.multipleCaptures).toBe(1);
      expect(summary.conflicts).toBe(1);
      expect(summary.inventoryReviewCount).toBe(1);
      expect(summary.reconciled).toBe(0);
      expect(summary.expiredOrdersCount).toBe(0);
      expect(summary.restoredItemsCount).toBe(0);
      const payObsCalls = rpc.mock.calls.filter(([name]) => name === 'razorpay_record_payment_observation');
      expect(payObsCalls).toHaveLength(2);
    });

    it('preserves independently verified capture evidence when binding fails during reconciliation', async () => {
      setRazorpayGatewayClientForTesting(makeGatewayMock({
        fetchOrderByReceipt: vi.fn(async () => ({
          id: PROVIDER_ORDER_ID,
          amount: 255000,
          currency: 'INR',
          receipt: providerReceipt(ORDER_NUMBER),
          status: 'paid',
        })),
        fetchOrderPayments: vi.fn(async () => [
          { id: PAYMENT_ID_1, order_id: PROVIDER_ORDER_ID, amount: 255000, currency: 'INR', status: 'failed', captured: false },
          { id: PAYMENT_ID_2, order_id: PROVIDER_ORDER_ID, amount: 255000, currency: 'INR', status: 'captured', captured: true },
        ]),
      }));
      const rpc = vi.fn(async (fnName: string) => {
        if (fnName === 'razorpay_record_order_observation') return { data: makeFreshOrderObs(), error: null };
        if (fnName === 'razorpay_record_payment_observation') return { data: makeFreshPaymentObs(), error: null };
        if (fnName === 'checkout_bind_razorpay') return { data: null, error: { code: 'P0001', message: 'Provider binding rejected' } };
        if (fnName === 'checkout_record_razorpay') {
          return {
            data: { fresh: false, duplicate: false, requiresReview: true, reconciliationRequired: true, reason: 'CAPTURE_IDENTITY_UNRESOLVED' },
            error: null,
          };
        }
        return { data: true, error: null };
      });
      const chain = {
        select: () => chain,
        eq: () => chain,
        lt: async () => ({
          data: [{ order_number: ORDER_NUMBER, razorpay_order_id: null, total_amount: 255000 }],
          error: null,
        }),
      };
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({
        from: () => chain,
        rpc,
      } as never);

      const summary = await orderService.expireStaleReservations(24);
      expect(summary.unbound).toBe(1);
      expect(summary.inventoryReviewCount).toBe(1);
      expect(rpc).toHaveBeenCalledWith('checkout_record_razorpay', expect.objectContaining({
        p_payment_id: PAYMENT_ID_2,
        p_event_type: 'payment.captured',
      }));
      expect(rpc).toHaveBeenCalledWith('razorpay_record_order_observation', expect.objectContaining({
        p_binding_outcome: 'BIND_FAILED',
      }));
    });
  });

  describe('missing durable evidence RPC fail-closed & recovery regression', () => {
    it('fails closed without binding or duplicate provider creation when razorpay_record_order_observation is missing, then recovers on retry once available', async () => {
      let rpcAvailable = false;
      const createOrder = vi.fn(async () => ({
        id: PROVIDER_ORDER_ID,
        amount: 255000,
        currency: 'INR',
        receipt: providerReceipt(ORDER_NUMBER),
        status: 'created',
      }));
      const fetchOrderByReceipt = vi.fn(async () => ({
        id: PROVIDER_ORDER_ID,
        amount: 255000,
        currency: 'INR',
        receipt: providerReceipt(ORDER_NUMBER),
        status: 'created',
      }));
      setRazorpayGatewayClientForTesting(makeGatewayMock({
        createOrder,
        fetchOrderByReceipt,
      }));

      let checkoutCalls = 0;
      const baseCheckoutRow = {
        id: ORDER_ID_UUID,
        orderNumber: ORDER_NUMBER,
        customerId: null,
        status: 'PENDING' as const,
        paymentStatus: 'PENDING' as const,
        paymentMethod: 'RAZORPAY' as const,
        subtotal: 255000,
        discount: 0,
        deliveryFee: 0,
        totalAmount: 255000,
        items: [{
          productId: 'prod-1',
          serialNumber: 'RZ-MISSING-RPC',
          name: 'Vintage Jacket',
          price: 255000,
          quantity: 1,
          size: 'M',
          image: '',
        }],
        customer: { name: 'Test Buyer', email: 'buyer@example.test', phone: '9000000001' },
        shippingAddress: { addressLine: '1 Test Street', city: 'Mumbai', state: 'Maharashtra', postalCode: '400001', country: 'India' },
        createdAt: '2026-12-24T00:00:00.000Z',
        providerOrderId: null,
        creationToken: '44444444-4444-4444-8444-444444444444',
      };
      vi.spyOn(supabaseService, 'executeStorefrontCheckoutRpc').mockImplementation(async () => {
        checkoutCalls += 1;
        return { ...baseCheckoutRow, initiateProvider: checkoutCalls === 1 };
      });
      const rpc = vi.fn(async (fnName: string) => {
        if (fnName === 'razorpay_record_order_observation') {
          if (!rpcAvailable) {
            return {
              data: null,
              error: { code: 'PGRST202', message: 'Could not find the function public.razorpay_record_order_observation' },
            };
          }
          return { data: makeFreshOrderObs(), error: null };
        }
        if (fnName === 'checkout_bind_razorpay') return { data: true, error: null };
        if (fnName === 'checkout_flag_razorpay_review') return { data: true, error: null };
        return { data: true, error: null };
      });
      vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);

      const checkoutInput = {
        idempotencyKey: '55555555-5555-4555-8555-555555555555',
        customer: { name: 'Test Buyer', email: 'buyer@example.test', phone: '9000000001' },
        shippingAddress: { addressLine: '1 Test Street', city: 'Mumbai', state: 'Maharashtra', postalCode: '400001', country: 'India' },
        items: [{ serialNumber: 'RZ-MISSING-RPC', variantId: 'RZ-MISSING-RPC-0', quantity: 1, size: 'M' }],
        paymentMethod: 'RAZORPAY' as const,
      };

      // 1. Initiator fails closed with CHECKOUT_IN_PROGRESS when durable RPC is missing.
      await expect(orderService.createOrderSupabase(checkoutInput)).rejects.toMatchObject({
        code: 'CHECKOUT_IN_PROGRESS',
        statusCode: 503,
      });
      expect(createOrder).toHaveBeenCalledTimes(1);
      expect(rpc.mock.calls.filter(([name]) => name === 'checkout_bind_razorpay')).toHaveLength(0);
      expect(rpc.mock.calls.filter(([name]) => name === 'checkout_flag_razorpay_review')).toHaveLength(1);

      // 2. Retry while RPC is still missing fails closed without creating a second provider order.
      await expect(orderService.createOrderSupabase(checkoutInput)).rejects.toMatchObject({
        code: 'CHECKOUT_IN_PROGRESS',
        statusCode: 503,
      });
      expect(createOrder).toHaveBeenCalledTimes(1);
      expect(fetchOrderByReceipt).toHaveBeenCalledTimes(1);
      expect(rpc.mock.calls.filter(([name]) => name === 'checkout_bind_razorpay')).toHaveLength(0);

      // 3. Once the durable RPC is available, retry recovers deterministically and binds cleanly.
      rpcAvailable = true;
      const recovered = await orderService.createOrderSupabase(checkoutInput);
      expect(recovered.razorpay?.orderId).toBe(PROVIDER_ORDER_ID);
      expect(createOrder).toHaveBeenCalledTimes(1);
      expect(rpc.mock.calls.filter(([name]) => name === 'checkout_bind_razorpay')).toHaveLength(1);
      expect(rpc).toHaveBeenCalledWith('razorpay_record_order_observation', expect.objectContaining({
        p_source: 'RECEIPT_RECONCILIATION',
        p_binding_outcome: 'RECONCILED',
      }));
    });
  });
});
