import { env } from '../config/env.js';
import { Router, type Request, type Response, type NextFunction } from 'express';
import {
  razorpayOrderNumberSchema,
  type RazorpayAvailability,
  type RazorpayGatewayCaptureResult,
  type RazorpayProviderPaymentStatus,
  type RazorpayVerificationOutcome,
} from '@circleup/shared';
import { z } from 'zod';
import { checkoutRateLimiter } from '../middleware/rateLimiter.js';
import { noStoreCache } from '../middleware/cacheControl.js';
import { optionalCustomerAuth } from '../middleware/customerAuth.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { BadRequestError, ForbiddenError, NotFoundError, ServiceUnavailableError } from '../errors/AppError.js';
import { orderService } from '../modules/orders/order.service.js';
import { emailService } from '../services/email.service.js';
import { getSupabaseAdminClient, isSupabaseCheckoutConfigured, isSupabaseConfigured } from '../services/supabase.service.js';
import {
  recordGatewayEvidence,
  recordPaymentObservation,
  fetchRazorpayPaymentRefunds,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
  fetchRazorpayPayment,
  isCapturedPaymentForOrder,
  validateCapturedPaymentForOrder,
  isRazorpayConfigurationAvailable,
} from '../services/razorpay.service.js';

export const paymentRouter = Router();

paymentRouter.get('/availability', noStoreCache, (_req, res) => {
  const availability: RazorpayAvailability = {
    available: env.STOREFRONT_CHECKOUT_ENABLED && env.MONETARY_RECONCILIATION_VERIFIED
      && isRazorpayConfigurationAvailable() && isSupabaseCheckoutConfigured(),
  };
  sendSuccess(res, availability);
});

function notifyCapture(
  result: RazorpayGatewayCaptureResult,
  options: { suppressNotifications?: boolean } = {},
) {
  const updatedOrder = result.order;
  const orderNumber = String(updatedOrder.order_number ?? '');
  const customerEmail = String(updatedOrder.customer_email || '');
  const customerName = String(updatedOrder.customer_name || 'Customer');
  const items = Array.isArray(result.items) ? result.items : [];

  // Suppress ordinary confirmation notifications for unresolved, duplicate, or review-blocked payments.
  const canNotify = result.fresh
    && updatedOrder.payment_status === 'PAID'
    && updatedOrder.status === 'CONFIRMED'
    && !result.requiresReview
    && !options.suppressNotifications
    && Boolean(customerEmail);

  if (canNotify) {
    void emailService.sendOrderConfirmation(
      {
        orderNumber,
        customerEmail,
        customerName,
        totalInPaise: Number(updatedOrder.total_amount || 0),
        subtotalInPaise: Number(updatedOrder.subtotal || 0),
        deliveryFeeInPaise: Number(updatedOrder.shipping_amount || 0),
        discountInPaise: Number(updatedOrder.discount_amount || 0),
        shippingAddress: (updatedOrder.shipping_address || {}) as Record<string, unknown>,
      },
      items.map((it: Record<string, unknown>) => ({
        title: String(it.name || 'Vintage Find'),
        size: it.size ? String(it.size) : undefined,
        priceInPaise: Number(it.price || 0),
        quantity: Number(it.quantity || 1),
      })),
    ).catch(() => { });

    void emailService.sendOwnerOrderAlert(
      {
        orderNumber,
        customerName,
        customerEmail,
        customerPhone: String(updatedOrder.customer_phone || ''),
        paymentMethod: 'RAZORPAY',
        totalInPaise: Number(updatedOrder.total_amount || 0),
      },
      items.map((it: Record<string, unknown>) => ({
        title: String(it.name || 'Vintage Find'),
        quantity: Number(it.quantity || 1),
      })),
    ).catch(() => { });
  }

  return { updatedOrder, items };
}

function toProviderPaymentStatus(status: string): RazorpayProviderPaymentStatus {
  if (
    status === 'created'
    || status === 'authorized'
    || status === 'captured'
    || status === 'refunded'
    || status === 'failed'
  ) {
    return status;
  }
  return 'created';
}

const verifyPaymentSchema = z.object({
  orderNumber: z.string().trim().min(1),
  razorpay_order_id: z.string().trim().min(1),
  razorpay_payment_id: z.string().trim().min(1),
  razorpay_signature: z.string().trim().min(1),
}).strict();

const cancelReservationSchema = z.object({
  orderNumber: z.string().trim().min(1),
  reason: z.string().max(255).optional(),
}).strict();

/**
 * POST /api/v1/payments/razorpay/verify
 * Customer storefront verification: verifies ownership, signature, and server-side payment evidence.
 * Does NOT allow arbitrary admin sessions to bypass customer/guest ownership.
 */
paymentRouter.post(
  '/verify',
  checkoutRateLimiter,
  noStoreCache,
  optionalCustomerAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = verifyPaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequestError('Invalid payment verification payload.', 'VALIDATION_ERROR', parsed.error.issues);
      }

      const { orderNumber, razorpay_order_id, razorpay_payment_id, razorpay_signature } = parsed.data;

      // 1. Fetch internal order and assert customer or guest ownership
      const order = await orderService.getOrderByNumber(orderNumber);
      if (!order) {
        throw new NotFoundError(`Order ${orderNumber} not found`, 'ORDER_NOT_FOUND');
      }

      const isAuthedCustomer = Boolean(req.customer?.id && order.customerId === req.customer.id);
      const guestToken = req.headers['x-guest-order-token'] as string | undefined;
      const isVerifiedGuest = guestToken
        ? orderService.verifyGuestAccessToken(
          guestToken,
          (order.guestAccessTokenHash || order.guestAccessToken) as string | null | undefined,
          order.guestAccessExpiresAt as Date | null | undefined,
          order.orderNumber as string | null | undefined,
        )
        : false;

      if (!isAuthedCustomer && !isVerifiedGuest) {
        throw new ForbiddenError(
          'You are not authorized to verify payment for this order. Customer sign-in or valid guest token required.',
          'FORBIDDEN_ORDER_ACCESS',
        );
      }

      if (order.razorpayOrderId !== razorpay_order_id || order.paymentMethod !== 'RAZORPAY') {
        throw new BadRequestError('Provider order mismatch.', 'PAYMENT_VALIDATION_FAILED');
      }
      const isValid = verifyRazorpayPaymentSignature({
        orderId: order.razorpayOrderId,
        paymentId: razorpay_payment_id,
        signature: razorpay_signature,
      });

      if (!isValid) {
        throw new BadRequestError('Payment signature verification failed.', 'PAYMENT_SIGNATURE_INVALID');
      }

      // 3. Fetch server-side payment evidence directly from Razorpay
      const evidence = await fetchRazorpayPayment(razorpay_payment_id);
      if (!evidence || evidence.id !== razorpay_payment_id) {
        throw new BadRequestError(
          'Payment record could not be confirmed with the payment provider.',
          'PAYMENT_PROVIDER_UNAVAILABLE',
        );
      }

      // 4. Validate evidence: captured status, provider order ID, exact amount in paise, and currency
      const evidenceCheck = validateCapturedPaymentForOrder(evidence, {
        providerOrderId: razorpay_order_id,
        internalOrderNumber: orderNumber,
        amountPaise: Number(order.totalAmount || 0),
      });

      // Record durable payment observation preserving actual provider values regardless of match outcome.
      // Evidence recording alone NEVER marks an order PAID.
      const obsOutcome = await recordPaymentObservation({
        mode: env.RAZORPAY_MODE,
        orderNumber,
        providerOrderId: razorpay_order_id,
        paymentId: evidence.id,
        paymentOrderId: evidence.order_id,
        amountPaise: evidence.amount,
        currency: evidence.currency,
        providerStatus: toProviderPaymentStatus(evidence.status),
        captured: evidence.captured ?? evidence.status === 'captured',
        source: 'BROWSER_VERIFICATION',
      }).catch(() => ({
        ok: false as const,
        retryExhausted: false,
        attempts: 0,
        errorMessage: 'Observation recording failed.',
      }));

      if (!evidenceCheck.valid) {
        const isConflict = evidence.order_id !== razorpay_order_id
          || (obsOutcome.ok && obsOutcome.result.associationState === 'CONFLICT');
        throw new BadRequestError(
          `Payment verification rejected: ${evidenceCheck.reason}`,
          isConflict ? 'CONFLICTING_IDENTITY' : 'PAYMENT_VALIDATION_FAILED',
        );
      }

      if (!obsOutcome.ok && obsOutcome.retryExhausted) {
        throw new ServiceUnavailableError(
          'Payment verification encountered contention; please retry.',
          'PAYMENT_RECONCILIATION_RETRY_REQUIRED',
        );
      }

      const journalReviewRequired = !obsOutcome.ok
        || obsOutcome.result.reviewRequired
        || obsOutcome.result.associationState === 'CONFLICT'
        || obsOutcome.result.associationState === 'UNRESOLVED';

      // 5. Mark order as PAID in database using server-verified evidence via ledger RPC
      const result = await recordGatewayEvidence({
        orderNumber,
        providerOrderId: razorpay_order_id,
        paymentId: evidence.id,
        amount: evidence.amount,
        eventType: 'payment.captured',
      });

      if ('reason' in result && result.reason === 'CAPTURE_IDENTITY_UNRESOLVED') {
        throw new BadRequestError(
          'Payment capture identity could not be resolved and requires review.',
          'CAPTURE_IDENTITY_UNRESOLVED',
        );
      }

      if (!('order' in result)) {
        throw new BadRequestError('Check current order status.', 'PAYMENT_VALIDATION_FAILED');
      }

      const requiresReview = Boolean(result.requiresReview) || journalReviewRequired;
      const { updatedOrder, items } = notifyCapture(result, {
        suppressNotifications: journalReviewRequired,
      });

      if (updatedOrder.payment_status !== 'PAID' || updatedOrder.status !== 'CONFIRMED') {
        throw new BadRequestError('Check current order status.', 'PAYMENT_VALIDATION_FAILED');
      }

      const outcome: RazorpayVerificationOutcome = requiresReview
        ? (obsOutcome.ok && obsOutcome.result.associationState === 'CONFLICT'
          ? 'CONFLICTING_IDENTITY'
          : 'CAPTURED_UNDER_REVIEW')
        : (result.fresh ? 'CLEAN_CAPTURED' : 'DUPLICATE_CAPTURED');

      return sendSuccess(res, {
        order: updatedOrder,
        items,
        paymentStatus: 'PAID',
        status: updatedOrder.status,
        outcome,
        requiresReview,
      }, { message: requiresReview ? 'Payment captured and queued for review' : 'Payment verified and order confirmed successfully' });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * POST /api/v1/payments/razorpay/cancel
 * Acknowledges dismissal without treating a browser event as payment evidence.
 */
paymentRouter.post(
  '/cancel',
  checkoutRateLimiter,
  noStoreCache,
  optionalCustomerAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = cancelReservationSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequestError('Invalid cancellation payload.', 'VALIDATION_ERROR', parsed.error.issues);
      }

      const { orderNumber } = parsed.data;

      // Verify order access permission
      const order = await orderService.getOrderByNumber(orderNumber);
      if (!order) {
        throw new NotFoundError(`Order ${orderNumber} not found`, 'ORDER_NOT_FOUND');
      }

      const isAuthedCustomer = req.customer != null && order.customerId === req.customer.id;
      const guestToken = req.headers['x-guest-order-token'] as string | undefined;
      const isVerifiedGuest = guestToken
        ? orderService.verifyGuestAccessToken(
          guestToken,
          (order.guestAccessTokenHash || order.guestAccessToken) as string | null | undefined,
          order.guestAccessExpiresAt as Date | null | undefined,
          order.orderNumber as string | null | undefined,
        )
        : false;

      if (!isAuthedCustomer && !isVerifiedGuest) {
        throw new ForbiddenError('Authorization required to cancel this reservation.', 'FORBIDDEN_ORDER_ACCESS');
      }

      if (order.paymentMethod !== 'RAZORPAY') {
        throw new BadRequestError('Invalid payment method.', 'PAYMENT_METHOD_UNAVAILABLE');
      }
      return sendSuccess(res, { orderNumber, cancelled: false, reservationHeld: order.paymentStatus === 'PENDING' });
    } catch (error) {
      next(error);
    }
  },
);

const attemptSchema = z.object({
  id: z.string().regex(/^pay_[A-Za-z0-9_]+$/),
  order_id: z.string().regex(/^order_[A-Za-z0-9_]+$/),
  amount: z.number().int().positive().safe(),
  currency: z.literal('INR'),
});
const refundSchema = z.object({
  id: z.string().regex(/^rfnd_[A-Za-z0-9_]+$/),
  payment_id: attemptSchema.shape.id,
  amount: attemptSchema.shape.amount,
  currency: z.literal('INR'),
  status: z.literal('processed'),
});
const eventSchema = z.object({
  event: z.string().min(1),
  payload: z.object({
    payment: z.object({ entity: attemptSchema }).optional(),
    refund: z.object({ entity: refundSchema }).optional(),
    order: z.object({ entity: z.object({ id: attemptSchema.shape.order_id }) }).optional(),
  }),
});

paymentRouter.post('/webhook', noStoreCache, async (req, res, next) => {
  try {
    const signature = req.get('x-razorpay-signature');
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!rawBody || !signature || !verifyRazorpayWebhookSignature(rawBody, signature)) {
      throw new BadRequestError('Webhook signature verification failed.', 'WEBHOOK_SIGNATURE_INVALID');
    }
    const parsed = eventSchema.safeParse(JSON.parse(rawBody.toString('utf8')));
    const id = z.string().trim().min(1).max(200).safeParse(req.get('x-razorpay-event-id'));
    if (!parsed.success || !id.success) {
      throw new BadRequestError('Invalid webhook event.', 'VALIDATION_ERROR');
    }
    const { event, payload } = parsed.data;
    const eventId = id.data;
    if (event === 'refund.processed' && payload.refund) {
      const refund = payload.refund.entity;
      const refunds = await fetchRazorpayPaymentRefunds(refund.payment_id);
      if (!refunds.some(item => item.id === refund.id && item.payment_id === refund.payment_id
        && item.amount === refund.amount && item.currency === 'INR' && item.status === 'processed')) {
        throw new BadRequestError('Refund could not be confirmed.', 'REFUND_VALIDATION_FAILED');
      }
      // Authoritative payment observation when order & provider identities are known
      // from payload notes or a unique mode-scoped DB lookup by razorpay_payment_id.
      const payment = payload.payment?.entity;
      const noteOrderNumber = payload.payment?.entity?.id === refund.payment_id
        ? (req.body as { payload?: { payment?: { entity?: { notes?: { internalOrderNumber?: string } } } } })
          ?.payload?.payment?.entity?.notes?.internalOrderNumber
        : undefined;
      const parsedOrderNum = noteOrderNumber ? razorpayOrderNumberSchema.safeParse(noteOrderNumber) : null;
      let refundOrderNumber: string | undefined = parsedOrderNum?.success ? parsedOrderNum.data : undefined;
      let refundProviderOrderId: string | undefined = payment?.order_id;

      if ((!refundOrderNumber || !refundProviderOrderId) && isSupabaseConfigured()) {
        try {
          const { data: orderRow, error: lookupError } = await getSupabaseAdminClient()
            .from('orders')
            .select('order_number, razorpay_order_id')
            .eq('razorpay_payment_id', refund.payment_id)
            .eq('razorpay_mode', env.RAZORPAY_MODE)
            .eq('payment_method', 'RAZORPAY')
            .maybeSingle();
          if (!lookupError && orderRow?.order_number && orderRow?.razorpay_order_id) {
            const checkedNum = razorpayOrderNumberSchema.safeParse(orderRow.order_number);
            if (checkedNum.success && typeof orderRow.razorpay_order_id === 'string' && /^order_[A-Za-z0-9_]+$/.test(orderRow.razorpay_order_id)) {
              if (!refundOrderNumber) refundOrderNumber = checkedNum.data;
              if (!refundProviderOrderId) refundProviderOrderId = orderRow.razorpay_order_id;
            }
          }
        } catch {
          // Do not guess order identity on lookup failure; ledger RPC enforces authoritative identity under lock.
        }
      }

      if (refundOrderNumber && refundProviderOrderId) {
        const obs = await recordPaymentObservation({
          mode: env.RAZORPAY_MODE,
          orderNumber: refundOrderNumber,
          providerOrderId: refundProviderOrderId,
          paymentId: refund.payment_id,
          paymentOrderId: refundProviderOrderId,
          amountPaise: refund.amount,
          currency: refund.currency,
          providerStatus: 'refunded',
          captured: false,
          source: 'SIGNED_WEBHOOK',
          eventId,
        });
        if (!obs.ok && obs.retryExhausted) {
          throw new ServiceUnavailableError(
            'Webhook refund observation requires redelivery.',
            'PAYMENT_RECONCILIATION_RETRY_REQUIRED',
          );
        }
      }
      const ledgerResult = await recordGatewayEvidence({
        eventId, eventType: event, paymentId: refund.payment_id, refundId: refund.id, amount: refund.amount,
      });
      return sendSuccess(res, {
        received: true,
        duplicate: 'duplicate' in ledgerResult ? ledgerResult.duplicate : false,
      });
    } else if (['payment.captured', 'order.paid', 'payment.failed', 'payment.authorized'].includes(event)) {
      const payment = payload.payment?.entity;
      if (!payment || (payload.order && payload.order.entity.id !== payment.order_id)) {
        throw new BadRequestError('Missing or inconsistent payment identity.', 'PAYMENT_VALIDATION_FAILED');
      }
      let orderNumber: string | undefined;
      let journalReviewRequired = false;
      let journalRecorded = false;
      let obsStatus: RazorpayProviderPaymentStatus = event === 'payment.failed'
        ? 'failed'
        : event === 'payment.authorized'
          ? 'authorized'
          : 'captured';
      let obsCaptured = event === 'payment.captured' || event === 'order.paid';
      let obsAmount = payment.amount;
      let obsCurrency: string = payment.currency;
      let obsPaymentOrderId = payment.order_id;

      if (event === 'payment.captured' || event === 'order.paid') {
        const evidence = await fetchRazorpayPayment(payment.id);
        orderNumber = evidence?.notes?.internalOrderNumber;
        if (evidence && evidence.id === payment.id) {
          const parsedOrderNum = orderNumber ? razorpayOrderNumberSchema.safeParse(orderNumber) : null;
          if (parsedOrderNum?.success) {
            const preObs = await recordPaymentObservation({
              mode: env.RAZORPAY_MODE,
              orderNumber: parsedOrderNum.data,
              providerOrderId: payment.order_id,
              paymentId: evidence.id,
              paymentOrderId: evidence.order_id,
              amountPaise: evidence.amount,
              currency: evidence.currency,
              providerStatus: toProviderPaymentStatus(evidence.status),
              captured: evidence.captured ?? evidence.status === 'captured',
              source: 'SIGNED_WEBHOOK',
              eventId,
            });
            if (!preObs.ok) {
              if (preObs.retryExhausted) {
                throw new ServiceUnavailableError(
                  'Webhook evidence recording requires redelivery.',
                  'PAYMENT_RECONCILIATION_RETRY_REQUIRED',
                );
              }
              journalReviewRequired = true;
            } else {
              journalRecorded = true;
              if (preObs.result.reviewRequired
                || preObs.result.associationState === 'CONFLICT'
                || preObs.result.associationState === 'UNRESOLVED') {
                journalReviewRequired = true;
              }
            }
          }
        }
        if (!evidence || evidence.id !== payment.id || !isCapturedPaymentForOrder(evidence, {
          providerOrderId: payment.order_id, amountPaise: payment.amount, internalOrderNumber: orderNumber ?? '',
        })) {
          throw new BadRequestError('Capture could not be confirmed.', 'PAYMENT_VALIDATION_FAILED');
        }
        obsStatus = toProviderPaymentStatus(evidence.status);
        obsCaptured = evidence.captured ?? evidence.status === 'captured';
        obsAmount = evidence.amount;
        obsCurrency = evidence.currency;
        obsPaymentOrderId = evidence.order_id;
      }

      // Record durable payment observation before ledger RPC when orderNumber is available.
      const parsedOrderNum = orderNumber ? razorpayOrderNumberSchema.safeParse(orderNumber) : null;
      if (parsedOrderNum?.success && (event === 'payment.failed' || event === 'payment.authorized')) {
        const obs = await recordPaymentObservation({
          mode: env.RAZORPAY_MODE,
          orderNumber: parsedOrderNum.data,
          providerOrderId: payment.order_id,
          paymentId: payment.id,
          paymentOrderId: obsPaymentOrderId,
          amountPaise: obsAmount,
          currency: obsCurrency,
          providerStatus: obsStatus,
          captured: obsCaptured,
          source: 'SIGNED_WEBHOOK',
          eventId,
        });
        if (!obs.ok) {
          if (obs.retryExhausted) {
            throw new ServiceUnavailableError(
              'Webhook evidence recording requires redelivery.',
              'PAYMENT_RECONCILIATION_RETRY_REQUIRED',
            );
          }
          journalReviewRequired = true;
        } else {
          journalRecorded = true;
          if (obs.result.reviewRequired
            || obs.result.associationState === 'CONFLICT'
            || obs.result.associationState === 'UNRESOLVED') {
            journalReviewRequired = true;
          }
        }
      }

      // Ledger RPC checks stored provider binding, event dedup, and order total under lock.
      // If ledger fails or exhausts retries, HTTP 503 forces Razorpay redelivery; journal RPC
      // deduplicates cleanly on replay (idempotent partial-completion recovery).
      const result = await recordGatewayEvidence({
        eventId, eventType: event, providerOrderId: payment.order_id,
        paymentId: payment.id, amount: payment.amount, orderNumber,
      });

      if ('reason' in result && result.reason === 'CAPTURE_IDENTITY_UNRESOLVED') {
        return sendSuccess(res, {
          received: true,
          outcome: 'UNBOUND_CAPTURE_EXCEPTION',
          requiresReview: true,
        });
      }

      if ('duplicate' in result && result.duplicate && !journalRecorded && parsedOrderNum?.success) {
        // Ledger already committed in an earlier attempt; ensure journal observation is also recorded.
        const replayObs = await recordPaymentObservation({
          mode: env.RAZORPAY_MODE,
          orderNumber: parsedOrderNum.data,
          providerOrderId: payment.order_id,
          paymentId: payment.id,
          paymentOrderId: obsPaymentOrderId,
          amountPaise: obsAmount,
          currency: obsCurrency,
          providerStatus: obsStatus,
          captured: obsCaptured,
          source: 'SIGNED_WEBHOOK',
          eventId,
        });
        if (!replayObs.ok && replayObs.retryExhausted) {
          throw new ServiceUnavailableError(
            'Webhook journal recovery requires redelivery.',
            'PAYMENT_RECONCILIATION_RETRY_REQUIRED',
          );
        }
      }

      if ('order' in result && result.fresh) {
        notifyCapture(result, { suppressNotifications: journalReviewRequired });
      }
    } else if (event === 'refund.processed') {
      throw new BadRequestError('Missing refund.', 'VALIDATION_ERROR');
    }
    return sendSuccess(res, { received: true });
  } catch (error) {
    return next(error);
  }
});
