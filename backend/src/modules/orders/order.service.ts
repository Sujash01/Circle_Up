import { orderEvidence, orderRelations } from '../../services/orderEvidence.js';
import crypto from 'crypto';
import { createHash } from 'crypto';
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
} from '../../errors/AppError.js';
import { buildPaginationMeta, parsePagination } from '../../utils/pagination.js';
import {
  razorpayProviderOrderSchema,
  cancellationInfoSchema,
  type CreateOrderPayload,
  type RazorpayOrderObservationSource,
  type RazorpayProviderOrderStatus,
  type RazorpayProviderPaymentStatus,
} from '@circleup/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { getConfiguredWhatsappNumber, settingsRepository } from '../../repositories/settings.repository.js';
import {
  bindRazorpayOrder,
  createRazorpayOrder,
  flagGatewayReview,
  fetchRazorpayOrderByReceipt,
  getRazorpayCredentials,
  reconcileRazorpayOrder,
  recordGatewayEvidence,
  recordOrderObservation,
  recordPaymentObservation,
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
    status: row.status === 'PROCESSING' ? 'PACKED' : row.status,
    paymentMethod: row.payment_method,
    razorpayOrderId: row.razorpay_order_id,
    paymentStatus: row.payment_status,
    ...orderEvidence(row),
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
    if (isOnlinePayment && (order.status !== 'PENDING' || order.paymentStatus !== 'PENDING')) {
      throw new BadRequestError('Check the existing order before retrying payment.', 'CHECKOUT_IN_PROGRESS');
    }
    let providerId = providerOrderId;
    if (razorpayCredentials) {
      const expectedReceipt = providerReceipt(order.orderNumber);
      const isBlockingObservation = (obs: Awaited<ReturnType<typeof recordOrderObservation>>) =>
        !obs.ok
        || obs.result.reviewRequired
        || obs.result.associationState === 'CONFLICT'
        || obs.result.associationState === 'UNRESOLVED';

      const safeFlagReview = async (reason: 'UNCERTAIN' | 'ABANDONED') => {
        await flagGatewayReview(order.orderNumber, reason).catch(() => undefined);
      };

      const throwCheckoutReview = (stage: string, details: Record<string, string | boolean | undefined> = {}): never => {
        // Keep diagnostics useful without logging customer data, provider secrets, or raw provider payloads.
        logger.warn({ orderNumber: order.orderNumber, stage, ...details }, 'Razorpay checkout requires reconciliation');
        throw new ServiceUnavailableError(
          'Payment is being reconciled for ' + order.orderNumber + '. If debited, do not pay again.',
          'CHECKOUT_IN_PROGRESS',
        );
      };

      if (initiateProvider) {
        const created = await createRazorpayOrder({
          amountPaise: order.totalAmount, internalOrderNumber: order.orderNumber,
        }).catch(async (error: unknown) => {
          if (creationToken && error instanceof ServiceUnavailableError && error.code === 'PROVIDER_CREATION_DENIED') {
            // Only a successful, well-formed empty collection qualifies. Failed lookups are uncertain.
            const existing = await fetchRazorpayOrderByReceipt(expectedReceipt).catch(() => undefined);
            if (existing === null) {
              const released = await getSupabaseAdminClient().rpc('checkout_release_denied_creation', {
                p_order_number: order.orderNumber, p_mode: env.RAZORPAY_MODE, p_creation_token: creationToken,
                p_receipt: expectedReceipt, p_rejection: 'AUTHENTICATION_FAILED', p_matching_orders: 0,
              });
              if (!released.error && released.data === true) throw error;
            }
          }
          await safeFlagReview('UNCERTAIN');
          logger.warn({
            orderNumber: order.orderNumber,
            stage: 'provider_creation_uncertain',
            providerErrorCode: error instanceof ServiceUnavailableError ? error.code : undefined,
          }, 'Razorpay checkout requires reconciliation');
          throw new ServiceUnavailableError('Payment creation requires review for ' + order.orderNumber, 'CHECKOUT_IN_PROGRESS');
        });

        const parsedCreated = razorpayProviderOrderSchema.safeParse(created);
        if (!parsedCreated.success) {
          await safeFlagReview('UNCERTAIN');
          throwCheckoutReview('provider_response_invalid');
        }
        const validatedCreated = parsedCreated.data!;
        const obsStatus: RazorpayProviderOrderStatus = validatedCreated.status;
        const createdConsistent = validatedCreated.receipt === expectedReceipt
          && validatedCreated.amount === order.totalAmount
          && validatedCreated.currency === 'INR'
          && validatedCreated.status === 'created';

        const createObs = await recordOrderObservation({
          mode: env.RAZORPAY_MODE,
          orderNumber: order.orderNumber,
          providerOrderId: validatedCreated.id,
          receipt: validatedCreated.receipt,
          amountPaise: validatedCreated.amount,
          currency: validatedCreated.currency,
          providerStatus: obsStatus,
          source: 'CREATE_RESPONSE',
          bindingOutcome: 'CREATED_UNBOUND',
        });

        if (!createdConsistent || isBlockingObservation(createObs)) {
          await safeFlagReview('UNCERTAIN');
          throwCheckoutReview('provider_observation_blocked', {
            observationOk: createObs.ok,
            reviewRequired: createObs.ok ? createObs.result.reviewRequired : undefined,
            associationState: createObs.ok ? createObs.result.associationState : undefined,
          });
        }

        const bindResult = await bindRazorpayOrder(order.orderNumber, validatedCreated.id);
        if (!bindResult.bound) {
          const failureOutcome = bindResult.status === 'BIND_FAILED' ? 'BIND_FAILED' : 'BIND_AMBIGUOUS';
          await recordOrderObservation({
            mode: env.RAZORPAY_MODE,
            orderNumber: order.orderNumber,
            providerOrderId: validatedCreated.id,
            receipt: validatedCreated.receipt,
            amountPaise: validatedCreated.amount,
            currency: validatedCreated.currency,
            providerStatus: obsStatus,
            source: 'CREATE_RESPONSE',
            bindingOutcome: failureOutcome,
          }).catch(() => undefined);
          await safeFlagReview('UNCERTAIN');
          throwCheckoutReview('provider_order_bind_failed', { bindStatus: bindResult.status });
        }
        providerId = validatedCreated.id;
      } else {
        // A lost response or concurrent retry may only recover an existing provider order.
        const source: RazorpayOrderObservationSource = providerOrderId
          ? 'ORDER_ID_RECONCILIATION'
          : 'RECEIPT_RECONCILIATION';
        const recovery = await reconcileRazorpayOrder(order.orderNumber, providerOrderId ?? undefined);
        const found = recovery.order;
        if (found) {
          const parsedFound = razorpayProviderOrderSchema.safeParse(found);
          if (parsedFound.success) {
            const obsFound = parsedFound.data;
            const identityMatches = obsFound.receipt === expectedReceipt
              && (!providerOrderId || obsFound.id === providerOrderId)
              && obsFound.amount === order.totalAmount
              && obsFound.currency === 'INR';
            // A retry can race the capture webhook. A single matching in-flight payment
            // must not reopen Checkout or put an otherwise clean order on a manual hold.
            const inFlight = recovery.payments.filter((payment) => payment.status !== 'failed');
            const payment = inFlight[0];
            if (identityMatches && providerOrderId && inFlight.length === 1 && payment
              && !recovery.mismatchedPayments.length && payment.order_id === providerOrderId
              && payment.amount === order.totalAmount && payment.currency === 'INR'
              && (!payment.notes?.internalOrderNumber || payment.notes.internalOrderNumber === order.orderNumber)
              && (payment.status === 'authorized' || (payment.status === 'captured' && payment.captured !== false))) {
              throwCheckoutReview('awaiting_capture_confirmation');
            }
            const foundConsistent = identityMatches && recovery.status === 'ORDER_EXISTS'
              && ['created', 'attempted'].includes(obsFound.status);

            const recObs = await recordOrderObservation({
              mode: env.RAZORPAY_MODE,
              orderNumber: order.orderNumber,
              providerOrderId: obsFound.id,
              receipt: obsFound.receipt,
              amountPaise: obsFound.amount,
              currency: obsFound.currency,
              providerStatus: obsFound.status,
              source,
              bindingOutcome: foundConsistent ? 'RECONCILED' : 'BIND_AMBIGUOUS',
            });

            if (!foundConsistent || isBlockingObservation(recObs)) {
              await safeFlagReview('UNCERTAIN');
              throwCheckoutReview('reconciliation_observation_blocked', {
                observationOk: recObs.ok,
                reviewRequired: recObs.ok ? recObs.result.reviewRequired : undefined,
                associationState: recObs.ok ? recObs.result.associationState : undefined,
              });
            }

            if (!providerOrderId) {
              const bindResult = await bindRazorpayOrder(order.orderNumber, obsFound.id);
              if (!bindResult.bound) {
                await recordOrderObservation({
                  mode: env.RAZORPAY_MODE,
                  orderNumber: order.orderNumber,
                  providerOrderId: obsFound.id,
                  receipt: obsFound.receipt,
                  amountPaise: obsFound.amount,
                  currency: obsFound.currency,
                  providerStatus: obsFound.status,
                  source,
                  bindingOutcome: bindResult.status === 'BIND_FAILED' ? 'BIND_FAILED' : 'BIND_AMBIGUOUS',
                }).catch(() => undefined);
                await safeFlagReview('UNCERTAIN');
                throwCheckoutReview('reconciliation_bind_failed', { bindStatus: bindResult.status });
              }
            }
            providerId = obsFound.id;
          } else {
            await safeFlagReview('UNCERTAIN');
            throwCheckoutReview('reconciliation_provider_response_invalid');
          }
        } else {
          throwCheckoutReview('reconciliation_provider_order_missing', { recoveryStatus: recovery.status });
        }
      }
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

  async requestCancellation(orderNumber: string, customerId: string, reason: string) {
    const { data, error } = await getSupabaseAdminClient().rpc('customer_request_order_cancellation', {
      p_order_number: orderNumber, p_customer_id: customerId, p_reason: reason,
    });
    if (error?.code === 'P0002') throw new NotFoundError('Order not found.', 'ORDER_NOT_FOUND');
    if (error?.code === '23514' || error?.code === '23505') {
      throw new ConflictError('Cancellation is no longer available. Refresh your orders.', 'ORDER_CONFLICT');
    }
    const info = cancellationInfoSchema.safeParse(data);
    if (error || !info.success) throw new ServiceUnavailableError('Cannot confirm the cancellation request.', 'DATABASE_UNAVAILABLE');
    return info.data;
  },

  async resumeCustomerPayment(orderNumber: string, customerId: string) {
    const cleanNum = orderNumber.trim().toUpperCase();
    const { data: row, error } = await getSupabaseAdminClient()
      .from('orders')
      .select(orderRelations)
      .eq('order_number', cleanNum)
      .eq('customer_id', customerId)
      .maybeSingle();
    if (error) throwOrderStorageError(`Failed to load order ${cleanNum}: ${error.message}`);
    if (!row) throw new NotFoundError('Order not found.', 'ORDER_NOT_FOUND');

    const evidence = orderEvidence(row as SupabaseOrderRow);
    const providerOrderId = typeof row.razorpay_order_id === 'string' ? row.razorpay_order_id.trim() : '';
    const credentials = getRazorpayCredentials();
    if (!credentials) {
      throw new ServiceUnavailableError('Online payment is currently unavailable.', 'PAYMENT_PROVIDER_UNAVAILABLE');
    }
    if (
      row.payment_method !== 'RAZORPAY'
      || row.status !== 'PENDING'
      || row.payment_status !== 'PENDING'
      || row.razorpay_mode !== env.RAZORPAY_MODE
      || !providerOrderId.startsWith('order_')
      || row.razorpay_payment_id != null
      || row.is_payment_unresolved === true
      || row.is_reservation_held === true
      || row.razorpay_review_reason != null
      || row.reservation_held_reason != null
      || evidence.requiresReview
      || Number(row.total_amount || 0) <= 0
    ) {
      throw new ConflictError(
        'This order cannot be resumed right now. If you were debited, do not pay again.',
        'PAYMENT_RESUME_UNAVAILABLE',
      );
    }

    return {
      orderNumber: cleanNum,
      totalAmount: Number(row.total_amount),
      razorpay: {
        orderId: providerOrderId,
        keyId: credentials.keyId,
        amount: Number(row.total_amount),
        currency: 'INR' as const,
      },
    };
  },

  async listCustomerOrders(customerId: string, query: { page?: unknown; limit?: unknown }) {
    const { page, limit, skip } = parsePagination(query);
    let result;
    try {
      result = await getSupabaseAdminClient()
        .from('orders')
        .select(orderRelations, { count: 'exact' })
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
      .select(orderRelations, { count: 'exact' })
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
        .select(orderRelations)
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
    let unbound = 0;
    let conflicts = 0;
    let multipleCaptures = 0;
    let retryExhausted = 0;

    if (isSupabaseConfigured() && getRazorpayCredentials()) {
      const cutoff = new Date(Date.now() - expiryHours * 3600 * 1000).toISOString();
      const { data, error } = await getSupabaseAdminClient().from('orders')
        .select('order_number, razorpay_order_id, total_amount')
        .eq('status', 'PENDING').eq('payment_status', 'PENDING')
        .eq('payment_method', 'RAZORPAY').eq('razorpay_mode', env.RAZORPAY_MODE).lt('created_at', cutoff);
      if (error) throw new ServiceUnavailableError('Could not load payment holds.', 'DATABASE_UNAVAILABLE');

      for (const ord of data ?? []) {
        try {
          const expectedReceipt = providerReceipt(ord.order_number);
          const recon = await reconcileRazorpayOrder(ord.order_number, ord.razorpay_order_id ?? undefined);
          const provider = recon.order;
          const orderObsSource: RazorpayOrderObservationSource = ord.razorpay_order_id
            ? 'ORDER_ID_RECONCILIATION'
            : 'RECEIPT_RECONCILIATION';

          if (!provider) {
            await flagGatewayReview(ord.order_number, 'UNCERTAIN').catch(() => undefined);
            review++;
            continue;
          }

          const providerConsistent = provider.receipt === expectedReceipt
            && provider.amount === ord.total_amount
            && provider.currency === 'INR'
            && (!ord.razorpay_order_id || provider.id === ord.razorpay_order_id);

          const validOrderStatus: RazorpayProviderOrderStatus =
            provider.status === 'created' || provider.status === 'attempted' || provider.status === 'paid'
              ? provider.status
              : 'created';

          let orderHasConflict = !providerConsistent;
          let orderRetryExhausted = false;

          const orderObs = await recordOrderObservation({
            mode: env.RAZORPAY_MODE,
            orderNumber: ord.order_number,
            providerOrderId: provider.id,
            receipt: provider.receipt,
            amountPaise: provider.amount,
            currency: provider.currency,
            providerStatus: validOrderStatus,
            source: orderObsSource,
            bindingOutcome: providerConsistent ? 'RECONCILED' : 'BIND_AMBIGUOUS',
          });
          if (!orderObs.ok) {
            if (orderObs.retryExhausted) orderRetryExhausted = true;
          } else if (orderObs.result.associationState === 'CONFLICT') {
            orderHasConflict = true;
          }

          // Record ALL validated payment attempts returned by provider reconciliation.
          let hasPaymentConflict = false;
          let hasAuthorized = false;
          let hasMismatchedPayment = recon.mismatchedPayments.length > 0;
          const allPayments = Array.isArray(recon.payments) ? recon.payments : [];
          const capturedPayments = Array.isArray(recon.capturedPayments)
            ? recon.capturedPayments
            : (recon.capturedPayment ? [recon.capturedPayment] : []);

          for (const attempt of allPayments) {
            const pStatus: RazorpayProviderPaymentStatus =
              attempt.status === 'created'
                || attempt.status === 'authorized'
                || attempt.status === 'captured'
                || attempt.status === 'refunded'
                || attempt.status === 'failed'
                ? attempt.status
                : 'created';
            if (pStatus === 'authorized') hasAuthorized = true;
            if (attempt.order_id !== provider.id) hasMismatchedPayment = true;

            const payObs = await recordPaymentObservation({
              mode: env.RAZORPAY_MODE,
              orderNumber: ord.order_number,
              providerOrderId: provider.id,
              paymentId: attempt.id,
              paymentOrderId: attempt.order_id,
              amountPaise: attempt.amount,
              currency: attempt.currency,
              providerStatus: pStatus,
              captured: attempt.captured ?? pStatus === 'captured',
              source: 'CAPTURE_RECONCILIATION',
            });
            if (!payObs.ok) {
              if (payObs.retryExhausted) orderRetryExhausted = true;
            } else if (payObs.result.associationState === 'CONFLICT') {
              hasPaymentConflict = true;
            }
          }

          if (capturedPayments.length > 1) {
            multipleCaptures++;
            conflicts++;
            await flagGatewayReview(ord.order_number, 'UNCERTAIN').catch(() => undefined);
            review++;
            if (orderRetryExhausted) retryExhausted++;
            continue;
          }

          const singleCapture = capturedPayments.length === 1 ? capturedPayments[0] : undefined;
          const captureValid = Boolean(
            singleCapture
            && providerConsistent
            && !hasMismatchedPayment
            && !orderHasConflict
            && !hasPaymentConflict
            && isCapturedPaymentForOrder(singleCapture, {
              providerOrderId: provider.id,
              internalOrderNumber: ord.order_number,
              amountPaise: ord.total_amount,
            }),
          );

          if (!singleCapture || !captureValid) {
            if (orderHasConflict || hasPaymentConflict || hasMismatchedPayment) {
              conflicts++;
            }
            // The journal above retains conflicting observations. The ledger RPC assumes
            // validated INR capture evidence and must never receive a rejected capture.
            const reason = !singleCapture && !hasAuthorized && !orderHasConflict && !hasPaymentConflict && !hasMismatchedPayment && recon.status === 'ORDER_EXISTS'
              ? 'ABANDONED'
              : 'UNCERTAIN';
            await flagGatewayReview(ord.order_number, reason).catch(() => undefined);
            review++;
            if (orderRetryExhausted) retryExhausted++;
            continue;
          }

          // Bind if unbound, but NEVER silently discard capture evidence if binding fails.
          if (!ord.razorpay_order_id) {
            const bindResult = await bindRazorpayOrder(ord.order_number, provider.id);
            if (!bindResult.bound) {
              await recordOrderObservation({
                mode: env.RAZORPAY_MODE,
                orderNumber: ord.order_number,
                providerOrderId: provider.id,
                receipt: provider.receipt,
                amountPaise: provider.amount,
                currency: provider.currency,
                providerStatus: validOrderStatus,
                source: orderObsSource,
                bindingOutcome: bindResult.status === 'BIND_FAILED' ? 'BIND_FAILED' : 'BIND_AMBIGUOUS',
              }).catch(() => undefined);

              const ledgerResult = await recordGatewayEvidence({
                orderNumber: ord.order_number,
                providerOrderId: provider.id,
                paymentId: singleCapture.id,
                amount: singleCapture.amount,
                eventType: 'payment.captured',
              }).catch(() => null);
              if (ledgerResult && 'reason' in ledgerResult && ledgerResult.reason === 'CAPTURE_IDENTITY_UNRESOLVED') {
                unbound++;
              }
              if (bindResult.status === 'RETRY_EXHAUSTED' || orderRetryExhausted) retryExhausted++;
              await flagGatewayReview(ord.order_number, 'UNCERTAIN').catch(() => undefined);
              review++;
              continue;
            }
          }

          const ledgerResult = await recordGatewayEvidence({
            orderNumber: ord.order_number,
            providerOrderId: provider.id,
            paymentId: singleCapture.id,
            amount: singleCapture.amount,
            eventType: 'payment.captured',
          });
          if ('reason' in ledgerResult && ledgerResult.reason === 'CAPTURE_IDENTITY_UNRESOLVED') {
            unbound++;
            await flagGatewayReview(ord.order_number, 'UNCERTAIN').catch(() => undefined);
            review++;
          } else if ('requiresReview' in ledgerResult && ledgerResult.requiresReview) {
            review++;
          } else {
            reconciled++;
          }
          if (orderRetryExhausted) retryExhausted++;
        } catch (err: unknown) {
          if (err instanceof ServiceUnavailableError && err.code === 'PAYMENT_RECONCILIATION_RETRY_REQUIRED') {
            retryExhausted++;
          }
          await flagGatewayReview(ord.order_number, 'UNCERTAIN').catch(() => undefined);
          review++;
        }
      }
    }

    return {
      reconciled,
      inventoryReviewCount: review,
      unbound,
      conflicts,
      multipleCaptures,
      retryExhausted,
      expiredOrdersCount: 0,
      restoredItemsCount: 0,
      expiryHours,
    };
  },
};
