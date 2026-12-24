import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  razorpayBindingOutcomeSchema,
  razorpayCurrencySchema,
  razorpayEvidenceFingerprintHexSchema,
  razorpayGatewayRecordResultSchema,
  razorpayModeSchema,
  razorpayObservationKeySchema,
  razorpayOrderNumberSchema,
  razorpayOrderObservationResultSchema,
  razorpayOrderObservationSourceSchema,
  razorpayPaymentIdSchema,
  razorpayPaymentObservationResultSchema,
  razorpayPaymentObservationSourceSchema,
  razorpayProviderOrderIdSchema,
  razorpayProviderOrderSchema,
  razorpayProviderOrderStatusSchema,
  razorpayProviderPaymentSchema,
  razorpayProviderPaymentStatusSchema,
  type RazorpayBindingOutcome,
  type RazorpayBindingResult,
  type RazorpayGatewayRecordResult,
  type RazorpayMode,
  type RazorpayOrderObservationResult,
  type RazorpayOrderObservationSource,
  type RazorpayPaymentObservationResult,
  type RazorpayPaymentObservationSource,
  type RazorpayProviderOrderStatus,
  type RazorpayProviderPaymentStatus,
} from '@circleup/shared';
import { env } from '../config/env.js';
import { ServiceUnavailableError, UnprocessableEntityError, BadRequestError } from '../errors/AppError.js';
import {
  executeRpcWithSerializationRetry,
  getSupabaseAdminClient,
  isSupabaseConfigured,
  type RpcRetryOptions,
} from './supabase.service.js';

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

    const data = await response.json();
    const parsed = razorpayProviderPaymentSchema.safeParse(data);
    if (!parsed.success) {
      throw new ServiceUnavailableError(
        'Razorpay returned malformed payment evidence.',
        'PAYMENT_PROVIDER_INVALID_RESPONSE',
      );
    }

    return parsed.data;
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

    const data = await response.json();
    const parsed = razorpayProviderOrderSchema.safeParse(data);
    if (!parsed.success) {
      throw new ServiceUnavailableError(
        'Razorpay returned malformed order evidence.',
        'PAYMENT_PROVIDER_INVALID_RESPONSE',
      );
    }
    return parsed.data;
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
    const data = await response.json() as { entity?: string; count?: number; items?: unknown[] };
    if (data?.entity !== 'collection' || !Array.isArray(data.items) || data.count !== data.items.length
      || data.count > 1) {
      throw new ServiceUnavailableError('Receipt lookup is ambiguous.', 'PAYMENT_PROVIDER_INVALID_RESPONSE');
    }
    if (data.items.length === 0) return null;
    const parsed = razorpayProviderOrderSchema.safeParse(data.items[0]);
    if (!parsed.success || parsed.data.receipt !== receipt) {
      throw new ServiceUnavailableError('Receipt lookup is ambiguous.', 'PAYMENT_PROVIDER_INVALID_RESPONSE');
    }
    return parsed.data;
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

    const data = (await response.json()) as { items?: unknown[] };
    if (!Array.isArray(data.items)) {
      throw new ServiceUnavailableError('Incomplete provider response.', 'PAYMENT_PROVIDER_INVALID_RESPONSE');
    }
    const validated: RazorpayPaymentEvidence[] = [];
    for (const item of data.items) {
      const parsed = razorpayProviderPaymentSchema.safeParse(item);
      if (!parsed.success) {
        throw new ServiceUnavailableError('Razorpay returned malformed payment evidence.', 'PAYMENT_PROVIDER_INVALID_RESPONSE');
      }
      validated.push(parsed.data);
    }
    return validated;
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

export function buildOrderObservationKey(input: {
  mode: RazorpayMode;
  source: RazorpayOrderObservationSource;
  orderNumber: string;
  providerOrderId: string;
  bindingOutcome: RazorpayBindingOutcome;
  providerStatus: RazorpayProviderOrderStatus;
}): string {
  const canonical = JSON.stringify([
    'rzp-order-obs-v1',
    input.mode,
    input.source,
    input.orderNumber,
    input.providerOrderId,
    input.bindingOutcome,
    input.providerStatus,
  ]);
  return `ordobs-${input.mode}-${createHash('sha256').update(canonical).digest('hex').slice(0, 48)}`;
}

export function buildPaymentObservationKey(input: {
  mode: RazorpayMode;
  source: RazorpayPaymentObservationSource;
  orderNumber: string;
  providerOrderId: string;
  paymentId: string;
  providerStatus: RazorpayProviderPaymentStatus;
  eventId?: string;
}): string {
  const canonical = JSON.stringify([
    'rzp-payment-obs-v1',
    input.mode,
    input.source,
    input.orderNumber,
    input.providerOrderId,
    input.paymentId,
    input.providerStatus,
    input.eventId ?? null,
  ]);
  return `payobs-${input.mode}-${createHash('sha256').update(canonical).digest('hex').slice(0, 48)}`;
}

export function computeOrderEvidenceFingerprintHex(input: {
  mode: RazorpayMode;
  orderNumber: string;
  providerOrderId: string;
  receipt: string | null;
  amountPaise: number;
  currency: string;
  providerStatus: RazorpayProviderOrderStatus;
  source: RazorpayOrderObservationSource;
  bindingOutcome: RazorpayBindingOutcome;
}): string {
  const canonical = JSON.stringify([
    'circleup-rzp-order-fp-v1',
    input.mode,
    input.orderNumber,
    input.providerOrderId,
    input.receipt,
    input.amountPaise,
    input.currency,
    input.providerStatus,
    input.source,
    input.bindingOutcome,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

export function computePaymentEvidenceFingerprintHex(input: {
  mode: RazorpayMode;
  orderNumber: string;
  providerOrderId: string;
  paymentId: string;
  paymentOrderId: string;
  amountPaise: number;
  currency: string;
  providerStatus: RazorpayProviderPaymentStatus;
  captured: boolean;
  source: RazorpayPaymentObservationSource;
}): string {
  const canonical = JSON.stringify([
    'circleup-rzp-payment-fp-v1',
    input.mode,
    input.orderNumber,
    input.providerOrderId,
    input.paymentId,
    input.paymentOrderId,
    input.amountPaise,
    input.currency,
    input.providerStatus,
    input.captured,
    input.source,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

export function toPostgresByteaHex(fingerprintHex: string): string {
  if (!razorpayEvidenceFingerprintHexSchema.safeParse(fingerprintHex).success) {
    throw new BadRequestError('Invalid 32-byte evidence fingerprint.', 'INVALID_EVIDENCE_FINGERPRINT');
  }
  return `\\x${fingerprintHex}`;
}

export type ObservationRecordOutcome<T> =
  | { ok: true; result: T; attempts: number }
  | {
    ok: false;
    retryExhausted: boolean;
    attempts: number;
    errorCode?: string;
    errorMessage: string;
  };

export interface RecordOrderObservationInput {
  mode?: RazorpayMode;
  orderNumber: string;
  providerOrderId: string;
  receipt: string | null;
  amountPaise: number;
  currency: string;
  providerStatus: RazorpayProviderOrderStatus;
  source: RazorpayOrderObservationSource;
  bindingOutcome: RazorpayBindingOutcome;
  observationKey?: string;
  evidenceFingerprintHex?: string;
  retryOptions?: RpcRetryOptions;
}

/**
 * Typed wrapper for `public.razorpay_record_order_observation` (all 11 SQL arguments).
 * Preserves actual observed provider values independently from internal expected values.
 */
export async function recordOrderObservation(
  input: RecordOrderObservationInput,
): Promise<ObservationRecordOutcome<RazorpayOrderObservationResult>> {
  const mode = razorpayModeSchema.parse(input.mode ?? env.RAZORPAY_MODE);
  const orderNumber = razorpayOrderNumberSchema.parse(input.orderNumber.trim().toUpperCase());
  const providerOrderId = razorpayProviderOrderIdSchema.parse(input.providerOrderId.trim());
  const currency = razorpayCurrencySchema.parse(input.currency.trim().toUpperCase());
  const providerStatus = razorpayProviderOrderStatusSchema.parse(input.providerStatus);
  const source = razorpayOrderObservationSourceSchema.parse(input.source);
  const bindingOutcome = razorpayBindingOutcomeSchema.parse(input.bindingOutcome);
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) {
    throw new BadRequestError('Invalid observed order amount.', 'VALIDATION_ERROR');
  }

  const observationKey = razorpayObservationKeySchema.parse(
    input.observationKey ?? buildOrderObservationKey({
      mode,
      source,
      orderNumber,
      providerOrderId,
      bindingOutcome,
      providerStatus,
    }),
  );
  const fingerprintHex = razorpayEvidenceFingerprintHexSchema.parse(
    input.evidenceFingerprintHex ?? computeOrderEvidenceFingerprintHex({
      mode,
      orderNumber,
      providerOrderId,
      receipt: input.receipt,
      amountPaise: input.amountPaise,
      currency,
      providerStatus,
      source,
      bindingOutcome,
    }),
  );

  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      retryExhausted: false,
      attempts: 0,
      errorCode: 'DATABASE_UNAVAILABLE',
      errorMessage: 'Database is unavailable.',
    };
  }

  const client = getSupabaseAdminClient();
  const rpcResult = await executeRpcWithSerializationRetry(
    () => client.rpc('razorpay_record_order_observation', {
      p_mode: mode,
      p_order_number: orderNumber,
      p_provider_order_id: providerOrderId,
      p_receipt: input.receipt,
      p_amount_paise: input.amountPaise,
      p_currency: currency,
      p_provider_status: providerStatus,
      p_source: source,
      p_observation_key: observationKey,
      p_evidence_fingerprint: toPostgresByteaHex(fingerprintHex),
      p_binding_outcome: bindingOutcome,
    }),
    input.retryOptions,
  );

  if (rpcResult.error) {
    return {
      ok: false,
      retryExhausted: rpcResult.retryExhausted,
      attempts: rpcResult.attempts,
      errorCode: rpcResult.error.code,
      errorMessage: rpcResult.error.message || 'Order observation recording failed.',
    };
  }

  const parsed = razorpayOrderObservationResultSchema.safeParse(rpcResult.data);
  if (!parsed.success) {
    return {
      ok: false,
      retryExhausted: false,
      attempts: rpcResult.attempts,
      errorCode: 'INVALID_OBSERVATION_RESPONSE',
      errorMessage: 'Order observation RPC returned an invalid response.',
    };
  }

  return { ok: true, result: parsed.data, attempts: rpcResult.attempts };
}

export interface RecordPaymentObservationInput {
  mode?: RazorpayMode;
  orderNumber: string;
  providerOrderId: string;
  paymentId: string;
  paymentOrderId: string;
  amountPaise: number;
  currency: string;
  providerStatus: RazorpayProviderPaymentStatus;
  captured: boolean;
  source: RazorpayPaymentObservationSource;
  eventId?: string;
  observationKey?: string;
  evidenceFingerprintHex?: string;
  retryOptions?: RpcRetryOptions;
}

/**
 * Typed wrapper for `public.razorpay_record_payment_observation` (all 12 SQL arguments).
 * Preserves actual observed provider values independently from internal expected values.
 */
export async function recordPaymentObservation(
  input: RecordPaymentObservationInput,
): Promise<ObservationRecordOutcome<RazorpayPaymentObservationResult>> {
  const mode = razorpayModeSchema.parse(input.mode ?? env.RAZORPAY_MODE);
  const orderNumber = razorpayOrderNumberSchema.parse(input.orderNumber.trim().toUpperCase());
  const providerOrderId = razorpayProviderOrderIdSchema.parse(input.providerOrderId.trim());
  const paymentId = razorpayPaymentIdSchema.parse(input.paymentId.trim());
  const paymentOrderId = razorpayProviderOrderIdSchema.parse(input.paymentOrderId.trim());
  const currency = razorpayCurrencySchema.parse(input.currency.trim().toUpperCase());
  const providerStatus = razorpayProviderPaymentStatusSchema.parse(input.providerStatus);
  const source = razorpayPaymentObservationSourceSchema.parse(input.source);
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) {
    throw new BadRequestError('Invalid observed payment amount.', 'VALIDATION_ERROR');
  }

  const observationKey = razorpayObservationKeySchema.parse(
    input.observationKey ?? buildPaymentObservationKey({
      mode,
      source,
      orderNumber,
      providerOrderId,
      paymentId,
      providerStatus,
      eventId: input.eventId,
    }),
  );
  const fingerprintHex = razorpayEvidenceFingerprintHexSchema.parse(
    input.evidenceFingerprintHex ?? computePaymentEvidenceFingerprintHex({
      mode,
      orderNumber,
      providerOrderId,
      paymentId,
      paymentOrderId,
      amountPaise: input.amountPaise,
      currency,
      providerStatus,
      captured: input.captured,
      source,
    }),
  );

  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      retryExhausted: false,
      attempts: 0,
      errorCode: 'DATABASE_UNAVAILABLE',
      errorMessage: 'Database is unavailable.',
    };
  }

  const client = getSupabaseAdminClient();
  const rpcResult = await executeRpcWithSerializationRetry(
    () => client.rpc('razorpay_record_payment_observation', {
      p_mode: mode,
      p_order_number: orderNumber,
      p_provider_order_id: providerOrderId,
      p_payment_id: paymentId,
      p_payment_order_id: paymentOrderId,
      p_amount_paise: input.amountPaise,
      p_currency: currency,
      p_provider_status: providerStatus,
      p_captured: input.captured,
      p_source: source,
      p_observation_key: observationKey,
      p_evidence_fingerprint: toPostgresByteaHex(fingerprintHex),
    }),
    input.retryOptions,
  );

  if (rpcResult.error) {
    return {
      ok: false,
      retryExhausted: rpcResult.retryExhausted,
      attempts: rpcResult.attempts,
      errorCode: rpcResult.error.code,
      errorMessage: rpcResult.error.message || 'Payment observation recording failed.',
    };
  }

  const parsed = razorpayPaymentObservationResultSchema.safeParse(rpcResult.data);
  if (!parsed.success) {
    return {
      ok: false,
      retryExhausted: false,
      attempts: rpcResult.attempts,
      errorCode: 'INVALID_OBSERVATION_RESPONSE',
      errorMessage: 'Payment observation RPC returned an invalid response.',
    };
  }

  return { ok: true, result: parsed.data, attempts: rpcResult.attempts };
}

/**
 * Attempts to bind a provider order ID to an internal order via `checkout_bind_razorpay`.
 * Classifies failure into BIND_FAILED, BIND_AMBIGUOUS, or RETRY_EXHAUSTED without
 * throwing away diagnostic detail.
 */
export async function bindRazorpayOrder(
  orderNumber: string,
  razorpayOrderId: string,
  retryOptions?: RpcRetryOptions,
): Promise<RazorpayBindingResult> {
  const normalizedOrderNumber = orderNumber.trim().toUpperCase();
  const normalizedProviderId = razorpayOrderId.trim();
  if (!isSupabaseConfigured()) {
    return {
      bound: false,
      status: 'BIND_AMBIGUOUS',
      providerOrderId: normalizedProviderId,
      errorCode: 'DATABASE_UNAVAILABLE',
    };
  }

  const client = getSupabaseAdminClient();
  const rpcResult = await executeRpcWithSerializationRetry(
    () => client.rpc('checkout_bind_razorpay', {
      p_mode: env.RAZORPAY_MODE,
      p_order_number: normalizedOrderNumber,
      p_razorpay_order_id: normalizedProviderId,
    }),
    retryOptions,
  );

  if (rpcResult.retryExhausted) {
    return {
      bound: false,
      status: 'RETRY_EXHAUSTED',
      providerOrderId: normalizedProviderId,
      errorCode: rpcResult.error?.code ?? '40001',
    };
  }

  if (rpcResult.error) {
    const message = String(rpcResult.error.message || '');
    const isExplicitRejection = /Provider binding rejected|Provider binding conflicts|Invalid binding/i.test(message);
    return {
      bound: false,
      status: isExplicitRejection ? 'BIND_FAILED' : 'BIND_AMBIGUOUS',
      providerOrderId: normalizedProviderId,
      errorCode: rpcResult.error.code,
    };
  }

  if (rpcResult.data !== true) {
    return {
      bound: false,
      status: 'BIND_AMBIGUOUS',
      providerOrderId: normalizedProviderId,
      errorCode: 'BIND_NOT_CONFIRMED',
    };
  }

  return {
    bound: true,
    status: 'BOUND',
    providerOrderId: normalizedProviderId,
  };
}

/**
 * Attaches the created Razorpay order ID to the internal database order.
 */
export async function attachRazorpayOrderIdToOrder(
  orderNumber: string,
  razorpayOrderId: string,
): Promise<boolean> {
  const result = await bindRazorpayOrder(orderNumber, razorpayOrderId);
  if (!result.bound) {
    throw new ServiceUnavailableError(
      result.status === 'RETRY_EXHAUSTED'
        ? 'Provider binding requires retry after contention.'
        : 'Failed to bind Razorpay order ID.',
      result.status === 'RETRY_EXHAUSTED' ? 'PAYMENT_RECONCILIATION_RETRY_REQUIRED' : 'DATABASE_UNAVAILABLE',
    );
  }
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
  retryOptions?: RpcRetryOptions;
}): Promise<RazorpayGatewayRecordResult> {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw new BadRequestError('Invalid verified amount.', 'PAYMENT_AMOUNT_VERIFICATION_REQUIRED');
  }
  const rpcResult = await executeRpcWithSerializationRetry(
    () => getSupabaseAdminClient().rpc('checkout_record_razorpay', {
      p_mode: env.RAZORPAY_MODE,
      p_provider_order_id: input.providerOrderId ?? null,
      p_payment_id: input.paymentId,
      p_amount: input.amount,
      p_event_type: input.eventType,
      p_event_id: input.eventId ?? null,
      p_order_number: input.orderNumber ?? null,
      p_refund_id: input.refundId ?? null,
    }),
    input.retryOptions,
  );
  if (rpcResult.retryExhausted) {
    throw new ServiceUnavailableError(
      'Payment recording encountered contention; retry required.',
      'PAYMENT_RECONCILIATION_RETRY_REQUIRED',
    );
  }
  if (rpcResult.error || !rpcResult.data) {
    throw new ServiceUnavailableError('Payment requires reconciliation.', 'PAYMENT_VERIFICATION_FAILED');
  }
  const parsed = razorpayGatewayRecordResultSchema.safeParse(rpcResult.data);
  if (!parsed.success) {
    throw new ServiceUnavailableError('Payment ledger returned an invalid response.', 'PAYMENT_VERIFICATION_FAILED');
  }
  return parsed.data;
}

export interface RazorpayReconciliationResult {
  status: 'ORDER_EXISTS' | 'CAPTURED_PAYMENT_EXISTS' | 'UNCERTAIN';
  order?: RazorpayOrder;
  capturedPayment?: RazorpayPaymentEvidence;
  payments: RazorpayPaymentEvidence[];
  capturedPayments: RazorpayPaymentEvidence[];
  authorizedPayments: RazorpayPaymentEvidence[];
  failedPayments: RazorpayPaymentEvidence[];
  mismatchedPayments: RazorpayPaymentEvidence[];
  error?: Error;
}

/**
 * Reconciles provider state for an order against Razorpay API.
 * Retains and categorizes all validated payment attempts instead of selecting only the first capture.
 */
export async function reconcileRazorpayOrder(
  orderNumber: string,
  providerOrderId?: string,
): Promise<RazorpayReconciliationResult> {
  const emptyAttempts = {
    payments: [] as RazorpayPaymentEvidence[],
    capturedPayments: [] as RazorpayPaymentEvidence[],
    authorizedPayments: [] as RazorpayPaymentEvidence[],
    failedPayments: [] as RazorpayPaymentEvidence[],
    mismatchedPayments: [] as RazorpayPaymentEvidence[],
  };
  try {
    const gateway = getRazorpayGatewayClient();
    const existingOrder = providerOrderId
      ? await gateway.fetchOrder(providerOrderId)
      : await gateway.fetchOrderByReceipt(providerReceipt(orderNumber));
    if (!existingOrder) {
      // SAFEGUARD: An empty lookup does NOT prove payment cannot succeed or order is absent.
      return { status: 'UNCERTAIN', ...emptyAttempts };
    }

    const payments = await gateway.fetchOrderPayments(existingOrder.id);
    const capturedPayments: RazorpayPaymentEvidence[] = [];
    const authorizedPayments: RazorpayPaymentEvidence[] = [];
    const failedPayments: RazorpayPaymentEvidence[] = [];
    const mismatchedPayments: RazorpayPaymentEvidence[] = [];

    for (const payment of payments) {
      if (payment.order_id !== existingOrder.id) {
        mismatchedPayments.push(payment);
      }
      if (payment.status === 'captured') {
        capturedPayments.push(payment);
      } else if (payment.status === 'authorized') {
        authorizedPayments.push(payment);
      } else if (payment.status === 'failed') {
        failedPayments.push(payment);
      }
    }

    if (capturedPayments.length > 0) {
      return {
        status: capturedPayments.length === 1 && mismatchedPayments.length === 0
          ? 'CAPTURED_PAYMENT_EXISTS'
          : 'UNCERTAIN',
        order: existingOrder,
        capturedPayment: capturedPayments[0],
        payments,
        capturedPayments,
        authorizedPayments,
        failedPayments,
        mismatchedPayments,
      };
    }

    if (mismatchedPayments.length > 0 || authorizedPayments.length > 0 || payments.some(p => p.status !== 'failed')) {
      return {
        status: 'UNCERTAIN',
        order: existingOrder,
        payments,
        capturedPayments,
        authorizedPayments,
        failedPayments,
        mismatchedPayments,
      };
    }
    return {
      status: 'ORDER_EXISTS',
      order: existingOrder,
      payments,
      capturedPayments,
      authorizedPayments,
      failedPayments,
      mismatchedPayments,
    };
  } catch (err: unknown) {
    return {
      status: 'UNCERTAIN',
      ...emptyAttempts,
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
