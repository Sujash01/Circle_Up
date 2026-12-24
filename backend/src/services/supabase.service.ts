import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { moneyPaiseSchema, paymentMethodSchema } from '@circleup/shared';
import { env } from '../config/env.js';
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  UnprocessableEntityError,
} from '../errors/AppError.js';

let cachedClient: SupabaseClient | null = null;
let cachedAnonClient: SupabaseClient | null = null;

/**
 * Checks whether privileged Supabase server environment variables have been supplied.
 * Strictly requires SUPABASE_SERVICE_ROLE_KEY. The anon key is NEVER used as a fallback.
 */
export function isSupabaseConfigured(): boolean {
  return areSupabaseCredentialsValid();
}

function areSupabaseCredentialsValid(): boolean {
  const url = env.SUPABASE_URL?.trim();
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  return Boolean(
    url &&
    serviceKey &&
    (url.startsWith('https://') || url.startsWith('http://')) &&
    !url.includes('placeholder') &&
    !url.includes('xyz.supabase.co') &&
    !url.includes('<project-id>') &&
    serviceKey.length >= 20 &&
    !serviceKey.includes('placeholder') &&
    !serviceKey.includes('your-service-role') &&
    !serviceKey.includes('replace-with')
  );
}

/**
 * Backward compatibility alias for isSupabaseConfigured().
 */
export const isSupabaseBackendConfigured = isSupabaseConfigured;

/**
 * Checks whether privileged Supabase server environment variables have been supplied
 * AND the production monetary reconciliation gate is verified for checkout mutation.
 */
export function isSupabaseCheckoutConfigured(): boolean {
  if (!isSupabaseConfigured()) return false;

  if (env.NODE_ENV === 'production' && !env.STOREFRONT_CHECKOUT_ENABLED) {
    return false;
  }

  // Monetary-Unit Safety Gate:
  // CircleUp canonical unit is integer paise (1 INR = 100 paise).
  // In production, Supabase checkout cannot be activated until product catalog
  // monetary units have been audited and confirmed.
  if (env.NODE_ENV === 'production' && !env.MONETARY_RECONCILIATION_VERIFIED) {
    return false;
  }

  return true;
}

/**
 * Instantiates or retrieves the privileged Supabase client for backend execution.
 * Fails closed if SUPABASE_SERVICE_ROLE_KEY is missing or invalid.
 */
export function getSupabaseAdminClient(): SupabaseClient {
  if (cachedClient) return cachedClient;

  const url = env.SUPABASE_URL;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceKey || !areSupabaseCredentialsValid()) {
    throw new ServiceUnavailableError(
      'Privileged Supabase server configuration is missing or invalid. Valid SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.',
      'DATABASE_UNAVAILABLE',
    );
  }

  cachedClient = createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return cachedClient;
}

/**
 * Canonical singleton alias: getSupabaseServiceClient returns the exact same
 * privileged singleton instance as getSupabaseAdminClient.
 */
export const getSupabaseServiceClient = getSupabaseAdminClient;

/**
 * Instantiates or retrieves the unprivileged public Supabase client using SUPABASE_ANON_KEY.
 * Used strictly for public client-side/unprivileged contexts.
 * Fails closed if SUPABASE_ANON_KEY is missing or placeholder.
 */
export function getSupabaseAnonClient(): SupabaseClient {
  if (cachedAnonClient) return cachedAnonClient;

  const url = env.SUPABASE_URL?.trim();
  const anonKey = env.SUPABASE_ANON_KEY?.trim();

  if (
    !url ||
    !anonKey ||
    !(url.startsWith('https://') || url.startsWith('http://')) ||
    url.includes('placeholder') ||
    url.includes('xyz.supabase.co') ||
    url.includes('<project-id>') ||
    anonKey.includes('placeholder') ||
    anonKey.includes('replace-with') ||
    anonKey.length < 20
  ) {
    throw new ServiceUnavailableError(
      'Supabase public configuration is missing or invalid. Valid SUPABASE_URL and SUPABASE_ANON_KEY are required.',
      'CONFIG_UNAVAILABLE',
    );
  }

  cachedAnonClient = createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return cachedAnonClient;
}

/**
 * Resets cached Supabase clients. Exclusively used by automated test fixtures.
 */
export function resetSupabaseClientForTesting(): void {
  cachedClient = null;
  cachedAnonClient = null;
}

export interface StorefrontCheckoutRpcParams {
  p_mode?: 'test' | 'live';
  p_key_hash: string;
  p_fingerprint: string;
  p_customer_id: string | null;
  p_customer: {
    name: string;
    email: string;
    phone: string;
  };
  p_shipping_address: {
    addressLine: string;
    city: string;
    state: string;
    postalCode: string;
    country?: string;
    landmark?: string;
  };
  p_items: Array<{
    serialNumber: string;
    variantId?: string;
    quantity: number;
    size?: string;
  }>;
  p_payment_method: string;
  p_promo_code?: string | null;
  p_notes?: string | null;
  p_guest_access_token_hash?: string | null;
  p_guest_access_expires_at?: string | null;
  p_order_number?: string | null;
}

const storefrontCheckoutRpcResponseSchema = z.object({
  initiateProvider: z.boolean().optional(),
  creationToken: z.string().uuid().optional(),
  providerOrderId: z.string().regex(/^order_[A-Za-z0-9_]+$/).nullish(),
  id: z.string().min(1),
  orderNumber: z.string().min(1),
  customerId: z.string().nullable().optional(),
  customer: z.object({
    name: z.string().min(1),
    email: z.string().email(),
    phone: z.string().min(1),
  }),
  shippingAddress: z.object({
    addressLine: z.string().min(1),
    city: z.string().min(1),
    state: z.string().min(1),
    postalCode: z.string().min(1),
  }),
  items: z.array(z.object({
    productId: z.string().min(1),
    serialNumber: z.string().min(1),
    name: z.string().min(1),
    price: moneyPaiseSchema,
    quantity: z.number().int().min(1).max(10),
    size: z.string(),
    image: z.string(),
    slug: z.string().optional(),
  })).min(1),
  subtotal: moneyPaiseSchema,
  discount: moneyPaiseSchema,
  deliveryFee: moneyPaiseSchema,
  totalAmount: moneyPaiseSchema,
  status: z.enum(['PENDING', 'CONFIRMED']),
  paymentMethod: paymentMethodSchema,
  paymentStatus: z.enum(['PENDING', 'PAID']),
  promoCode: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  guestAccessToken: z.string().nullable().optional(),
  createdAt: z.string().datetime({ offset: true }).regex(/(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/),
}).superRefine((order, context) => {
  const itemSubtotal = order.items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  if (!Number.isSafeInteger(itemSubtotal) || itemSubtotal !== order.subtotal) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['subtotal'], message: 'Checkout subtotal does not match its items.' });
  }
  if (order.discount > order.subtotal || order.totalAmount !== order.subtotal - order.discount + order.deliveryFee) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['totalAmount'], message: 'Checkout total is inconsistent.' });
  }
});

export type StorefrontCheckoutRpcResponse = z.infer<typeof storefrontCheckoutRpcResponseSchema>;

export async function executeStorefrontCheckoutRpc(
  params: StorefrontCheckoutRpcParams,
  clientOverride?: SupabaseClient,
): Promise<StorefrontCheckoutRpcResponse> {
  if (env.NODE_ENV === 'production' && !env.MONETARY_RECONCILIATION_VERIFIED) {
    throw new ServiceUnavailableError(
      'Storefront checkout via Supabase is blocked in production: product catalog monetary units (paise vs rupees) have not been verified. Set MONETARY_RECONCILIATION_VERIFIED=true only after verifying database prices.',
      'MONETARY_RECONCILIATION_REQUIRED',
    );
  }

  const client = clientOverride || getSupabaseAdminClient();

  const { data, error } = await client.rpc('process_storefront_checkout', params);

  if (error) {
    handlePostgresCheckoutError(error);
  }

  const parsedResponse = storefrontCheckoutRpcResponseSchema.safeParse(data);
  if (!parsedResponse.success) {
    throw new ServiceUnavailableError(
      'Checkout transaction returned an invalid response.',
      'CHECKOUT_RESPONSE_INVALID',
    );
  }

  return parsedResponse.data;
}

export interface PostgresRpcError {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
}

export interface RpcRetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface RpcRetryResult<T> {
  data: T | null;
  error: PostgresRpcError | null;
  attempts: number;
  retryExhausted: boolean;
}

const MAX_DB_SERIALIZATION_ATTEMPTS = 3;

export function isRetryableSerializationError(
  error: PostgresRpcError | null | undefined,
): boolean {
  if (!error || error.code !== '40001') return false;
  const msg = String(error.message || '');
  if (/REVIEW_REFRESH_REQUIRED|conflicting|invalid|insufficient|unauthorized|forbidden/i.test(msg)) {
    return false;
  }
  return true;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes a single database RPC operation with bounded retries strictly for
 * PostgreSQL serialization failures (SQLSTATE 40001).
 *
 * Each retry invokes `operation()` anew so PostgREST executes a fresh transaction.
 * Invalid inputs, authorization errors, conflicting decisions, and
 * REVIEW_REFRESH_REQUIRED are never retried.
 */
export async function executeRpcWithSerializationRetry<T>(
  operation: () => PromiseLike<{ data: T | null; error: PostgresRpcError | null }>,
  options: RpcRetryOptions = {},
): Promise<RpcRetryResult<T>> {
  const maxAttempts = Math.min(
    Math.max(1, Math.trunc(options.maxAttempts ?? MAX_DB_SERIALIZATION_ATTEMPTS)),
    MAX_DB_SERIALIZATION_ATTEMPTS,
  );
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 25);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 250);
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;

  let lastError: PostgresRpcError | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await operation();
    if (!response.error) {
      return {
        data: response.data,
        error: null,
        attempts: attempt,
        retryExhausted: false,
      };
    }

    lastError = response.error;
    if (!isRetryableSerializationError(response.error)) {
      return {
        data: null,
        error: lastError,
        attempts: attempt,
        retryExhausted: false,
      };
    }

    if (attempt < maxAttempts) {
      const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
      const jitteredDelay = Math.round(expDelay * (0.5 + 0.5 * random()));
      if (jitteredDelay > 0) {
        await sleep(jitteredDelay);
      }
    }
  }

  return {
    data: null,
    error: lastError,
    attempts: maxAttempts,
    retryExhausted: true,
  };
}

export function handlePostgresCheckoutError(error: PostgresRpcError): never {
  const rawMessage = error.message || '';
  let parsedCode = 'DATABASE_ERROR';
  let parsedMessage = rawMessage;

  try {
    const jsonStart = rawMessage.indexOf('{');
    const jsonEnd = rawMessage.lastIndexOf('}');
    if (jsonStart !== -1 && jsonEnd !== -1) {
      const parsed = JSON.parse(rawMessage.slice(jsonStart, jsonEnd + 1)) as {
        code?: string;
        message?: string;
      };
      if (parsed.code) parsedCode = parsed.code;
      if (parsed.message) parsedMessage = parsed.message;
    }
  } catch {
    // Keep rawMessage
  }

  switch (parsedCode) {
    case 'OUT_OF_STOCK':
    case 'INVENTORY_RACE_CONDITION':
    case 'INVALID_QUANTITY':
    case 'INVALID_VARIANT':
    case 'SIZE_REQUIRED':
    case 'VALIDATION_ERROR':
    case 'MISSING_CUSTOMER_INFO':
    case 'INCOMPLETE_ADDRESS':
    case 'EMPTY_ORDER_ITEMS':
    case 'COUPON_REQUIRED':
    case 'UNSUPPORTED_COUPON_TYPE':
      throw new BadRequestError(parsedMessage, parsedCode);

    case 'PRODUCT_NOT_ORDERABLE':
      throw new NotFoundError(parsedMessage, parsedCode);

    case 'IDEMPOTENCY_KEY_REUSED':
    case 'CHECKOUT_IN_PROGRESS':
    case 'COUPON_RESERVATION_FAILED':
      throw new ConflictError(parsedMessage, parsedCode);

    case 'INVALID_PRODUCT_PRICE':
    case 'INVALID_ORDER_TOTAL':
    case 'INVALID_COUPON_DISCOUNT':
      throw new UnprocessableEntityError(parsedMessage, parsedCode);

    case 'PAYMENT_PROVIDER_UNAVAILABLE':
    case 'PAYMENT_METHOD_UNAVAILABLE':
    case 'DATABASE_UNAVAILABLE':
    case 'TRANSACTIONS_UNAVAILABLE':
    case 'CHECKOUT_NOT_COMMITTED':
    case 'CHECKOUT_TRANSACTION_FAILED':
      throw new ServiceUnavailableError(parsedMessage, parsedCode);

    default:
      throw new ServiceUnavailableError(
        parsedMessage || 'Checkout operation failed.',
        'CHECKOUT_TRANSACTION_FAILED',
      );
  }
}
