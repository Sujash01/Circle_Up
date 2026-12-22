import crypto from 'crypto';
import { createHash } from 'crypto';
import {
  BadRequestError,
  NotFoundError,
  ServiceUnavailableError,
} from '../../errors/AppError.js';
import { buildPaginationMeta, parsePagination } from '../../utils/pagination.js';
import type { CreateOrderPayload } from '@circleup/shared';
import { env } from '../../config/env.js';
import { getConfiguredWhatsappNumber, settingsRepository } from '../../repositories/settings.repository.js';
import {
  createRazorpayOrder,
  flagGatewayReview,
  fetchRazorpayOrderByReceipt,
  getRazorpayCredentials,
  attachRazorpayOrderIdToOrder,
  reconcileRazorpayOrder,
  recordGatewayEvidence,
  isCapturedPaymentForOrder,
  providerReceipt,
} from '../../services/razorpay.service.js';
import {
  isSupabaseCheckoutConfigured,
  isSupabaseConfigured,
  executeStorefrontCheckoutRpc,
  getSupabaseAdminClient,
} from '../../services/supabase.service.js';

type SupabaseOrderRow = Record<string, unknown>;

function mapSupabaseOrder(row: SupabaseOrderRow): Record<string, unknown> {
  const address = row.shipping_address && typeof row.shipping_address === 'object'
    ? row.shipping_address as Record<string, unknown>
    : {};
  const items = Array.isArray(row.order_items) ? row.order_items : Array.isArray(row.items) ? row.items : [];
  const guestHash = row.guest_access_token_hash || null;
  return {
    id: String(row.id),
    orderNumber: String(row.order_number || ''),
    customerId: row.customer_id || null,
    guestAccessTokenHash: guestHash,
    guestAccessToken: guestHash,
    guestAccessExpiresAt: row.guest_access_expires_at || null,
    customer: {
      name: String(row.customer_name || ''),
      email: String(row.customer_email || ''),
      phone: String(row.customer_phone || ''),
    },
    shippingAddress: address,
    items: items.map((item: SupabaseOrderRow) => ({
      productId: item.product_id ? String(item.product_id) : undefined,
      serialNumber: String(item.serial_number || ''),
      name: String(item.name || ''),
      price: Number(item.price || 0),
      quantity: Number(item.quantity || 0),
      size: item.size || '',
      color: item.color || '',
      image: item.image_url || '',
      slug: item.slug || '',
    })),
    subtotal: Number(row.subtotal || 0),
    discount: Number(row.discount_amount || 0),
    deliveryFee: Number(row.shipping_amount || 0),
    totalAmount: Number(row.total_amount || 0),
    status: row.status,
    paymentMethod: row.payment_method,
    razorpayOrderId: row.razorpay_order_id,
    paymentStatus: row.payment_status,
    trackingNumber: row.tracking_number || '',
    courier: row.courier || '',
    promoCode: row.promo_code || '',
    notes: row.notes || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function throwOrderStorageError(message: string): never {
  throw new ServiceUnavailableError(message, 'DATABASE_UNAVAILABLE');
}

export function getKolkataDateString(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value ?? '00';
  const month = parts.find((p) => p.type === 'month')?.value ?? '00';
  const day = parts.find((p) => p.type === 'day')?.value ?? '00';
  return `${year}${month}${day}`;
}

export function generateOrderNumber(date: Date = new Date()): string {
  const dateStr = getKolkataDateString(date);
  // Complete unhyphenated UUID v4 (32 hex characters) providing 122 bits of cryptographic entropy
  const cryptoSuffix = crypto.randomUUID().replace(/-/g, '').toUpperCase();
  return `ORD-${dateStr}-${cryptoSuffix}`;
}

function getGuestTokenSecret(): string {
  const secret = env.GUEST_ORDER_TOKEN_SECRET;
  if (!secret || secret.length < 32) {
    if (env.NODE_ENV === 'test') {
      return 'circleup-test-guest-token-secret-at-least-32';
    }
    throw new Error('GUEST_ORDER_TOKEN_SECRET must be configured with at least 32 characters.');
  }
  return secret;
}

export function issueGuestAccessToken(orderNumber?: string): string {
  const secret = getGuestTokenSecret();
  // 32 cryptographically secure random bytes (256 bits of entropy)
  const randomEntropy = crypto.randomBytes(32).toString('hex');
  const payload = orderNumber ? `${orderNumber.trim().toUpperCase()}:${randomEntropy}` : randomEntropy;
  const signature = crypto.createHmac('sha256', secret).update(`circleup:guest-token:${payload}`).digest('hex');
  return `${payload}.${signature}`;
}

export function hashGuestToken(token: string): string {
  return crypto.createHash('sha256').update(token.trim()).digest('hex');
}

export const orderService = {
  generateOrderNumber,
  issueGuestAccessToken,
  verifyGuestAccessToken(
    providedToken: string,
    storedTokenOrHash?: string | null,
    expiresAt?: Date | null,
    orderNumber?: string | null,
  ): boolean {
    if (!providedToken || !storedTokenOrHash) return false;
    if (expiresAt && new Date() > new Date(expiresAt)) return false;
    try {
      const cleanProvided = providedToken.trim();
      const cleanStored = storedTokenOrHash.trim();

      // 1. Verify cryptographic HMAC signature if token format is payload.signature
      const dotIndex = cleanProvided.lastIndexOf('.');
      if (dotIndex > 0) {
        const payload = cleanProvided.substring(0, dotIndex);
        const signature = cleanProvided.substring(dotIndex + 1);
        const secret = getGuestTokenSecret();
        const expectedSig = crypto
          .createHmac('sha256', secret)
          .update(`circleup:guest-token:${payload}`)
          .digest('hex');

        const bufSig = Buffer.from(signature);
        const bufExpected = Buffer.from(expectedSig);
        if (bufSig.length !== bufExpected.length || !crypto.timingSafeEqual(bufSig, bufExpected)) {
          return false;
        }

        // If orderNumber is specified, ensure the payload matches the target order
        if (orderNumber && payload.includes(':')) {
          const [tokenOrderNumber] = payload.split(':');
          if (tokenOrderNumber !== orderNumber.trim().toUpperCase()) {
            return false;
          }
        }
      }

      // 2. Authoritative check: stored value MUST match the SHA-256 hash of the provided token
      const providedHash = hashGuestToken(cleanProvided);
      const bufProvidedHash = Buffer.from(providedHash);
      const bufStored = Buffer.from(cleanStored);

      if (
        bufProvidedHash.length === bufStored.length &&
        crypto.timingSafeEqual(bufProvidedHash, bufStored)
      ) {
        return true;
      }

      // 3. Stored hash is NEVER accepted as a direct token (legacy direct match branch removed)
      return false;
    } catch {
      return false;
    }
  },

  async revokeGuestAccessToken(orderNumber: string): Promise<boolean> {
    const cleanNum = orderNumber.trim().toUpperCase();
    const { data, error } = await getSupabaseAdminClient()
      .from('orders')
      .update({ guest_access_token_hash: null, guest_access_expires_at: new Date(0).toISOString() })
      .eq('order_number', cleanNum)
      .select('id')
      .maybeSingle();
    if (error) throwOrderStorageError(`Failed to revoke guest order access: ${error.message}`);
    return Boolean(data);
  },

  async rotateGuestAccessToken(orderNumber: string): Promise<string> {
    const cleanNum = orderNumber.trim().toUpperCase();
    const newRawToken = issueGuestAccessToken(cleanNum);
    const newHash = hashGuestToken(newRawToken);
    const newExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const { data, error } = await getSupabaseAdminClient()
      .from('orders')
      .update({ guest_access_token_hash: newHash, guest_access_expires_at: newExpiresAt.toISOString() })
      .eq('order_number', cleanNum)
      .select('id')
      .maybeSingle();
    if (error) throwOrderStorageError(`Failed to rotate guest order access: ${error.message}`);
    if (!data) {
      throw new NotFoundError(`Order ${orderNumber} not found`, 'ORDER_NOT_FOUND');
    }

    return newRawToken;
  },

  async createOrder(payload: CreateOrderPayload & { idempotencyKey: string }) {
    const { customer, shippingAddress, items, paymentMethod } = payload;

    // Disallow new Cash on Delivery orders from storefront checkout
    if (paymentMethod === 'CASH_ON_DELIVERY') {
      throw new BadRequestError(
        'Cash on Delivery is no longer available as a checkout option. Please complete your order securely with Razorpay.',
        'PAYMENT_METHOD_DISALLOWED',
      );
    }

    if (paymentMethod === 'WHATSAPP_UPI') {
      const settings = await settingsRepository.getSettings();
      if (!settings.isWhatsappVerified || !getConfiguredWhatsappNumber(settings.whatsappNumber)) {
        throw new ServiceUnavailableError(
          'WhatsApp / UPI payment is temporarily unavailable because store contact details have not been verified.',
          'PAYMENT_METHOD_UNAVAILABLE',
        );
      }
    }

    if (!customer?.name || !customer?.email || !customer?.phone) {
      throw new BadRequestError('Customer name, email, and phone are required.', 'MISSING_CUSTOMER_INFO');
    }

    if (!shippingAddress?.addressLine || !shippingAddress?.city || !shippingAddress?.state || !shippingAddress?.postalCode) {
      throw new BadRequestError('Complete delivery address (line, city, state, postal code) is required.', 'INCOMPLETE_ADDRESS');
    }

    if (!Array.isArray(items) || items.length === 0) {
      throw new BadRequestError('Order must contain at least one item.', 'EMPTY_ORDER_ITEMS');
    }

    return this.createOrderSupabase(payload);
  },

  async createOrderSupabase(payload: CreateOrderPayload & { idempotencyKey: string }) {
    const { customer, shippingAddress, items, promoCode, paymentMethod, notes, customerId, idempotencyKey } = payload;
    const effectivePaymentMethod = paymentMethod || 'RAZORPAY';
    const isOnlinePayment = effectivePaymentMethod === 'RAZORPAY' || effectivePaymentMethod === 'ONLINE_UPI';
    const razorpayCredentials = isOnlinePayment ? getRazorpayCredentials() : undefined;
    if (isOnlinePayment && (!razorpayCredentials || effectivePaymentMethod !== 'RAZORPAY')) {
      throw new ServiceUnavailableError(
        'Razorpay online payment is unavailable.',
        'PAYMENT_PROVIDER_UNAVAILABLE',
      );
    }

    // 1. Fail closed if monetary gate is unverified in production
    if ((isOnlinePayment || env.NODE_ENV === 'production') && !env.MONETARY_RECONCILIATION_VERIFIED) {
      throw new ServiceUnavailableError(
        'Storefront checkout via Supabase is blocked in production: product catalog monetary units (paise vs rupees) have not been verified. Set MONETARY_RECONCILIATION_VERIFIED=true only after verifying database prices.',
        'MONETARY_RECONCILIATION_REQUIRED',
      );
    }

    if (isOnlinePayment && !env.STOREFRONT_CHECKOUT_ENABLED) {
      throw new ServiceUnavailableError('Online checkout is disabled.', 'PAYMENT_PROVIDER_UNAVAILABLE');
    }

    // 2. Fail closed if privileged Supabase credentials are missing or unconfigured
    if (!isSupabaseCheckoutConfigured()) {
      throw new ServiceUnavailableError(
        'Privileged Supabase server configuration is missing. SUPABASE_SERVICE_ROLE_KEY is required for storefront checkout.',
        'DATABASE_UNAVAILABLE',
      );
    }

    const keyHash = createHash('sha256').update(idempotencyKey).digest('hex');
    const fingerprint = createHash('sha256').update(JSON.stringify({ customer, shippingAddress, items, promoCode, paymentMethod, notes, customerId })).digest('hex');

    const orderNumber = generateOrderNumber();
    // Reconstruct the same signed guest credential on replay, including on another worker.
    const tokenFor = (number: string) => {
      if (customerId) return undefined;
      const secret = getGuestTokenSecret();
      const nonce = crypto.createHmac('sha256', secret).update('checkout:' + keyHash + ':' + fingerprint).digest('hex');
      const payload = number + ':' + nonce;
      return payload + '.' + crypto.createHmac('sha256', secret).update('circleup:guest-token:' + payload).digest('hex');
    };
    const rawGuestToken = tokenFor(orderNumber);
    const guestAccessTokenHash = rawGuestToken ? hashGuestToken(rawGuestToken) : null;
    const guestAccessExpiresAt = customerId
      ? null
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    // 3. Authoritative Supabase atomic RPC execution path
    // Zero catch-and-fallback to legacy databases: all RPC errors or database failures throw directly
    const rpcResult = await executeStorefrontCheckoutRpc({
      ...(isOnlinePayment ? { p_mode: env.RAZORPAY_MODE } : {}),
      p_key_hash: keyHash,
      p_fingerprint: fingerprint,
      p_customer_id: customerId || null,
      p_customer: {
        name: customer.name.trim(),
        email: customer.email.trim().toLowerCase(),
        phone: customer.phone.trim(),
      },
      p_shipping_address: shippingAddress,
      p_items: items.map((it) => ({
        serialNumber: it.serialNumber.trim().toUpperCase(),
        variantId: it.variantId,
        quantity: it.quantity,
        size: it.size,
      })),
      p_payment_method: effectivePaymentMethod,
      p_promo_code: promoCode ? promoCode.trim().toUpperCase() : null,
      p_notes: notes ? notes.trim() : null,
      p_guest_access_token_hash: guestAccessTokenHash,
      p_guest_access_expires_at: guestAccessExpiresAt,
      p_order_number: orderNumber,
    });

    const { initiateProvider, providerOrderId, creationToken, ...order } = rpcResult;
    let providerId = providerOrderId;
    if (razorpayCredentials) {
      if (initiateProvider) {
        const created = await createRazorpayOrder({
          amountPaise: order.totalAmount, internalOrderNumber: order.orderNumber,
        }).catch(async (error: unknown) => {
          if (creationToken && error instanceof ServiceUnavailableError && error.code === 'PROVIDER_CREATION_DENIED') {
            const receipt = providerReceipt(order.orderNumber);
            // Only a successful, well-formed empty collection qualifies. Failed lookups are uncertain.
            const existing = await fetchRazorpayOrderByReceipt(receipt).catch(() => undefined);
            if (existing === null) {
              const released = await getSupabaseAdminClient().rpc('checkout_release_denied_creation', {
                p_order_number: order.orderNumber, p_mode: env.RAZORPAY_MODE, p_creation_token: creationToken,
                p_receipt: receipt, p_rejection: 'AUTHENTICATION_FAILED', p_matching_orders: 0,
              });
              if (!released.error && released.data === true) throw error;
            }
          }
          await flagGatewayReview(order.orderNumber, 'UNCERTAIN');
          throw new ServiceUnavailableError('Payment creation requires review for ' + order.orderNumber, 'CHECKOUT_IN_PROGRESS');
        });
        providerId = created.id;
      } else {
        // A lost response or concurrent retry may only recover an existing provider order.
        const recovery = await reconcileRazorpayOrder(order.orderNumber, providerOrderId ?? undefined);
        const found = recovery.order;
        if (recovery.status !== 'ORDER_EXISTS' || !found || found.receipt !== providerReceipt(order.orderNumber)
            || (providerOrderId && found.id !== providerOrderId) || found.amount !== order.totalAmount
            || found.currency !== 'INR' || !['created', 'attempted'].includes(found.status)) {
          throw new ServiceUnavailableError('Payment is being reconciled for ' + order.orderNumber + '. If debited, do not pay again.', 'CHECKOUT_IN_PROGRESS');
        }
        providerId = found.id;
      }
      if (!providerOrderId) await attachRazorpayOrderIdToOrder(order.orderNumber, providerId);
    }
    const finalResponse = {
      ...order,
      guestAccessToken: tokenFor(order.orderNumber),
      razorpay: razorpayCredentials && providerId ? {
        orderId: providerId, keyId: razorpayCredentials.keyId, amount: order.totalAmount, currency: 'INR',
      } : undefined,
    };

    return finalResponse;
  },

  async listCustomerOrders(customerId: string, query: { page?: unknown; limit?: unknown }) {
    const { page, limit, skip } = parsePagination(query);
    let result;
    try {
      result = await getSupabaseAdminClient()
        .from('orders')
        .select('*, order_items(*)', { count: 'exact' })
        .eq('customer_id', customerId)
        .order('created_at', { ascending: false })
        .range(skip, skip + limit - 1);
    } catch {
      throwOrderStorageError('Failed to retrieve customer orders from Supabase.');
    }
    const { data, error, count } = result;
    if (error) throwOrderStorageError(`Failed to retrieve customer orders: ${error.message}`);
    const orders = (data || []).map((row: SupabaseOrderRow) => mapSupabaseOrder(row));
    const total = typeof count === 'number' ? count : orders.length;

    return {
      orders,
      meta: buildPaginationMeta(page, limit, total),
    };
  },

  async listOrders(query: { page?: unknown; limit?: unknown; status?: string; phone?: string }) {
    const { page, limit, skip } = parsePagination(query);
    let request = getSupabaseAdminClient().from('orders')
      .select('*, order_items(*)', { count: 'exact' })
      .order('created_at', { ascending: false });
    if (query.status && query.status.toLowerCase() !== 'all') request = request.eq('status', query.status.toUpperCase());
    if (query.phone?.trim()) request = request.eq('customer_phone', query.phone.trim());
    let result;
    try {
      result = await request.range(skip, skip + limit - 1);
    } catch {
      throwOrderStorageError('Failed to retrieve orders from Supabase.');
    }
    const { data, error, count } = result;
    if (error) throwOrderStorageError(`Failed to retrieve orders: ${error.message}`);
    const orders = (data || []).map((row: SupabaseOrderRow) => mapSupabaseOrder(row));
    const total = typeof count === 'number' ? count : orders.length;
    return {
      orders,
      meta: buildPaginationMeta(page, limit, total),
    };
  },

  async getOrderByNumber(orderNumber: string) {
    const cleanNum = orderNumber.trim().toUpperCase();
    let result;
    try {
      result = await getSupabaseAdminClient()
        .from('orders')
        .select('*, order_items(*)')
        .eq('order_number', cleanNum)
        .maybeSingle();
    } catch {
      throwOrderStorageError(`Failed to retrieve order ${cleanNum} from Supabase.`);
    }
    const { data, error } = result;
    if (error) throwOrderStorageError(`Failed to retrieve order ${cleanNum}: ${error.message}`);
    const order = data ? mapSupabaseOrder(data as SupabaseOrderRow) : null;
    if (!order) {
      throw new NotFoundError(`Order ${orderNumber} not found`, 'ORDER_NOT_FOUND');
    }
    return order;
  },

  async expireStaleReservations(expiryHours: number = env.RESERVATION_EXPIRY_HOURS) {
    // The inventory patch revoked the generic expiry RPC. Only reconcile online holds here.
    let reconciled = 0;
    let review = 0;
    if (isSupabaseConfigured() && getRazorpayCredentials()) {
      const cutoff = new Date(Date.now() - expiryHours * 3600 * 1000).toISOString();
      const { data, error } = await getSupabaseAdminClient().from('orders')
        .select('order_number, razorpay_order_id, total_amount')
        .eq('status', 'PENDING').eq('payment_status', 'PENDING')
        .eq('payment_method', 'RAZORPAY').eq('razorpay_mode', env.RAZORPAY_MODE).lt('created_at', cutoff);
      if (error) throw new ServiceUnavailableError('Could not load payment holds.', 'DATABASE_UNAVAILABLE');
      for (const ord of data ?? []) {
        try {
          const recon = await reconcileRazorpayOrder(ord.order_number, ord.razorpay_order_id ?? undefined);
          const payment = recon.capturedPayment;
          const provider = recon.order;
          if (!payment || !provider || provider.receipt !== providerReceipt(ord.order_number)
            || provider.amount !== ord.total_amount || provider.currency !== 'INR'
            || (ord.razorpay_order_id && provider.id !== ord.razorpay_order_id)
            || !isCapturedPaymentForOrder(payment, {
              providerOrderId: provider.id, internalOrderNumber: ord.order_number, amountPaise: ord.total_amount,
            })) {
            await flagGatewayReview(ord.order_number, recon.status === 'ORDER_EXISTS' ? 'ABANDONED' : 'UNCERTAIN');
            review++;
            continue;
          }
          if (!ord.razorpay_order_id) await attachRazorpayOrderIdToOrder(ord.order_number, provider.id);
          await recordGatewayEvidence({
            orderNumber: ord.order_number, providerOrderId: provider.id, paymentId: payment.id,
            amount: payment.amount, eventType: 'payment.captured',
          });
          reconciled++;
        } catch {
          await flagGatewayReview(ord.order_number, 'UNCERTAIN');
          review++;
        }
      }
    }

    return {
      reconciled,
      inventoryReviewCount: review,
      expiredOrdersCount: 0,
      restoredItemsCount: 0,
      expiryHours,
    };
  },
};
