import { env } from '../config/env.js';
import {
  bindRazorpayOrder, fetchRazorpayOrderByReceipt, isCapturedPaymentForOrder, providerReceipt, reconcileRazorpayOrder, recordGatewayEvidence, recordOrderObservation, recordPaymentObservation,
} from './razorpay.service.js';
import { orderEvidence, orderRelations } from './orderEvidence.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, ServiceUnavailableError } from '../errors/AppError.js';
import { createHash } from 'node:crypto';
import { parsePagination, buildPaginationMeta } from '../utils/pagination.js';
import type { AdminSessionData } from './adminAuth.service.js';
import { emailService } from './email.service.js';
import { getSupabaseAdminClient, isSupabaseConfigured } from './supabase.service.js';
import {
  adminCancellationInventoryReviewSchema,
  adminCancellationOutcomeSchema,
  ORDER_STATUS_TRANSITIONS,
  razorpayReviewSnapshotSchema,
  type CancellationDecision,
  type AdminCancellationInventoryReview,
  type AdminCancellationReconciliationInput,
  type AdminClearRazorpayFulfillmentInput,
  type AdminResolveRazorpayReviewInput,
  type OrderStatus,
  type RazorpayReviewSnapshot,
  type RazorpayStatusCheckResult,
} from '@circleup/shared';

type OrderRow = Record<string, unknown>;

function unavailable(message = 'Order storage is temporarily unavailable.'): ServiceUnavailableError {
  return new ServiceUnavailableError(message, 'DATABASE_UNAVAILABLE');
}

function normalizeOrderRef(value: string): string {
  const reference = value.trim();
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reference);
  const isOrderNumber = /^ORD-[A-Z0-9-]{8,80}$/i.test(reference);
  if (!isUuid && !isOrderNumber) throw new BadRequestError('Order reference is invalid.', 'VALIDATION_ERROR');
  return isUuid ? reference : reference.toUpperCase();
}

function normalizeSettlementReference(value: string): string {
  return value.trim().replace(/\s+/gu, '').toUpperCase();
}

function mapOrder(row: OrderRow) {
  const rawItems = Array.isArray(row.order_items) ? row.order_items as OrderRow[] : [];
  return {
    id: String(row.id || ''),
    orderNumber: String(row.order_number || ''),
    customerId: row.customer_id || null,
    customer: {
      name: row.customer_name || 'Customer',
      email: row.customer_email || '',
      phone: row.customer_phone || '',
    },
    shippingAddress: row.shipping_address || {},
    items: rawItems.map((item) => ({
      productId: item.product_id || undefined,
      serialNumber: item.serial_number || '',
      name: item.name || '',
      price: Number(item.price || 0),
      quantity: Number(item.quantity || 1),
      size: item.size || '',
      color: item.color || '',
      image: item.image_url || '',
    })),
    totalAmount: Number(row.total_amount || 0),
    subtotal: Number(row.subtotal || row.total_amount || 0),
    discount: Number(row.discount_amount || 0),
    deliveryFee: Number(row.shipping_amount || 0),
    paymentMethod: row.payment_method || 'CASH_ON_DELIVERY',
    paymentStatus: row.payment_status || 'PENDING',
    status: row.status === 'PROCESSING' ? 'PACKED' : row.status || 'PENDING',
    ...orderEvidence(row),
    promoCode: row.promo_code || undefined,
    notes: row.notes || undefined,
    utrNumber: row.utr_number || undefined,
    paymentProofUrl: row.payment_proof_url || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function raiseRpcError(error: { message?: string; code?: string; details?: string; hint?: string }): never {
  let payload: { code?: string; message?: string } = {};
  try {
    const raw = [error.message, error.details].filter(Boolean).join('\n');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) payload = JSON.parse(raw.slice(start, end + 1)) as typeof payload;
  } catch { /* use the generic storage error below */ }

  const code = payload.code || error.code || 'DATABASE_UNAVAILABLE';
  const message = payload.message || 'Order operation could not be completed.';
  if (['PGRST202', 'PGRST203', '42883'].includes(code)) {
    throw new ServiceUnavailableError(
      'The order operation RPC is missing, ambiguous, or stale in Supabase’s schema cache. No order changes were committed. Ask an owner to apply the approved RPC patch and refresh the schema cache.',
      'ORDER_RPC_UNAVAILABLE',
    );
  }
  if (code === '42501') {
    throw new ForbiddenError(
      'Supabase denied the server’s authorized order operation. No order or inventory changes were committed.',
      'DATABASE_PERMISSION_DENIED',
    );
  }
  if (code === 'FORBIDDEN') throw new ForbiddenError(message, code);
  if (code === 'ORDER_NOT_FOUND') throw new NotFoundError(message, code);
  const badRequestCodes = new Set([
    'VALIDATION_ERROR',
    'INVALID_STATUS_TRANSITION',
    'PAYMENT_ALREADY_RECORDED',
    'PAYMENT_PROVIDER_UNAVAILABLE',
    'INVALID_PAYMENT_ORDER_STATE',
    'INVALID_MANUAL_PAYMENT_METHOD',
    'ONLINE_RESERVATION_RELEASE_DISABLED',
    'CANNOT_RELEASE_CAPTURED_ORDER',
    'PAYMENT_STATE_NOT_TERMINAL',
    'AUTHORITATIVE_PROOF_REQUIRED',
    'INVALID_EVIDENCE_REFERENCE',
    'PROVIDER_ORDER_MISMATCH',
    'RECEIPT_VERIFICATION_REQUIRED',
    'NON_TERMINAL_PROVIDER_STATE',
    'IDEMPOTENCY_KEY_COLLISION',
    'RETURN_WINDOW_EXPIRED',
    'INVALID_RETURN_QUANTITY',
    'INVALID_ROUTING_ACTION',
    'ORDER_ITEM_NOT_FOUND',
    'INVALID_PAYMENT_TRANSITION',
    'PAYMENT_EVIDENCE_INSUFFICIENT',
    'PAYMENT_REFERENCE_COLLISION',
    'PAYMENT_EXCEEDS_OUTSTANDING',
    'PAYMENT_RECONCILIATION_REQUIRED',
    'REFUND_EXCEEDS_CONFIRMED_PAYMENT',
    'REFUND_EXCEEDS_RETURN_VALUE',
    'RETURN_NOT_FINANCIALLY_ELIGIBLE',
    'REFUND_NOT_FOUND',
    'REFUND_ALREADY_DECIDED',
    'INVALID_REFUND_STATE',
    'REFUND_EXCEEDS_CONFIRMED_PAYMENT',
    'REFUND_ALREADY_SETTLED',
    'SETTLEMENT_EVIDENCE_REQUIRED',
    'REFUND_FAILURE_EVIDENCE_REQUIRED',
    'CANCELLATION_REFUND_RECONCILIATION_REQUIRED',
    'CANCELLATION_CONFIRMATION_REQUIRED',
    'CANCELLATION_VARIANT_UNRESOLVED',
    'CANCELLATION_VARIANT_CHANGED',
  ]);
  if (badRequestCodes.has(code)) {
    throw new BadRequestError(message, code);
  }
  if ([
    'ORDER_CONFLICT',
    'ORDER_INVENTORY_UNAVAILABLE',
    'CANCELLATION_INVENTORY_REVIEW_NOT_ELIGIBLE',
    'CANCELLATION_RECONCILIATION_INCOMPLETE',
    'COUPON_QUOTA_INTEGRITY_CONFLICT',
    'INVENTORY_STOCK_OVERFLOW',
    'SETTLEMENT_REFERENCE_ALREADY_USED',
    'MANUAL_RECONCILIATION_REQUIRED',
    '23514',
  ].includes(code)) {
    throw new ConflictError(
      code === '23514'
        ? 'Inventory integrity constraints prevented cancellation. No order or stock changes were committed; manual inventory review is required.'
        : message,
      code === '23514' ? 'INVENTORY_INTEGRITY_CONFLICT' : code,
    );
  }
  throw unavailable(message);
}

async function callAdminRpc(name: string, params: Record<string, unknown>): Promise<unknown> {
  if (!isSupabaseConfigured()) throw unavailable('Supabase order storage is not configured.');
  let result;
  try {
    result = await getSupabaseAdminClient().rpc(name, params);
  } catch {
    throw unavailable();
  }
  if (result.error) {
    if (name === 'admin_verify_order_payment' && ['PGRST202', '42883'].includes(result.error.code)) {
      throw new ServiceUnavailableError('Payment verification requires the reconciled payment ledger.', 'PAYMENT_LEDGER_REQUIRED');
    }
    if (result.error.code === '23514' && ['admin_update_order_status', 'admin_save_order_fulfillment'].includes(name)) {
      throw new ConflictError('Check verified payment and fulfillment eligibility before continuing.', 'FULFILLMENT_BLOCKED');
    }
    raiseRpcError(result.error);
  }
  const data: unknown = result.data;
  if (!data || typeof data !== 'object') throw unavailable('Supabase did not confirm the order operation.');
  return data;
}

async function callOrderRpc(name: string, params: Record<string, unknown>): Promise<OrderRow> {
  const data = await callAdminRpc(name, params);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw unavailable('Supabase did not return the expected order operation result.');
  }
  return data as OrderRow;
}

function auditArgs(actor: AdminSessionData, context: { ipAddress?: string; userAgent?: string }) {
  return {
    p_actor_id: actor.userId,
    p_actor_email: actor.email,
    p_actor_role: actor.role,
    p_ip_address: context.ipAddress || '127.0.0.1',
    p_user_agent: (context.userAgent || 'CircleUp Admin').slice(0, 1024),
  };
}

/**
 * Computes a deterministic SHA-256 fingerprint for a physical return inspection.
 *
 * Included fields:
 *   - orderId: canonical UUID of the order (trimmed, lower-cased)
 *   - inspectionStatus: PASSED or FAILED (upper-cased, trimmed)
 *   - items: sorted by orderItemId code-point comparison (< / >) containing:
 *       - orderItemId: UUID string (trimmed, lower-cased)
 *       - quantity: positive integer
 *       - routingAction: RESTOCK, DRY_CLEAN, ALTERATION, DISCARD (upper-cased, trimmed)
 *       - stockRestored: boolean flag representing physical inventory effect
 *
 * Excluded fields:
 *   - Non-functional UI metadata (tracking notes, timestamps, ephemeral actor session data)
 */
export function computeReturnFingerprint(params: {
  orderId?: string;
  orderRef?: string;
  items: Array<{ orderItemId: string; quantity: number; routingAction: string }>;
  inspectionStatus: string;
}): string {
  const normStatus = params.inspectionStatus.trim().toUpperCase();
  const rawId = params.orderId || params.orderRef || '';
  const orderId = rawId.trim().toLowerCase();

  const sortedItems = [...params.items]
    .sort((a, b) => {
      const idA = a.orderItemId.trim().toLowerCase();
      const idB = b.orderItemId.trim().toLowerCase();
      return idA < idB ? -1 : idA > idB ? 1 : 0;
    })
    .map((it) => {
      const action = it.routingAction.trim().toUpperCase();
      const willRestock = action === 'RESTOCK' && normStatus === 'PASSED';
      return {
        orderItemId: it.orderItemId.trim().toLowerCase(),
        quantity: it.quantity,
        routingAction: action,
        stockRestored: willRestock,
      };
    });

  const payload = JSON.stringify({
    orderId,
    inspectionStatus: normStatus,
    items: sortedItems,
  });

  return createHash('sha256').update(payload).digest('hex');
}

// Checking the provider cannot prove a still-payable order is closed. Only persist a
// matching capture here. The locked cancellation RPC independently rechecks the ledger.
async function reconcilePendingCancellation(reference: string) {
  const { data: order, error } = await getSupabaseAdminClient().from('orders')
    .select('order_number,status,payment_method,payment_status,razorpay_mode,razorpay_order_id,total_amount')
    .eq(reference.startsWith('ORD-') ? 'order_number' : 'id', reference).maybeSingle();
  if (error) throw unavailable();
  if (!order) throw new NotFoundError('Order not found.', 'ORDER_NOT_FOUND');
  if (order.payment_method !== 'RAZORPAY' || order.status !== 'PENDING' || order.payment_status !== 'PENDING') return;
  if (order.razorpay_mode !== env.RAZORPAY_MODE || !order.razorpay_order_id) return;
  const providerId = order.razorpay_order_id;
  const evidence = await reconcileRazorpayOrder(order.order_number, providerId);
  const payment = evidence.capturedPayment;
  if (evidence.status !== 'CAPTURED_PAYMENT_EXISTS' || !payment || evidence.authorizedPayments.length
    || !evidence.order || evidence.order.id !== providerId || evidence.order.receipt !== providerReceipt(order.order_number)
    || evidence.order.amount !== order.total_amount || evidence.order.currency !== 'INR'
    || !isCapturedPaymentForOrder(payment, {
      providerOrderId: providerId, internalOrderNumber: order.order_number, amountPaise: order.total_amount,
    })) return;
  const observation = await recordPaymentObservation({
    mode: env.RAZORPAY_MODE, orderNumber: order.order_number, providerOrderId: providerId,
    paymentOrderId: payment.order_id, paymentId: payment.id, amountPaise: payment.amount,
    currency: payment.currency, providerStatus: 'captured', captured: true, source: 'CAPTURE_RECONCILIATION',
  });
  if (!observation.ok || observation.result.reviewRequired
    || ['CONFLICT', 'UNRESOLVED'].includes(observation.result.associationState)) {
    throw new ConflictError('Payment needs reconciliation before cancellation.', 'PAYMENT_REVIEW');
  }
  await recordGatewayEvidence({
    orderNumber: order.order_number, providerOrderId: providerId,
    paymentId: payment.id, amount: payment.amount, eventType: 'payment.captured',
  });
}

export const adminOrderService = {
  async cancelOrder(orderRef: string, reason: string, actor: AdminSessionData, ipAddress?: string, review?: CancellationDecision) {
    const reference = normalizeOrderRef(orderRef);
    if (review?.decision !== 'REJECT') await reconcilePendingCancellation(reference);
    const args = { p_order_ref: reference, p_reason: reason, p_actor_id: actor.userId, p_ip_address: ipAddress || null };
    const result = review
      ? await callOrderRpc('admin_review_order_cancellation', { ...args, p_request_id: review.requestId, p_decision: review.decision })
      : await callOrderRpc('admin_cancel_order', args);
    const outcome = adminCancellationOutcomeSchema.safeParse(result.outcome);
    const order = result.order as OrderRow | undefined;
    if (!order || !outcome.success) throw unavailable('Supabase did not confirm the cancellation request.');
    let inventoryReview: AdminCancellationInventoryReview | null = null;
    if (outcome.data === 'INVENTORY_REVIEW') {
      const reviewResult = await callAdminRpc('admin_get_cancellation_review', {
        p_order_ref: normalizeOrderRef(orderRef),
        p_actor_id: actor.userId,
      });
      const parsedReview = adminCancellationInventoryReviewSchema.safeParse(reviewResult);
      if (!parsedReview.success) {
        throw unavailable('Supabase returned invalid inventory reconciliation details. No inventory or order changes were made.');
      }
      inventoryReview = parsedReview.data;
    }
    return {
      order: mapOrder({ ...order, order_items: result.order_items }),
      outcome: outcome.data,
      refundRequired: result.refund_required === true,
      restoredItemsCount: Number(result.restored_items_count || 0),
      inventoryReview,
    };
  },
  async reconcileCancellation(
    orderRef: string,
    input: Pick<AdminCancellationReconciliationInput, 'requestId' | 'inventoryDecision' | 'reason' | 'confirmed'>,
    actor: AdminSessionData,
    ipAddress?: string,
  ) {
    await reconcilePendingCancellation(normalizeOrderRef(orderRef));
    const args = {
      p_order_ref: normalizeOrderRef(orderRef),
      p_inventory_decision: input.inventoryDecision,
      p_reason: input.reason,
      p_confirmed: input.confirmed,
      p_actor_id: actor.userId,
      p_ip_address: ipAddress || null,
    };
    const result = input.requestId
      ? await callOrderRpc('admin_review_order_cancellation', { ...args, p_request_id: input.requestId, p_decision: 'APPROVE' })
      : await callOrderRpc('admin_reconcile_cancellation_inventory', args);
    const outcome = adminCancellationOutcomeSchema.safeParse(result.outcome);
    const order = result.order as OrderRow | undefined;
    if (!order || !outcome.success) throw unavailable('Supabase did not confirm the cancellation reconciliation.');
    return {
      order: mapOrder({ ...order, order_items: result.order_items }),
      outcome: outcome.data,
      refundRequired: result.refund_required === true,
      restoredItemsCount: Number(result.restored_items_count || 0),
      inventoryDecision: result.inventory_decision === 'RESTORE_STOCK' || result.inventory_decision === 'NO_STOCK_CHANGE'
        ? result.inventory_decision
        : null,
      idempotent: result.idempotent === true,
    };
  },
  async listOrders(query: { page?: unknown; limit?: unknown; status?: string; search?: string }) {
    const { page, limit, skip } = parsePagination(query);
    if (!isSupabaseConfigured()) throw unavailable('Supabase order storage is not configured.');
    const client = getSupabaseAdminClient();
    let request = client.from('orders')
      .select(orderRelations, { count: 'exact' })
      .order('created_at', { ascending: false });

    if (query.status === 'CONFIRMED') {
      request = request.eq('status', 'CONFIRMED').eq('payment_status', 'PAID').eq('order_requires_review', false);
    } else if (query.status === 'PACKED') request = request.in('status', ['PACKED', 'PROCESSING']);
    else if (query.status && query.status !== 'ALL') request = request.eq('status', query.status.toUpperCase());
    const search = query.search?.trim().replace(/[\\%_.,()]/g, ' ');
    if (search) request = request.or(`order_number.ilike.%${search}%,customer_name.ilike.%${search}%,customer_email.ilike.%${search}%,customer_phone.ilike.%${search}%`);

    let result;
    try {
      result = await request.range(skip, skip + limit - 1);
    } catch {
      throw unavailable('Failed to retrieve admin orders from Supabase.');
    }
    if (result.error) throw unavailable('Failed to retrieve admin orders from Supabase.');
    const rows = Array.isArray(result.data) ? result.data as OrderRow[] : [];
    const total = typeof result.count === 'number' ? result.count : rows.length;
    return { orders: rows.map(mapOrder), meta: buildPaginationMeta(page, limit, total) };
  },

  async updateOrderStatus(
    orderRef: string,
    newStatus: OrderStatus,
    actor: AdminSessionData,
    auditContext: { ipAddress?: string; userAgent?: string },
  ) {
    if (['CANCELLED', 'RETURNED', 'REFUNDED'].includes(newStatus)) {
      throw new BadRequestError('Use the authorized cancellation, return, or refund workflow.', 'CANCELLATION_REAUTH_REQUIRED');
    }
    if (!ORDER_STATUS_TRANSITIONS[newStatus] && newStatus !== 'PENDING') {
      throw new BadRequestError('Order status is invalid.', 'VALIDATION_ERROR');
    }
    if (newStatus === 'CONFIRMED') {
      throw new BadRequestError('Confirmation requires verified payment.', 'PAYMENT_VERIFICATION_REQUIRED');
    }
    const result = await callOrderRpc('admin_update_order_status', {
      p_order_ref: normalizeOrderRef(orderRef),
      p_new_status: newStatus,
      ...auditArgs(actor, auditContext),
    });
    const order = result.order as OrderRow | undefined;
    if (!order) throw unavailable('Supabase did not return the updated order.');
    const mapped = mapOrder({ ...order, order_items: result.order_items });
    return mapped;
  },

  async markPaymentReceived(
    orderRef: string,
    actor: AdminSessionData,
    auditContext: { ipAddress?: string; userAgent?: string },
    options?: {
      utrNumber?: string;
      paymentProofUrl?: string;
      confirmedAmountPaise?: number;
      bankStatementConfirmed?: boolean;
      verificationReason?: string;
    },
  ) {
    const confirmedAmount = options?.confirmedAmountPaise;
    if (!confirmedAmount || !Number.isInteger(confirmedAmount) || confirmedAmount <= 0) {
      throw new BadRequestError('Explicit confirmed positive payment amount in paise is mandatory.', 'VALIDATION_ERROR');
    }

    const utr = options?.utrNumber?.trim();
    if (!utr || utr.length < 6) {
      throw new BadRequestError('External bank transaction reference (UTR >= 6 chars) is mandatory for offline payment attestation.', 'VALIDATION_ERROR');
    }
    if (options?.bankStatementConfirmed !== true || (options.verificationReason || '').trim().length < 10) {
      throw new BadRequestError('Confirm the bank statement or cash receipt independently and provide a verification reason.', 'PAYMENT_EVIDENCE_INSUFFICIENT');
    }

    const result = await callOrderRpc('admin_verify_order_payment', {
      p_order_ref: normalizeOrderRef(orderRef),
      p_utr_number: utr,
      p_payment_proof_url: options?.paymentProofUrl || null,
      p_confirmed_amount_paise: confirmedAmount,
      p_bank_statement_confirmed: true,
      p_verification_reason: options.verificationReason?.trim(),
      ...auditArgs(actor, auditContext),
    });
    const order = result.order as OrderRow | undefined;
    if (!order) throw unavailable('Supabase did not return the payment update.');
    return mapOrder({ ...order, order_items: result.order_items });
  },

  async requestRefund(
    orderRef: string,
    amountPaise: number,
    reason: string,
    actor: AdminSessionData,
    auditContext: { ipAddress?: string; userAgent?: string },
    options: { idempotencyKey: string; sourceReturnId?: string },
  ) {
    const result = await callOrderRpc('admin_request_order_refund', {
      p_order_ref: normalizeOrderRef(orderRef),
      p_amount_paise: amountPaise,
      p_reason: reason,
      p_idempotency_key: options.idempotencyKey.trim(),
      p_source_return_id: options.sourceReturnId || null,
      ...auditArgs(actor, auditContext),
    });
    if (!result.refund) throw unavailable('Supabase did not return the refund request.');
    return { refund: result.refund, idempotent: result.idempotent === true };
  },

  async listFinancialOrders(search?: string) {
    const data = await callAdminRpc('admin_list_financial_orders', {
      p_search: search?.trim() || null,
      p_limit: 100,
    });
    if (!Array.isArray(data)) throw unavailable('Supabase did not return financial order records.');
    return data;
  },

  async getFinancialHistory(orderRef: string) {
    return callOrderRpc('admin_get_order_financial_history', {
      p_order_ref: normalizeOrderRef(orderRef),
    });
  },

  async decideRefund(
    refundId: string,
    decision: 'APPROVE' | 'REJECT',
    reason: string,
    actor: AdminSessionData,
    auditContext: { ipAddress?: string; userAgent?: string },
  ) {
    return callOrderRpc('admin_decide_order_refund', {
      p_refund_id: refundId,
      p_decision: decision,
      p_reason: reason.trim(),
      ...auditArgs(actor, auditContext),
    });
  },

  async markRefundPendingSettlement(
    refundId: string,
    reason: string,
    actor: AdminSessionData,
    auditContext: { ipAddress?: string; userAgent?: string },
  ) {
    return callOrderRpc('admin_mark_refund_pending_settlement', {
      p_refund_id: refundId,
      p_reason: reason.trim(),
      ...auditArgs(actor, auditContext),
    });
  },

  async settleRefund(
    refundId: string,
    settlement: { settlementReference: string; evidenceReference: string; reason: string },
    actor: AdminSessionData,
    auditContext: { ipAddress?: string; userAgent?: string },
  ) {
    const result = await callOrderRpc('admin_settle_order_refund', {
      p_refund_id: refundId,
      p_settlement_reference: normalizeSettlementReference(settlement.settlementReference),
      p_settlement_evidence: { evidenceReference: settlement.evidenceReference.trim(), type: 'MANUAL_SETTLEMENT' },
      p_reason: settlement.reason.trim(),
      ...auditArgs(actor, auditContext),
    });
    if (result.refund && result.idempotent !== true && result.order) {
      const refund = result.refund as OrderRow;
      const amount = Number(refund.amount_paise || 0);
      const order = mapOrder(result.order as OrderRow);
      void emailService.sendRefundConfirmation(
        {
          orderNumber: order.orderNumber,
          customerEmail: typeof order.customer.email === 'string' ? order.customer.email : undefined,
          customerName: typeof order.customer.name === 'string' ? order.customer.name : undefined,
        },
        amount,
        settlement.reason.trim(),
      ).catch(() => {});
    }
    return result;
  },

  async failRefund(
    refundId: string,
    failure: { reason: string; evidenceReference: string; verifiedNonExecution: true },
    actor: AdminSessionData,
    auditContext: { ipAddress?: string; userAgent?: string },
  ) {
    return callOrderRpc('admin_record_refund_failure', {
      p_refund_id: refundId,
      p_reason: failure.reason.trim(),
      p_failure_evidence: {
        evidenceReference: failure.evidenceReference.trim(),
        verified_non_execution: failure.verifiedNonExecution,
        type: 'MANUAL_SETTLEMENT_FAILURE',
      },
      ...auditArgs(actor, auditContext),
    });
  },

  async recordReturnInspection(
    orderRef: string,
    params: {
      items: Array<{ orderItemId: string; quantity: number; routingAction: 'RESTOCK' | 'DRY_CLEAN' | 'ALTERATION' | 'DISCARD' }>;
      trackingNumber?: string;
      inspectionStatus: 'PASSED' | 'FAILED' | 'CONDITIONAL';
      inspectionNotes?: string;
      idempotencyKey: string;
    },
    actor: AdminSessionData,
    auditContext: { ipAddress?: string; userAgent?: string },
  ) {
    if (!params.items || !Array.isArray(params.items) || params.items.length === 0) {
      throw new BadRequestError('Physical return items are required.', 'VALIDATION_ERROR');
    }
    if (!params.idempotencyKey || params.idempotencyKey.trim().length < 10) {
      throw new BadRequestError('A valid idempotency key (>= 10 chars) is required.', 'VALIDATION_ERROR');
    }

    if (!isSupabaseConfigured()) throw unavailable('Supabase order storage is not configured.');
    const client = getSupabaseAdminClient();
    const norm = normalizeOrderRef(orderRef);
    const { data: ord, error: ordErr } = await client
      .from('orders')
      .select('id, order_number')
      .or(`order_number.eq.${norm},id.eq.${norm}`)
      .maybeSingle();

    if (ordErr || !ord?.id) {
      throw new NotFoundError(`Order ${orderRef} was not found.`, 'ORDER_NOT_FOUND');
    }

    const resolvedOrderId = String(ord.id).toLowerCase();

    const canonicalFingerprint = computeReturnFingerprint({
      orderId: resolvedOrderId,
      items: params.items,
      inspectionStatus: params.inspectionStatus,
    });

    const formattedItems = [...params.items]
      .sort((a, b) => {
        const idA = a.orderItemId.trim().toLowerCase();
        const idB = b.orderItemId.trim().toLowerCase();
        return idA < idB ? -1 : idA > idB ? 1 : 0;
      })
      .map((it) => ({
        orderItemId: it.orderItemId.trim().toLowerCase(),
        quantity: it.quantity,
        routingAction: it.routingAction.trim().toUpperCase(),
      }));

    const result = await callOrderRpc('admin_record_physical_return_inspection', {
      p_order_ref: norm,
      p_items: formattedItems,
      p_tracking_number: params.trackingNumber?.trim() || null,
      p_inspection_status: params.inspectionStatus,
      p_inspection_notes: params.inspectionNotes?.trim() || null,
      p_idempotency_key: params.idempotencyKey.trim(),
      p_fingerprint: canonicalFingerprint,
      ...auditArgs(actor, auditContext),
    });

    const order = result.order as OrderRow | undefined;
    if (!order) throw unavailable('Supabase did not return the return inspection result.');
    return {
      order: mapOrder({ ...order, order_items: result.order_items }),
      return: result.return,
    };
  },

  async authorizeReservationRelease(
    orderRef: string,
    params: {
      reason: string;
      cancellationProof?: Record<string, unknown>;
    },
    actor: AdminSessionData,
    _auditContext: { ipAddress?: string; userAgent?: string },
  ) {
    if (!actor || actor.role !== 'owner') {
      throw new ForbiddenError('Only active administrative owners can authorize manual reservation release.', 'FORBIDDEN');
    }
    void _auditContext;

    if (!params.reason || params.reason.trim().length < 10) {
      throw new BadRequestError('A detailed release authorization reason (>= 10 chars) is required.', 'VALIDATION_ERROR');
    }

    const result = await callOrderRpc('admin_authorize_reservation_release', {
      p_order_ref: normalizeOrderRef(orderRef),
      p_actor_id: actor.userId,
      p_reason: params.reason.trim(),
      p_cancellation_proof: params.cancellationProof || null,
    });

    return result;
  },

  async cancelUnboundUncertainOrder(
    orderRef: string,
    input: {
      requestId?: string | null;
      reason: string;
      idempotencyKey: string;
      dashboardVerifiedNoOrder: boolean;
    },
    actor: AdminSessionData,
    ipAddress?: string,
  ) {
    if (!actor || actor.role !== 'owner') {
      throw new ForbiddenError('Only active owners can cancel unbound uncertain Razorpay orders.', 'FORBIDDEN');
    }
    if (!isSupabaseConfigured()) throw unavailable('Supabase order storage is not configured.');
    if (!input.dashboardVerifiedNoOrder) {
      throw new BadRequestError('Confirm in Razorpay Dashboard that no order or payment exists for this receipt.', 'VALIDATION_ERROR');
    }
    const normalized = normalizeOrderRef(orderRef);
    const { data: order, error } = await getSupabaseAdminClient().from('orders')
      .select('id,order_number,status,payment_method,payment_status,razorpay_mode,razorpay_order_id,razorpay_payment_id,razorpay_review_reason')
      .eq(normalized.startsWith('ORD-') ? 'order_number' : 'id', normalized)
      .maybeSingle();
    if (error) throw unavailable(`Failed to load order: ${error.message}`);
    if (!order) throw new NotFoundError(`Order ${orderRef} not found.`, 'ORDER_NOT_FOUND');

    const mode = order.razorpay_mode === 'test' || order.razorpay_mode === 'live'
      ? order.razorpay_mode
      : env.RAZORPAY_MODE;
    if (order.payment_method !== 'RAZORPAY' || mode !== env.RAZORPAY_MODE) {
      throw new ConflictError('Order payment method or mode does not match server Razorpay configuration.', 'MODE_MISMATCH');
    }
    if (order.razorpay_order_id) {
      throw new ConflictError('Bound Razorpay orders cannot use unbound cancellation.', 'ORDER_CONFLICT');
    }

    // Perform a strict, complete live receipt lookup directly so failed, timed-out,
    // malformed, or multi-order responses THROW and can NEVER produce valid clearance evidence.
    const receiptChecked = providerReceipt(order.order_number);
    let existingProviderOrder: Awaited<ReturnType<typeof fetchRazorpayOrderByReceipt>>;
    try {
      existingProviderOrder = await fetchRazorpayOrderByReceipt(receiptChecked);
    } catch {
      throw new ServiceUnavailableError(
        'Razorpay receipt lookup failed or was incomplete. No clearance evidence was recorded; reservation retained.',
        'PAYMENT_PROVIDER_UNAVAILABLE',
      );
    }
    if (existingProviderOrder) {
      throw new ConflictError(
        `Razorpay returned matching order ${existingProviderOrder.id} for this receipt. Cancellation aborted; run Check Razorpay Status.`,
        'PAYMENT_ACTIVITY_REQUIRES_REVIEW',
      );
    }

    // Record genuine, server-generated empty receipt lookup in the durable journal.
    const { data: checkData, error: checkError } = await getSupabaseAdminClient().rpc('razorpay_record_empty_receipt_check', {
      p_order_ref: order.id,
      p_mode: mode,
      p_actor_id: actor.userId,
      p_receipt: receiptChecked,
      p_matching_orders_count: 0,
      p_lookup_complete: true,
    });
    if (checkError || !checkData || typeof (checkData as Record<string, unknown>).receiptCheckId !== 'string') {
      const msg = String(checkError?.message || 'Unable to record receipt reconciliation check.');
      if (checkError?.code === '42501') throw new ForbiddenError('An active Owner is required.', 'FORBIDDEN');
      if (checkError?.code === '23514' || checkError?.code === '22023') throw new ConflictError(msg, 'ORDER_CONFLICT');
      throw unavailable(`Failed to record empty receipt check: ${msg}`);
    }
    const receiptCheckId = String((checkData as Record<string, unknown>).receiptCheckId);

    const attestation = {
      classification: 'OWNER_AUTHORIZED_RISK_ACCEPTANCE',
      receiptCheckId,
      dashboardVerifiedNoOrder: true,
    };
    const fingerprintHex = createHash('sha256')
      .update(JSON.stringify([
        'circleup-unbound-cancel-v2',
        order.id,
        actor.userId,
        input.requestId ?? null,
        input.idempotencyKey.trim(),
        input.reason.trim(),
        receiptCheckId,
      ]))
      .digest('hex');

    const { data, error: rpcError } = await getSupabaseAdminClient().rpc('razorpay_owner_cancel_unbound_uncertain_order', {
      p_order_ref: order.id,
      p_mode: mode,
      p_actor_id: actor.userId,
      p_request_id: input.requestId ?? null,
      p_clearance_key: input.idempotencyKey.trim(),
      p_reason: input.reason.trim(),
      p_attestation_evidence: attestation,
      p_clearance_fingerprint: `\\x${fingerprintHex}`,
      p_ip_address: ipAddress || null,
    });
    if (rpcError) {
      const msg = String(rpcError.message || '');
      if (rpcError.code === '42501') throw new ForbiddenError('An active Owner is required.', 'FORBIDDEN');
      if (rpcError.code === '22023') throw new BadRequestError(msg, 'VALIDATION_ERROR');
      if (rpcError.code === 'P0001') throw new ConflictError(msg, 'ORDER_CONFLICT');
      throw unavailable(`Failed to cancel unbound uncertain order: ${msg}`);
    }
    const result = (data || {}) as Record<string, unknown>;
    return {
      outcome: 'CANCELLED' as const,
      classification: 'OWNER_AUTHORIZED_RISK_ACCEPTANCE' as const,
      duplicate: result.duplicate === true,
      refundRequired: false,
      restoredItemsCount: Number(result.restored_items_count || 0),
      receiptCheckId,
      order: mapOrder({ ...(result.order as OrderRow), order_items: result.order_items }),
    };
  },

  async checkRazorpayStatus(orderRef: string, actor: AdminSessionData): Promise<RazorpayStatusCheckResult> {
    if (!actor || actor.role !== 'owner') {
      throw new ForbiddenError('Only active owners can check Razorpay provider status.', 'FORBIDDEN');
    }
    if (!isSupabaseConfigured()) throw unavailable('Supabase order storage is not configured.');
    const normalized = normalizeOrderRef(orderRef);
    const { data: order, error } = await getSupabaseAdminClient().from('orders')
      .select('id,order_number,status,payment_method,payment_status,razorpay_mode,razorpay_order_id,razorpay_payment_id,total_amount,is_payment_unresolved,is_reservation_held')
      .eq(normalized.startsWith('ORD-') ? 'order_number' : 'id', normalized)
      .maybeSingle();
    if (error) throw unavailable(`Failed to load order for Razorpay check: ${error.message}`);
    if (!order) throw new NotFoundError(`Order ${orderRef} not found.`, 'ORDER_NOT_FOUND');

    const loadSnapshotSafe = () => this.getRazorpayReviewSnapshot(order.id).catch(() => null);
    if (order.payment_method !== 'RAZORPAY') {
      return {
        outcome: 'NOT_APPLICABLE',
        lookupMode: 'NONE',
        providerOrderId: null,
        providerOrderStatus: null,
        paymentCount: 0,
        capturedPaymentId: null,
        authorizedCount: 0,
        failedCount: 0,
        mismatchedCount: 0,
        reservationRetained: Boolean(order.is_reservation_held),
        safeToCancel: false,
        recommendedAction: 'No Razorpay action required for this payment method.',
        explanation: 'This order does not use Razorpay online payments.',
        snapshot: null,
      };
    }

    const mode = order.razorpay_mode === 'test' || order.razorpay_mode === 'live'
      ? order.razorpay_mode
      : env.RAZORPAY_MODE;
    if (mode !== env.RAZORPAY_MODE) {
      return {
        outcome: 'PROVIDER_LOOKUP_FAILED',
        lookupMode: order.razorpay_order_id ? 'ORDER_ID_RECONCILIATION' : 'RECEIPT_RECONCILIATION',
        providerOrderId: order.razorpay_order_id ?? null,
        providerOrderStatus: null,
        paymentCount: 0,
        capturedPaymentId: null,
        authorizedCount: 0,
        failedCount: 0,
        mismatchedCount: 0,
        reservationRetained: true,
        safeToCancel: false,
        recommendedAction: 'Verify server RAZORPAY_MODE matches this order before retrying reconciliation.',
        explanation: `Order mode (${mode.toUpperCase()}) does not match server Razorpay mode (${env.RAZORPAY_MODE.toUpperCase()}). Inventory reservation retained.`,
        snapshot: await loadSnapshotSafe(),
      };
    }

    const lookupMode = order.razorpay_order_id ? 'ORDER_ID_RECONCILIATION' : 'RECEIPT_RECONCILIATION';
    const recon = await reconcileRazorpayOrder(order.order_number, order.razorpay_order_id ?? undefined);
    const baseMetrics = {
      lookupMode,
      providerOrderId: recon.order?.id ?? order.razorpay_order_id ?? null,
      providerOrderStatus: recon.order?.status ?? null,
      paymentCount: recon.payments.length,
      capturedPaymentId: recon.capturedPayment?.id ?? null,
      authorizedCount: recon.authorizedPayments.length,
      failedCount: recon.failedPayments.length,
      mismatchedCount: recon.mismatchedPayments.length,
    } as const;

    if (recon.status === 'UNCERTAIN' && !recon.order) {
      return {
        ...baseMetrics,
        outcome: 'NO_PROVIDER_ORDER_FOUND',
        reservationRetained: true,
        safeToCancel: false,
        recommendedAction: 'Retain inventory reservation and check Razorpay Dashboard directly by receipt before taking any cancellation action.',
        explanation: lookupMode === 'RECEIPT_RECONCILIATION'
          ? 'No Razorpay order was found for this receipt. An empty lookup does not prove permanent provider closure, so the inventory reservation is retained.'
          : 'Razorpay could not return definitive status for the bound order ID. The inventory reservation is retained.',
        snapshot: await loadSnapshotSafe(),
      };
    }

    if (recon.order) {
      const expectedReceipt = providerReceipt(order.order_number);
      const consistent = recon.order.receipt === expectedReceipt
        && (!order.razorpay_order_id || recon.order.id === order.razorpay_order_id)
        && recon.order.amount === order.total_amount
        && recon.order.currency === 'INR';

      const providerStatus: 'created' | 'attempted' | 'paid' =
        recon.order.status === 'paid' || recon.order.status === 'attempted'
          ? recon.order.status
          : 'created';
      const orderObs = await recordOrderObservation({
        mode,
        orderNumber: order.order_number,
        providerOrderId: recon.order.id,
        receipt: recon.order.receipt,
        amountPaise: recon.order.amount,
        currency: recon.order.currency,
        providerStatus,
        source: lookupMode,
        bindingOutcome: consistent ? 'RECONCILED' : 'BIND_AMBIGUOUS',
      });

      if (!consistent || !orderObs.ok || orderObs.result.reviewRequired
        || ['CONFLICT', 'UNRESOLVED'].includes(orderObs.result.associationState)) {
        return {
          ...baseMetrics,
          outcome: 'CONFLICT_REQUIRES_REVIEW',
          reservationRetained: true,
          safeToCancel: false,
          recommendedAction: 'Open the review case below, inspect the conflicting evidence, and record an Owner decision with password reauthentication.',
          explanation: 'Razorpay order metadata conflicts with this internal order or requires owner review. Reservation retained.',
          snapshot: await loadSnapshotSafe(),
        };
      }

      if (!order.razorpay_order_id && order.status === 'PENDING' && order.payment_status === 'PENDING') {
        await bindRazorpayOrder(order.order_number, recon.order.id).catch(() => undefined);
      }

      if (recon.capturedPayments.length > 1 || recon.mismatchedPayments.length > 0) {
        return {
          ...baseMetrics,
          outcome: 'CONFLICT_REQUIRES_REVIEW',
          reservationRetained: true,
          safeToCancel: false,
          recommendedAction: 'Inspect multiple/mismatched payments in Razorpay Dashboard and resolve the open review case below with Owner password reauthentication.',
          explanation: 'Multiple or mismatched payment records were found on Razorpay. Review evidence below before taking action; reservation retained.',
          snapshot: await loadSnapshotSafe(),
        };
      }

      const captured = recon.capturedPayment;
      if (recon.status === 'CAPTURED_PAYMENT_EXISTS' && captured && recon.authorizedPayments.length === 0) {
        const validCapture = isCapturedPaymentForOrder(captured, {
          providerOrderId: recon.order.id,
          internalOrderNumber: order.order_number,
          amountPaise: order.total_amount,
        });
        const payObs = await recordPaymentObservation({
          mode,
          orderNumber: order.order_number,
          providerOrderId: recon.order.id,
          paymentOrderId: captured.order_id,
          paymentId: captured.id,
          amountPaise: captured.amount,
          currency: captured.currency,
          providerStatus: 'captured',
          captured: true,
          source: 'CAPTURE_RECONCILIATION',
        });
        if (!validCapture || !payObs.ok || payObs.result.reviewRequired
          || ['CONFLICT', 'UNRESOLVED'].includes(payObs.result.associationState)) {
          return {
            ...baseMetrics,
            outcome: 'CONFLICT_REQUIRES_REVIEW',
            reservationRetained: true,
            safeToCancel: false,
            recommendedAction: 'Inspect the captured payment discrepancy in the review case below before confirming or fulfilling.',
            explanation: 'Captured payment evidence requires manual owner review before confirmation or fulfillment. Reservation retained.',
            snapshot: await loadSnapshotSafe(),
          };
        }
        await recordGatewayEvidence({
          orderNumber: order.order_number,
          providerOrderId: recon.order.id,
          paymentId: captured.id,
          amount: captured.amount,
          eventType: 'payment.captured',
        });
        return {
          ...baseMetrics,
          outcome: 'CAPTURE_RECORDED',
          reservationRetained: false,
          safeToCancel: true,
          recommendedAction: 'Order is now verified paid. You may fulfill it, or use Cancel Order (with Owner password reauthentication) to create an atomic refund obligation.',
          explanation: `Verified Razorpay capture ${captured.id} was recorded through the authoritative capture workflow.`,
          snapshot: await loadSnapshotSafe(),
        };
      }

      if (recon.authorizedPayments.length > 0) {
        return {
          ...baseMetrics,
          outcome: 'AWAITING_CAPTURE',
          reservationRetained: true,
          safeToCancel: false,
          recommendedAction: 'Wait for Razorpay capture webhook or re-check status later. Do not cancel or release stock while an authorization is open.',
          explanation: 'Razorpay reports an authorized payment awaiting capture. Inventory reservation must remain held until capture or expiry is resolved.',
          snapshot: await loadSnapshotSafe(),
        };
      }

      return {
        ...baseMetrics,
        outcome: 'ORDER_STILL_PAYABLE',
        reservationRetained: true,
        safeToCancel: false,
        recommendedAction: 'Retain reservation until the Razorpay order is confirmed closed in Razorpay Dashboard, or wait for the customer to complete/expire payment.',
        explanation: `Razorpay order ${recon.order.id} is still open (status: ${recon.order.status}, failed attempts: ${recon.failedPayments.length}). Open orders with failed attempts do not prove permanent closure, so the reservation is retained.`,
        snapshot: await loadSnapshotSafe(),
      };
    }

    return {
      ...baseMetrics,
      outcome: 'PROVIDER_LOOKUP_FAILED',
      reservationRetained: true,
      safeToCancel: false,
      recommendedAction: 'Retry Check Razorpay Status in a moment or inspect Razorpay Dashboard directly. Reservation remains held.',
      explanation: 'Razorpay status lookup did not produce a conclusive result. Inventory reservation retained.',
      snapshot: await loadSnapshotSafe(),
    };
  },

  async getRazorpayReviewSnapshot(orderRef: string): Promise<RazorpayReviewSnapshot> {
    if (!isSupabaseConfigured()) throw unavailable('Supabase order storage is not configured.');
    const normalized = normalizeOrderRef(orderRef);
    const { data, error } = await getSupabaseAdminClient().rpc('razorpay_admin_get_review_snapshot', {
      p_order_ref: normalized,
    });
    if (error) {
      if (error.code === '42501') {
        throw new ForbiddenError('Service role authorization is required to read review snapshots.', 'FORBIDDEN');
      }
      if (error.code === '22023') {
        throw new BadRequestError(error.message || 'Order reference is invalid.', 'VALIDATION_ERROR');
      }
      throw unavailable(`Failed to load Razorpay review snapshot: ${error.message}`);
    }
    if (!data) throw new NotFoundError(`Order ${orderRef} not found.`, 'ORDER_NOT_FOUND');

    const parsed = razorpayReviewSnapshotSchema.safeParse(data);
    if (!parsed.success) {
      throw unavailable('Razorpay review snapshot response failed schema validation.');
    }
    return parsed.data;
  },

  async resolveRazorpayReviewCase(
    orderRef: string,
    caseId: string,
    input: Omit<AdminResolveRazorpayReviewInput, 'password'>,
    actor: AdminSessionData,
  ) {
    if (!actor || actor.role !== 'owner') {
      throw new ForbiddenError('Only active owners can resolve Razorpay review cases.', 'FORBIDDEN');
    }
    if (!isSupabaseConfigured()) throw unavailable('Supabase order storage is not configured.');
    const normalizedRef = normalizeOrderRef(orderRef);
    const evidence = {
      orderRef: normalizedRef,
      caseId,
      decision: input.decision,
      reviewedRevision: input.reviewedRevision,
    };
    const fingerprintHex = createHash('sha256')
      .update(JSON.stringify([
        'circleup-rzp-review-res-v1',
        caseId,
        actor.userId,
        input.idempotencyKey,
        input.decision,
        input.reason.trim(),
        evidence,
        input.reviewedRevision,
      ]))
      .digest('hex');

    const { data, error } = await getSupabaseAdminClient().rpc('razorpay_resolve_review_case', {
      p_case_id: caseId,
      p_actor_id: actor.userId,
      p_resolution_key: input.idempotencyKey.trim(),
      p_resolution_code: input.decision,
      p_resolution_reason: input.reason.trim(),
      p_resolution_evidence: evidence,
      p_resolution_fingerprint: `\\x${fingerprintHex}`,
      p_reviewed_revision: input.reviewedRevision,
    });

    if (error) {
      const msg = String(error.message || '');
      if (/REVIEW_REFRESH_REQUIRED/i.test(msg)) {
        throw new ConflictError(
          'Review evidence has changed. Refresh the snapshot before submitting a new decision.',
          'REVIEW_REFRESH_REQUIRED',
        );
      }
      if (/conflicting resolution/i.test(msg)) {
        throw new ConflictError('A different resolution decision was already recorded for this case.', 'REVIEW_DECISION_CONFLICT');
      }
      if (error.code === '42501') {
        throw new ForbiddenError('An active owner account is required.', 'FORBIDDEN');
      }
      if (error.code === '22023') {
        throw new BadRequestError(msg || 'Invalid review resolution request.', 'VALIDATION_ERROR');
      }
      raiseRpcError(error);
    }
    return data as Record<string, unknown>;
  },

  async clearRazorpayFulfillment(
    orderRef: string,
    input: Omit<AdminClearRazorpayFulfillmentInput, 'password'>,
    actor: AdminSessionData,
  ) {
    if (!actor || actor.role !== 'owner') {
      throw new ForbiddenError('Only active owners can clear Razorpay fulfillment holds.', 'FORBIDDEN');
    }
    if (!isSupabaseConfigured()) throw unavailable('Supabase order storage is not configured.');
    const normalized = normalizeOrderRef(orderRef);
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalized);
    const client = getSupabaseAdminClient();

    const { data: orderRow, error: orderError } = await client
      .from('orders')
      .select('id, order_number, razorpay_mode, payment_method')
      .eq(isUuid ? 'id' : 'order_number', normalized)
      .maybeSingle();

    if (orderError) throw unavailable(`Failed to load order for clearance: ${orderError.message}`);
    if (!orderRow) throw new NotFoundError(`Order ${orderRef} not found.`, 'ORDER_NOT_FOUND');
    if (orderRow.payment_method !== 'RAZORPAY' || (orderRow.razorpay_mode !== 'test' && orderRow.razorpay_mode !== 'live')) {
      throw new BadRequestError('Order is not eligible for Razorpay fulfillment clearance.', 'VALIDATION_ERROR');
    }

    const sortedHoldIds = [...new Set(input.holdIds.map((h) => h.trim().toLowerCase()))].sort();
    const evidence = {
      orderNumber: String(orderRow.order_number),
      mode: String(orderRow.razorpay_mode),
      holdIds: sortedHoldIds,
      reviewedRevision: input.reviewedRevision,
    };
    const fingerprintHex = createHash('sha256')
      .update(JSON.stringify([
        'circleup-rzp-fulfillment-clear-v1',
        String(orderRow.id),
        String(orderRow.razorpay_mode),
        actor.userId,
        sortedHoldIds,
        input.reviewedRevision,
        input.idempotencyKey.trim(),
        input.reason.trim(),
        evidence,
      ]))
      .digest('hex');

    const { data, error } = await client.rpc('razorpay_owner_clear_fulfillment', {
      p_order_id: String(orderRow.id),
      p_mode: String(orderRow.razorpay_mode),
      p_actor_id: actor.userId,
      p_hold_ids: sortedHoldIds,
      p_reviewed_revision: input.reviewedRevision,
      p_clearance_key: input.idempotencyKey.trim(),
      p_clearance_reason: input.reason.trim(),
      p_clearance_evidence: evidence,
      p_clearance_fingerprint: `\\x${fingerprintHex}`,
    });

    if (error) {
      const msg = String(error.message || '');
      if (/REVIEW_REFRESH_REQUIRED/i.test(msg)) {
        throw new ConflictError(
          'Hold state or evidence revision has changed. Refresh the snapshot before clearing fulfillment.',
          'REVIEW_REFRESH_REQUIRED',
        );
      }
      if (/conflicting decision|Open journal review|prerequisites|Authoritative verified capture|competing captured/i.test(msg)) {
        throw new ConflictError(msg, 'CLEARANCE_NOT_ELIGIBLE');
      }
      if (error.code === '42501') {
        throw new ForbiddenError('An active owner account is required.', 'FORBIDDEN');
      }
      if (error.code === '22023') {
        throw new BadRequestError(msg || 'Invalid fulfillment clearance parameters.', 'VALIDATION_ERROR');
      }
      raiseRpcError(error);
    }
    return data as Record<string, unknown>;
  },

  async createFulfillment(
    orderRef: string,
    trackingNumber: string,
    carrier: string,
    notes: string | undefined,
    actor: AdminSessionData,
    auditContext: { ipAddress?: string; userAgent?: string },
  ) {
    const result = await callOrderRpc('admin_save_order_fulfillment', {
      p_order_ref: normalizeOrderRef(orderRef),
      p_tracking_number: trackingNumber,
      p_carrier: carrier,
      p_notes: notes || null,
      ...auditArgs(actor, auditContext),
    });
    const order = result.order as OrderRow | undefined;
    if (!order) throw unavailable('Supabase did not return the fulfillment result.');
    const mapped = mapOrder({ ...order, order_items: result.order_items });

    return { order: { ...mapped, courier: carrier, trackingNumber }, fulfillment: result.fulfillment };
  },

  async getDailyReconciliation(days = 30) {
    if (!isSupabaseConfigured()) throw unavailable('Supabase order storage is not configured.');
    let result;
    try {
      result = await getSupabaseAdminClient().rpc('admin_get_daily_reconciliation_evidence', { p_days: days });
    } catch {
      throw unavailable('Failed to retrieve reconciliation data from Supabase.');
    }
    if (result.error) throw unavailable('Failed to retrieve reconciliation data.');
    return result.data || [];
  },
};
