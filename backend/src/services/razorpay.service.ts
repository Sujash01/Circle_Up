import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import { ServiceUnavailableError, UnprocessableEntityError, BadRequestError } from '../errors/AppError.js';
import { getSupabaseAdminClient, isSupabaseConfigured } from './supabase.service.js';

const RAZORPAY_ORDERS_URL = 'https://api.razorpay.com/v1/orders';
const RAZORPAY_PAYMENTS_URL = 'https://api.razorpay.com/v1/payments';

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: string;
}

export type RazorpayTestOrder = RazorpayOrder;

export interface RazorpayPaymentEvidence {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  captured?: boolean;
  notes?: Record<string, string>;
}

export interface RazorpayRefundEvidence {
  id: string;
  payment_id: string;
  amount: number;
  currency: string;
  status: string;
  receipt?: string;
  notes?: Record<string, string>;
}

export interface RazorpayCredentials {
  keyId: string;
  keySecret: string;
  webhookSecret?: string;
}

export interface IRazorpayGatewayClient {
  createOrder(params: {
    amountPaise: number;
    internalOrderNumber: string;
    notes?: Record<string, string>;
  }): Promise<RazorpayOrder>;

  fetchPayment(paymentId: string): Promise<RazorpayPaymentEvidence | null>;

  fetchOrder(orderId: string): Promise<RazorpayOrder | null>;

  fetchOrderByReceipt(receipt: string): Promise<RazorpayOrder | null>;

  fetchOrderPayments(orderId: string): Promise<RazorpayPaymentEvidence[]>;

  createRefund(params: {
    paymentId: string;
    amountPaise: number;
    idempotencyKey: string;
    notes?: Record<string, string>;
  }): Promise<RazorpayRefundEvidence>;

  fetchPaymentRefunds(paymentId: string): Promise<RazorpayRefundEvidence[]>;
}

// Keep the random suffix intact within the provider’s 40-character receipt limit.
export const providerReceipt = (number: string) => number.length > 40 ? number.slice(-40) : number;

class DefaultRazorpayGatewayClient implements IRazorpayGatewayClient {
  constructor(private readonly credentials: RazorpayCredentials) {}

  async createOrder(params: {
    amountPaise: number;
    internalOrderNumber: string;
    notes?: Record<string, string>;
  }): Promise<RazorpayOrder> {
    const response = await fetch(RAZORPAY_ORDERS_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.credentials.keyId}:${this.credentials.keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: params.amountPaise,
        currency: 'INR',
        receipt: providerReceipt(params.internalOrderNumber),
        notes: {
          internalOrderNumber: params.internalOrderNumber,
          ...params.notes,
        },
      }),
    });

    if (response.status === 401) {
      const denial = await response.json().catch(() => null) as { error?: { code?: string; description?: string } } | null;
      if (denial?.error?.code !== 'BAD_REQUEST_ERROR' || !/^authentication failed[.]?$/i.test(denial.error.description ?? '')) {
        throw new ServiceUnavailableError('Provider rejection is unconfirmed.', 'PAYMENT_PROVIDER_UNAVAILABLE');
      }
      throw new ServiceUnavailableError('Payment provider authentication failed.', 'PROVIDER_CREATION_DENIED');
    }
    if (!response.ok) {
      throw new ServiceUnavailableError(
        'Razorpay order could not be created.',
        'PAYMENT_PROVIDER_UNAVAILABLE',
      );
    }

    const result = (await response.json()) as Partial<RazorpayOrder>;
    if (
      typeof result.id !== 'string' ||
      !result.id.startsWith('order_') ||
      result.amount !== params.amountPaise ||
      result.currency !== 'INR' ||
      result.receipt !== providerReceipt(params.internalOrderNumber) ||
      result.status !== 'created'
    ) {
      throw new ServiceUnavailableError(
        'Razorpay returned an invalid order response.',
        'PAYMENT_PROVIDER_INVALID_RESPONSE',
      );
    }

    return result as RazorpayOrder;
  }

  async fetchPayment(paymentId: string): Promise<RazorpayPaymentEvidence | null> {
    const response = await fetch(`${RAZORPAY_PAYMENTS_URL}/${encodeURIComponent(paymentId)}`, {
      method: 'GET',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.credentials.keyId}:${this.credentials.keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
    });

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new ServiceUnavailableError(
        `Failed to fetch payment evidence from Razorpay: HTTP ${response.status}`,
        'PAYMENT_PROVIDER_UNAVAILABLE',
      );
    }

    const data = (await response.json()) as Partial<RazorpayPaymentEvidence>;
    if (
      typeof data.id !== 'string' ||
      typeof data.order_id !== 'string' ||
      typeof data.amount !== 'number' ||
      typeof data.status !== 'string' ||
      typeof data.currency !== 'string'
    ) {
      throw new ServiceUnavailableError(
        'Razorpay returned malformed payment evidence.',
        'PAYMENT_PROVIDER_INVALID_RESPONSE',
      );
    }

    return data as RazorpayPaymentEvidence;
  }

  async fetchOrder(orderId: string): Promise<RazorpayOrder | null> {
    const response = await fetch(`${RAZORPAY_ORDERS_URL}/${encodeURIComponent(orderId)}`, {
      method: 'GET',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.credentials.keyId}:${this.credentials.keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
    });

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new ServiceUnavailableError(
        `Failed to fetch order details from Razorpay: HTTP ${response.status}`,
        'PAYMENT_PROVIDER_UNAVAILABLE',
      );
    }

    const data = (await response.json()) as Partial<RazorpayOrder>;
    return data as RazorpayOrder;
  }

  async fetchOrderByReceipt(receipt: string): Promise<RazorpayOrder | null> {
    const response = await fetch(`${RAZORPAY_ORDERS_URL}?receipt=${encodeURIComponent(receipt)}&count=2`, {
      method: 'GET',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.credentials.keyId}:${this.credentials.keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      throw new ServiceUnavailableError('Receipt lookup unavailable.', 'PAYMENT_PROVIDER_UNAVAILABLE');
    }
    const data = await response.json() as { entity?: string; count?: number; items?: RazorpayOrder[] };
    if (data?.entity !== 'collection' || !Array.isArray(data.items) || data.count !== data.items.length
      || data.count > 1 || data.items.some(item => item.receipt !== receipt || !/^order_[a-zA-Z0-9_]+$/.test(item.id))) {
      throw new ServiceUnavailableError('Receipt lookup is ambiguous.', 'PAYMENT_PROVIDER_INVALID_RESPONSE');
    }
    return data.items[0] ?? null;
  }

  async fetchOrderPayments(orderId: string): Promise<RazorpayPaymentEvidence[]> {
    const response = await fetch(`${RAZORPAY_ORDERS_URL}/${encodeURIComponent(orderId)}/payments`, {
      method: 'GET',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.credentials.keyId}:${this.credentials.keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      throw new ServiceUnavailableError(
        `Failed to query order payments from Razorpay: HTTP ${response.status}`,
        'PAYMENT_PROVIDER_UNAVAILABLE',
      );
    }

    const data = (await response.json()) as { items?: Partial<RazorpayPaymentEvidence>[] };
    if (!Array.isArray(data.items)) {
      throw new ServiceUnavailableError('Incomplete provider response.', 'PAYMENT_PROVIDER_INVALID_RESPONSE');
    }
    return data.items as RazorpayPaymentEvidence[];
  }

  async createRefund(params: {
    paymentId: string;
    amountPaise: number;
    idempotencyKey: string;
    notes?: Record<string, string>;
  }): Promise<RazorpayRefundEvidence> {
    const response = await fetch(`${RAZORPAY_PAYMENTS_URL}/${encodeURIComponent(params.paymentId)}/refund`, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.credentials.keyId}:${this.credentials.keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
        'X-Razorpay-Idempotency': params.idempotencyKey,
      },
      body: JSON.stringify({
        amount: params.amountPaise,
        notes: params.notes,
      }),
    });

    if (!response.ok) {
      throw new ServiceUnavailableError(
        `Failed to create refund via Razorpay: HTTP ${response.status}`,
        'PAYMENT_PROVIDER_UNAVAILABLE',
      );
    }

    const data = (await response.json()) as Partial<RazorpayRefundEvidence>;
    return data as RazorpayRefundEvidence;
  }

  async fetchPaymentRefunds(paymentId: string): Promise<RazorpayRefundEvidence[]> {
    const response = await fetch(`${RAZORPAY_PAYMENTS_URL}/${encodeURIComponent(paymentId)}/refunds`, {
      method: 'GET',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.credentials.keyId}:${this.credentials.keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
    });

    if (response.status === 404) {
      return [];
    }

    if (!response.ok) {
      throw new ServiceUnavailableError(
        `Failed to query payment refunds from Razorpay: HTTP ${response.status}`,
        'PAYMENT_PROVIDER_UNAVAILABLE',
      );
    }

    const data = (await response.json()) as { items?: Partial<RazorpayRefundEvidence>[] };
    return (data.items || []) as RazorpayRefundEvidence[];
  }
}

let gatewayClientOverride: IRazorpayGatewayClient | null = null;

/**
 * Allows injecting an isolated gateway client for testing without relying on environment flags.
 */
export function setRazorpayGatewayClientForTesting(client: IRazorpayGatewayClient | null): void {
  gatewayClientOverride = client;
}

export function getRazorpayGatewayClient(): IRazorpayGatewayClient {
  if (gatewayClientOverride) return gatewayClientOverride;

  const credentials = getRazorpayCredentials();
  if (!credentials) {
    throw new ServiceUnavailableError(
      'Razorpay online payment is unavailable.',
      'PAYMENT_PROVIDER_UNAVAILABLE',
    );
  }

  return new DefaultRazorpayGatewayClient(credentials);
}

export function getRazorpayCredentials(): RazorpayCredentials | undefined {
  if (!env.RAZORPAY_ENABLED) return undefined;
  if (env.RAZORPAY_MODE === 'live') {
    if (env.NODE_ENV !== 'production' || env.VERCEL_ENV !== 'production'
      || !env.STOREFRONT_CHECKOUT_ENABLED || !env.MONETARY_RECONCILIATION_VERIFIED) return undefined;
  } else if (env.VERCEL_ENV === 'production') return undefined;

  const keyId = env.RAZORPAY_KEY_ID?.trim();
  const keySecret = env.RAZORPAY_KEY_SECRET?.trim();
  const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET?.trim();
  const keyPrefix = `rzp_${env.RAZORPAY_MODE}_`;
  const isPlaceholder = /^(replace|your[-_]|<|placeholder|default-secret)/i;

  if (
    !keyId?.startsWith(keyPrefix) ||
    keyId.length === keyPrefix.length ||
    !keySecret || !webhookSecret || keySecret === webhookSecret || isPlaceholder.test(webhookSecret) ||
    isPlaceholder.test(keyId.slice(keyPrefix.length)) ||
    isPlaceholder.test(keySecret)
  ) {
    return undefined;
  }

  return {
    keyId,
    keySecret,
    webhookSecret,
  };
}

export function isRazorpayConfigurationAvailable(): boolean {
  return Boolean(getRazorpayCredentials());
}

export const isRazorpayTestConfigurationAvailable = () =>
  env.RAZORPAY_MODE === 'test' && isRazorpayConfigurationAvailable();

/**
 * Creates an authoritative Razorpay order server-side with integer paise amount.
 */
export async function createRazorpayOrder(input: {
  amountPaise: number;
  internalOrderNumber: string;
  notes?: Record<string, string>;
}): Promise<RazorpayOrder> {
  if (
    !Number.isSafeInteger(input.amountPaise) ||
    input.amountPaise <= 0 ||
    !/^ORD-[A-Z0-9-]{6,64}$/.test(input.internalOrderNumber)
  ) {
    throw new UnprocessableEntityError(
      'Server-calculated payment amount or order reference is invalid.',
      'INVALID_PAYMENT_ORDER',
    );
  }

  return getRazorpayGatewayClient().createOrder(input);
}

export async function createRazorpayTestOrder(input: Parameters<typeof createRazorpayOrder>[0]) {
  if (env.RAZORPAY_MODE !== 'test') {
    throw new ServiceUnavailableError('Test Mode is required.', 'PAYMENT_PROVIDER_UNAVAILABLE');
  }
  return createRazorpayOrder(input);
}

export async function fetchRazorpayPayment(paymentId: string): Promise<RazorpayPaymentEvidence | null> {
  if (!paymentId || !paymentId.trim()) return null;
  return getRazorpayGatewayClient().fetchPayment(paymentId.trim());
}

export async function fetchRazorpayOrder(orderId: string): Promise<RazorpayOrder | null> {
  if (!orderId || !orderId.trim()) return null;
  return getRazorpayGatewayClient().fetchOrder(orderId.trim());
}

function signatureMatches(message: string | Buffer, providedSignature: string, secret: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(providedSignature)) return false;
  const expected = createHmac('sha256', secret).update(message).digest();
  const actual = Buffer.from(providedSignature, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function verifyRazorpayPaymentSignature(input: {
  orderId: string;
  paymentId: string;
  signature: string;
  customSecret?: string;
}): boolean {
  const secret = input.customSecret || getRazorpayCredentials()?.keySecret;
  if (!secret || !input.orderId || !input.paymentId) return false;
  return signatureMatches(`${input.orderId}|${input.paymentId}`, input.signature, secret);
}

export function verifyRazorpayWebhookSignature(
  rawBody: Buffer,
  signature: string,
  customSecret?: string,
): boolean {
  const secret = customSecret || getRazorpayCredentials()?.webhookSecret;
  if (!secret || !signature) return false;
  return signatureMatches(rawBody, signature, secret);
}

/**
 * Validates server-side payment evidence strictly against expected order parameters.
 */
export function validateCapturedPaymentForOrder(
  evidence: RazorpayPaymentEvidence,
  expected: { providerOrderId: string; internalOrderNumber: string; amountPaise: number },
): { valid: boolean; reason?: string } {
  if (!evidence.id || !evidence.id.startsWith('pay_')) {
    return { valid: false, reason: 'Invalid payment identifier format.' };
  }
  if (evidence.status !== 'captured' || evidence.captured === false) {
    return { valid: false, reason: `Payment status is "${evidence.status}"; must be "captured".` };
  }
  if (evidence.order_id !== expected.providerOrderId) {
    return {
      valid: false,
      reason: `Payment order_id "${evidence.order_id}" does not match internal provider reference "${expected.providerOrderId}".`,
    };
  }
  if (evidence.amount !== expected.amountPaise) {
    return {
      valid: false,
      reason: `Payment amount (${evidence.amount} paise) does not match internal order total (${expected.amountPaise} paise).`,
    };
  }
  if (evidence.currency !== 'INR') {
    return { valid: false, reason: `Payment currency "${evidence.currency}" is not INR.` };
  }
  if (
    evidence.notes?.internalOrderNumber &&
    evidence.notes.internalOrderNumber !== expected.internalOrderNumber
  ) {
    return {
      valid: false,
      reason: `Payment note internalOrderNumber "${evidence.notes.internalOrderNumber}" does not match "${expected.internalOrderNumber}".`,
    };
  }
  return { valid: true };
}

export function isCapturedPaymentForOrder(
  evidence: RazorpayPaymentEvidence,
  expected: { providerOrderId: string; internalOrderNumber: string; amountPaise: number },
): boolean {
  return validateCapturedPaymentForOrder(evidence, expected).valid;
}

/**
 * Attaches the created Razorpay order ID to the internal database order.
 */
export async function attachRazorpayOrderIdToOrder(
  orderNumber: string,
  razorpayOrderId: string,
): Promise<boolean> {
  if (!isSupabaseConfigured()) {
    throw new ServiceUnavailableError('Database is unavailable.', 'DATABASE_UNAVAILABLE');
  }

  const client = getSupabaseAdminClient();
  const { data, error } = await client.rpc('checkout_bind_razorpay', {
    p_mode: env.RAZORPAY_MODE,
    p_order_number: orderNumber.trim().toUpperCase(),
    p_razorpay_order_id: razorpayOrderId.trim(),
  });

  if (error) {
    throw new ServiceUnavailableError(
      `Failed to bind Razorpay order ID: ${error.message}`,
      'DATABASE_UNAVAILABLE',
    );
  }

  if (data !== true) throw new ServiceUnavailableError('Provider binding not confirmed.', 'DATABASE_UNAVAILABLE');
  return true;
}

export async function flagGatewayReview(orderNumber: string, reason: 'ABANDONED' | 'UNCERTAIN') {
  const { error } = await getSupabaseAdminClient().rpc('checkout_flag_razorpay_review', {
    p_order_number: orderNumber, p_mode: env.RAZORPAY_MODE, p_reason: reason,
  });
  if (error) throw new ServiceUnavailableError('Unable to register payment review.', 'DATABASE_UNAVAILABLE');
}

export async function recordGatewayEvidence(input: {
  orderNumber?: string;
  providerOrderId?: string;
  paymentId: string;
  amount: number;
  eventType: string;
  eventId?: string;
  refundId?: string;
}): Promise<Record<string, unknown>> {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw new BadRequestError('Invalid verified amount.', 'PAYMENT_AMOUNT_VERIFICATION_REQUIRED');
  }
  const { data, error } = await getSupabaseAdminClient().rpc('checkout_record_razorpay', {
    p_mode: env.RAZORPAY_MODE,
    p_provider_order_id: input.providerOrderId ?? null,
    p_payment_id: input.paymentId,
    p_amount: input.amount,
    p_event_type: input.eventType,
    p_event_id: input.eventId ?? null,
    p_order_number: input.orderNumber ?? null,
    p_refund_id: input.refundId ?? null,
  });
  if (error || !data) {
    throw new ServiceUnavailableError('Payment requires reconciliation.', 'PAYMENT_VERIFICATION_FAILED');
  }
  return data as Record<string, unknown>;
}

export interface RazorpayReconciliationResult {
  status: 'ORDER_EXISTS' | 'CAPTURED_PAYMENT_EXISTS' | 'UNCERTAIN';
  order?: RazorpayOrder;
  capturedPayment?: RazorpayPaymentEvidence;
  error?: Error;
}

/**
 * Reconciles provider state for an order against Razorpay API to determine if cancellation is safe.
 */
export async function reconcileRazorpayOrder(
  orderNumber: string,
  providerOrderId?: string,
): Promise<RazorpayReconciliationResult> {
  try {
    const gateway = getRazorpayGatewayClient();
    const existingOrder = providerOrderId
      ? await gateway.fetchOrder(providerOrderId)
      : await gateway.fetchOrderByReceipt(providerReceipt(orderNumber));
    if (!existingOrder) {
      // SAFEGUARD: An empty lookup does NOT prove payment cannot succeed or order is absent.
      // Under Issue 6 requirements, inconclusive or empty lookups must preserve reservation.
      return { status: 'UNCERTAIN' };
    }

    const payments = await getRazorpayGatewayClient().fetchOrderPayments(existingOrder.id);
    const captured = payments.find((p) => p.status === 'captured');

    if (captured) {
      return {
        status: 'CAPTURED_PAYMENT_EXISTS',
        order: existingOrder,
        capturedPayment: captured,
      };
    }

    if (payments.some(payment => payment.status !== 'failed' || payment.order_id !== existingOrder.id)) {
      return { status: 'UNCERTAIN' };
    }
    return {
      status: 'ORDER_EXISTS',
      order: existingOrder,
    };
  } catch (err: unknown) {
    return {
      status: 'UNCERTAIN',
      error: err instanceof Error ? err : new Error(String(err)),
    };
  }
}

export async function initiateRazorpayRefund(params: {
  paymentId: string;
  amountPaise: number;
  idempotencyKey: string;
  notes?: Record<string, string>;
}): Promise<RazorpayRefundEvidence> {
  return getRazorpayGatewayClient().createRefund(params);
}

export async function fetchRazorpayPaymentRefunds(paymentId: string): Promise<RazorpayRefundEvidence[]> {
  return getRazorpayGatewayClient().fetchPaymentRefunds(paymentId);
}

/**
 * Evaluates whether a refund record counts against the order and payment refund ceilings.
 *
 * Fail-Closed Default-Deny Rules:
 *   - REQUESTED, PENDING, APPROVED, PROCESSED always count.
 *   - FAILED and REJECTED count UNLESS immutable, authoritative provider evidence proves non-execution.
 *   - Bare FAILED/REJECTED status, timeout, HTTP error, or missing evidence does NOT prove non-execution.
 *   - Any NULL, unknown, or future provider status counts against the ceiling.
 */
export function isRefundCountedAgainstCeiling(refund: {
  status: string | null | undefined;
  settlementEvidence?: Record<string, unknown> | null;
  settlement_evidence?: Record<string, unknown> | null;
}): boolean {
  const status = String(refund.status || '').toUpperCase().trim();
  const evidence = refund.settlementEvidence || refund.settlement_evidence;

  if (status === 'FAILED' || status === 'REJECTED') {
    const isVerifiedNonExecution = Boolean(
      evidence && (evidence.verified_non_execution === true || evidence.verifiedNonExecution === true),
    );
    return !isVerifiedNonExecution;
  }

  return true;
}

export async function fetchRazorpayOrderByReceipt(receipt: string): Promise<RazorpayOrder | null> {
  return getRazorpayGatewayClient().fetchOrderByReceipt(receipt);
}

export async function fetchRazorpayOrderPayments(orderId: string): Promise<RazorpayPaymentEvidence[]> {
  return getRazorpayGatewayClient().fetchOrderPayments(orderId);
}
