import { z } from 'zod';
import { OrderStatus, PaymentStatus } from '../constants/enums.js';
import { moneyPaiseSchema } from './money.js';

export const cartItemSchema = z.object({
  key: z.string(),
  productId: z.string(),
  name: z.string(),
  slug: z.string(),
  price: moneyPaiseSchema,
  quantity: z.number().int().positive().default(1),
  size: z.string().optional(),
  image: z.string().optional(),
});
export type CartItem = z.infer<typeof cartItemSchema>;

export const orderItemSchema = z.object({
  productId: z.string().optional(),
  serialNumber: z.string().min(1),
  name: z.string().min(1),
  price: moneyPaiseSchema,
  quantity: z.number().int().min(1).max(10).default(1),
  size: z.string().optional(),
  image: z.string().optional(),
  slug: z.string().optional(),
});
export type OrderItem = z.infer<typeof orderItemSchema>;
export type IOrderItem = OrderItem;

export const customerInfoSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters').trim(),
  email: z.string().email('Please enter a valid email address').trim().toLowerCase(),
  phone: z.string().min(8, 'Phone number must be at least 8 digits').trim(),
});
export type CustomerInfo = z.infer<typeof customerInfoSchema>;
export type ICustomerInfo = CustomerInfo;

export const shippingAddressSchema = z.object({
  addressLine: z.string().min(5, 'Address line is required').trim(),
  city: z.string().min(2, 'City is required').trim(),
  state: z.string().min(2, 'State is required').trim(),
  postalCode: z.string().min(3, 'Postal code is required').trim(),
  country: z.string().default('India'),
  landmark: z.string().optional(),
});
export type ShippingAddress = z.infer<typeof shippingAddressSchema>;
export type IShippingAddress = ShippingAddress;

export const checkoutPinCodeSchema = z.string().trim()
  .regex(/^[1-9]\d{5}$/, 'Enter a valid six-digit Indian PIN code.');

export const checkoutDeliverySchema = z.object({
  customer: customerInfoSchema.extend({
    name: z.string().trim().min(2, 'Name must be at least 2 characters.'),
    phone: z.string().trim().refine(
      (phone) => /^(?:(?:\+?91)|0)?[6-9]\d{9}$/.test(phone.replace(/[ -]/g, '')),
      'Enter a valid 10-digit Indian mobile number.',
    ),
  }).strict(),
  shippingAddress: shippingAddressSchema.extend({
    addressLine: z.string().trim().min(5, 'Address line is required.'),
    city: z.string().trim().min(2, 'City is required.'),
    state: z.string().trim().min(2, 'State is required.'),
    postalCode: checkoutPinCodeSchema,
  }).strict(),
});

export const orderStatusSchema = z.enum([
  'PENDING',
  'CONFIRMED',
  'PACKED',
  'SHIPPED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
  'RETURN_REQUESTED',
  'RETURNED',
  'REFUNDED',
]);

export const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PACKED', 'SHIPPED', 'CANCELLED'],
  PACKED: ['SHIPPED', 'CANCELLED'],
  SHIPPED: ['OUT_FOR_DELIVERY', 'DELIVERED'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: ['RETURN_REQUESTED'],
  RETURN_REQUESTED: ['RETURNED', 'REFUNDED'],
  RETURNED: ['REFUNDED'],
  REFUNDED: [],
  CANCELLED: [],
} as const;

export function canTransitionOrderStatus(currentStatus: OrderStatus, nextStatus: OrderStatus): boolean {
  if (currentStatus === nextStatus) return true;
  const allowed = ORDER_STATUS_TRANSITIONS[currentStatus];
  return Boolean(allowed && (allowed as readonly string[]).includes(nextStatus));
}

export const razorpayAvailabilitySchema = z.object({ available: z.boolean() });
export type RazorpayAvailability = z.infer<typeof razorpayAvailabilitySchema>;

export const paymentMethodSchema = z.enum([
  'WHATSAPP_UPI',
  'CASH_ON_DELIVERY',
  'ONLINE_UPI',
  'RAZORPAY',
]);

export const paymentStatusSchema = z.enum([
  'PENDING',
  'PARTIALLY_PAID',
  'PAID',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'FAILED',
]);

export const fulfillmentSchema = z.object({
  carrier: z.string().trim().min(1).max(100),
  trackingNumber: z.string().trim().min(1).max(100),
  notes: z.string().trim().max(500).optional(),
}).strict();
export type FulfillmentInput = z.infer<typeof fulfillmentSchema>;

export const customerCancellationSchema = z.object({
  reason: z.string().trim().min(1, 'Enter a cancellation reason.').max(1000),
}).strict();
export const cancellationInfoSchema = z.object({
  eligible: z.boolean(),
  shipped: z.boolean(),
  requestId: z.string().uuid().nullable(),
  status: z.enum(['REQUESTED', 'APPROVED', 'REJECTED']).nullable(),
  reason: z.string().nullable(),
  refundStatus: z.enum(['PENDING', 'REVIEW', 'PARTIAL', 'SETTLED']).nullable(),
}).strict();
export type CancellationInfo = z.infer<typeof cancellationInfoSchema>;

export const cancellationDecisionSchema = z.object({
  requestId: z.string().uuid(),
  decision: z.enum(['APPROVE', 'REJECT']),
}).strict();
export type CancellationDecision = z.infer<typeof cancellationDecisionSchema>;

export const orderSchema = z.object({
  id: z.string().optional(),
  _id: z.string().optional(),
  orderNumber: z.string(),
  customerId: z.string().optional(),
  guestAccessToken: z.string().optional(),
  guestAccessTokenHash: z.string().optional(),
  guestAccessExpiresAt: z.string().optional(),
  customer: customerInfoSchema,
  shippingAddress: shippingAddressSchema,
  items: z.array(orderItemSchema).min(1),
  subtotal: moneyPaiseSchema,
  discount: moneyPaiseSchema.default(0),
  deliveryFee: moneyPaiseSchema.default(0),
  totalAmount: moneyPaiseSchema,
  status: orderStatusSchema.default('PENDING'),
  paymentMethod: paymentMethodSchema.default('RAZORPAY'),
  paymentStatus: paymentStatusSchema.default('PENDING'),
  cancellation: cancellationInfoSchema.optional(),
  courier: z.string().optional(),
  trackingNumber: z.string().optional(),
  requiresReview: z.boolean().optional(),
  paymentId: z.string().optional(),
  razorpayOrderId: z.string().optional(),
  razorpayPaymentId: z.string().optional(),
  razorpaySignature: z.string().optional(),
  utrNumber: z.string().optional(),
  paymentProofUrl: z.string().optional(),
  marketingConsent: z.boolean().optional(),
  marketingConsentAt: z.string().optional(),
  promoCode: z.string().optional(),
  notes: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type Order = z.infer<typeof orderSchema>;
export type IOrder = Order;

export const adminCancelOrderSchema = z.object({
  review: cancellationDecisionSchema.optional(),
  reason: z.string().trim().min(1, 'Enter a cancellation reason.').max(1000),
  password: z.string().min(1, 'Enter your administrator password.').max(256),
}).strict();
export type AdminCancelOrderInput = z.infer<typeof adminCancelOrderSchema>;

export const adminCancellationInventoryItemSchema = z.object({
  orderItemId: z.string().uuid(),
  productId: z.string().uuid().nullable(),
  serialNumber: z.string().nullable(),
  name: z.string(),
  quantity: z.number().int().positive(),
  size: z.string().nullable(),
  productStock: z.number().int().nonnegative().nullable(),
  variantKey: z.string().nullable(),
  variantLabel: z.string().nullable(),
  currentStock: z.number().int().nonnegative().nullable(),
  canRestore: z.boolean(),
}).strict();
export type AdminCancellationInventoryItem = z.infer<typeof adminCancellationInventoryItemSchema>;

export const adminCancellationInventoryReviewSchema = z.object({
  manualEligible: z.boolean(),
  reasonCode: z.string(),
  message: z.string(),
  items: z.array(adminCancellationInventoryItemSchema),
}).strict();
export type AdminCancellationInventoryReview = z.infer<typeof adminCancellationInventoryReviewSchema>;

export const adminCancellationReconciliationSchema = z.object({
  requestId: z.string().uuid().optional(),
  inventoryDecision: z.enum(['RESTORE_STOCK', 'NO_STOCK_CHANGE']),
  reason: z.string().trim().min(10, 'Enter a detailed inventory reconciliation reason.').max(1000),
  confirmed: z.literal(true),
  password: z.string().min(1, 'Enter your administrator password.').max(256),
}).strict();
export type AdminCancellationReconciliationInput = z.infer<typeof adminCancellationReconciliationSchema>;

export const adminCancellationOutcomeSchema = z.enum(['CANCELLED', 'REJECTED', 'RETURN_REVIEW', 'PAYMENT_REVIEW', 'INVENTORY_REVIEW']);
export type AdminCancellationOutcome = z.infer<typeof adminCancellationOutcomeSchema>;

export const createOrderPayloadSchema = z.object({
  customerId: z.string().optional(),
  ...checkoutDeliverySchema.shape,
  items: z.array(
    z.object({
      serialNumber: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
      variantId: z.string().trim().min(1).max(128).optional(),
      quantity: z.number().int().min(1).max(10),
      size: z.string().optional(),
    }).strict(),
  ).min(1, 'Order must contain at least one item').max(20),
  promoCode: z.string().trim().max(64).optional(),
  paymentMethod: paymentMethodSchema.default('RAZORPAY'),
  marketingConsent: z.boolean().optional(),
  notes: z.string().max(1000).optional(),
}).strict();
export type CreateOrderPayload = z.infer<typeof createOrderPayloadSchema>;

// Durable Razorpay Evidence Journal & Gateway Contracts (Batch 2.3B)
export const razorpayModeSchema = z.enum(['test', 'live']);
export type RazorpayMode = z.infer<typeof razorpayModeSchema>;

export const razorpayOrderNumberSchema = z.string().regex(/^ORD-[A-Z0-9-]{6,64}$/);
export const razorpayProviderOrderIdSchema = z.string().regex(/^order_[A-Za-z0-9_]+$/);
export const razorpayPaymentIdSchema = z.string().regex(/^pay_[A-Za-z0-9_]+$/);
export const razorpayRefundIdSchema = z.string().regex(/^rfnd_[A-Za-z0-9_]+$/);
export const razorpayCurrencySchema = z.string().regex(/^[A-Z]{3}$/);
export const razorpayObservationKeySchema = z.string().min(1).max(200).regex(/\S/);
export const razorpayEvidenceFingerprintHexSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const razorpayProviderOrderStatusSchema = z.enum(['created', 'attempted', 'paid']);
export type RazorpayProviderOrderStatus = z.infer<typeof razorpayProviderOrderStatusSchema>;

export const razorpayProviderPaymentStatusSchema = z.enum([
  'created',
  'authorized',
  'captured',
  'refunded',
  'failed',
]);
export type RazorpayProviderPaymentStatus = z.infer<typeof razorpayProviderPaymentStatusSchema>;

export const razorpayOrderObservationSourceSchema = z.enum([
  'CREATE_RESPONSE',
  'RECEIPT_RECONCILIATION',
  'ORDER_ID_RECONCILIATION',
]);
export type RazorpayOrderObservationSource = z.infer<typeof razorpayOrderObservationSourceSchema>;

export const razorpayPaymentObservationSourceSchema = z.enum([
  'CAPTURE_RECONCILIATION',
  'BROWSER_VERIFICATION',
  'SIGNED_WEBHOOK',
]);
export type RazorpayPaymentObservationSource = z.infer<typeof razorpayPaymentObservationSourceSchema>;

export const razorpayBindingOutcomeSchema = z.enum([
  'CREATED_UNBOUND',
  'BIND_FAILED',
  'BIND_AMBIGUOUS',
  'RECONCILED',
]);
export type RazorpayBindingOutcome = z.infer<typeof razorpayBindingOutcomeSchema>;

export const razorpayAssociationStateSchema = z.enum([
  'CLAIMED',
  'CONSISTENT_CLAIM',
  'CONFLICT',
  'UNRESOLVED',
]);
export type RazorpayAssociationState = z.infer<typeof razorpayAssociationStateSchema>;

export const razorpayReviewCaseStatusSchema = z.enum([
  'OPEN',
  'RESOLVED',
  'REJECTED',
  'MISSING_ASSOCIATION',
]);
export type RazorpayReviewCaseStatus = z.infer<typeof razorpayReviewCaseStatusSchema>;

export const razorpayProviderOrderSchema = z.object({
  id: razorpayProviderOrderIdSchema,
  amount: z.number().int().positive().safe(),
  currency: razorpayCurrencySchema,
  receipt: z.string().min(1).max(64),
  status: razorpayProviderOrderStatusSchema,
});
export type RazorpayProviderOrder = z.infer<typeof razorpayProviderOrderSchema>;

export const razorpayProviderPaymentSchema = z.object({
  id: razorpayPaymentIdSchema,
  order_id: razorpayProviderOrderIdSchema,
  amount: z.number().int().positive().safe(),
  currency: razorpayCurrencySchema,
  status: razorpayProviderPaymentStatusSchema,
  captured: z.boolean().optional(),
  notes: z.record(z.string()).optional(),
});
export type RazorpayProviderPayment = z.infer<typeof razorpayProviderPaymentSchema>;

const razorpayObservationFreshBaseSchema = z.object({
  recorded: z.literal(true),
  duplicate: z.literal(false),
  associationState: razorpayAssociationStateSchema,
  reviewRequired: z.boolean(),
  reviewRevision: z.number().int().nonnegative().nullable(),
  caseId: z.string().uuid().nullable(),
});

const razorpayObservationDuplicateBaseSchema = z.object({
  recorded: z.literal(false),
  duplicate: z.literal(true),
  observationState: razorpayAssociationStateSchema,
  associationState: razorpayAssociationStateSchema,
  currentAssociationMissing: z.boolean(),
  reviewRequired: z.boolean(),
  caseId: z.string().uuid().nullable(),
  reviewCaseId: z.string().uuid().nullable(),
  reviewRevision: z.number().int().nonnegative().nullable(),
  reviewCaseStatus: razorpayReviewCaseStatusSchema.nullable(),
});

export const razorpayOrderObservationResultSchema = z.union([
  razorpayObservationFreshBaseSchema.extend({
    evidenceId: z.string().uuid(),
  }).strict(),
  razorpayObservationDuplicateBaseSchema.extend({
    evidenceId: z.string().uuid(),
  }).strict(),
]);
export type RazorpayOrderObservationResult = z.infer<typeof razorpayOrderObservationResultSchema>;

export const razorpayPaymentObservationResultSchema = z.union([
  razorpayObservationFreshBaseSchema.extend({
    observationId: z.string().uuid(),
  }).strict(),
  razorpayObservationDuplicateBaseSchema.extend({
    observationId: z.string().uuid(),
  }).strict(),
]);
export type RazorpayPaymentObservationResult = z.infer<typeof razorpayPaymentObservationResultSchema>;

export const razorpayUnboundCaptureExceptionResultSchema = z.object({
  fresh: z.literal(false),
  duplicate: z.boolean(),
  requiresReview: z.literal(true),
  reconciliationRequired: z.literal(true),
  reason: z.literal('CAPTURE_IDENTITY_UNRESOLVED'),
}).strict();
export type RazorpayUnboundCaptureExceptionResult = z.infer<typeof razorpayUnboundCaptureExceptionResultSchema>;

export const razorpayGatewayDuplicateResultSchema = z.object({
  duplicate: z.literal(true),
}).strict();
export type RazorpayGatewayDuplicateResult = z.infer<typeof razorpayGatewayDuplicateResultSchema>;

export const razorpayGatewayRecordedResultSchema = z.object({
  recorded: z.literal(true),
}).strict();
export type RazorpayGatewayRecordedResult = z.infer<typeof razorpayGatewayRecordedResultSchema>;

export const razorpayGatewayRefundProcessedResultSchema = z.object({
  processed: z.literal(true),
}).strict();
export type RazorpayGatewayRefundProcessedResult = z.infer<typeof razorpayGatewayRefundProcessedResultSchema>;

export const razorpayCaptureOrderSnapshotSchema = z.object({
  order_number: z.string().min(1),
  customer_name: z.string().nullable().optional(),
  customer_email: z.string().nullable().optional(),
  customer_phone: z.string().nullable().optional(),
  shipping_address: z.record(z.unknown()).nullable().optional(),
  created_at: z.string().nullable().optional(),
  subtotal: moneyPaiseSchema.optional(),
  discount_amount: moneyPaiseSchema.optional(),
  shipping_amount: moneyPaiseSchema.optional(),
  total_amount: moneyPaiseSchema,
  status: orderStatusSchema,
  payment_status: paymentStatusSchema,
});
export type RazorpayCaptureOrderSnapshot = z.infer<typeof razorpayCaptureOrderSnapshotSchema>;

export const razorpayGatewayCaptureResultSchema = z.object({
  fresh: z.boolean(),
  requiresReview: z.boolean().optional(),
  order: razorpayCaptureOrderSnapshotSchema,
  items: z.array(z.record(z.unknown())).nullable().optional(),
}).strict();
export type RazorpayGatewayCaptureResult = z.infer<typeof razorpayGatewayCaptureResultSchema>;

export const razorpayGatewayRecordResultSchema = z.union([
  razorpayUnboundCaptureExceptionResultSchema,
  razorpayGatewayDuplicateResultSchema,
  razorpayGatewayRecordedResultSchema,
  razorpayGatewayRefundProcessedResultSchema,
  razorpayGatewayCaptureResultSchema,
]);
export type RazorpayGatewayRecordResult = z.infer<typeof razorpayGatewayRecordResultSchema>;

export const razorpayBindStatusSchema = z.enum([
  'BOUND',
  'BIND_FAILED',
  'BIND_AMBIGUOUS',
  'RETRY_EXHAUSTED',
]);
export type RazorpayBindStatus = z.infer<typeof razorpayBindStatusSchema>;

export const razorpayBindingResultSchema = z.object({
  bound: z.boolean(),
  status: razorpayBindStatusSchema,
  providerOrderId: razorpayProviderOrderIdSchema,
  errorCode: z.string().optional(),
}).strict();
export type RazorpayBindingResult = z.infer<typeof razorpayBindingResultSchema>;

export const razorpayVerificationOutcomeSchema = z.enum([
  'CLEAN_CAPTURED',
  'DUPLICATE_CAPTURED',
  'CAPTURED_UNDER_REVIEW',
  'UNRESOLVED_PAYMENT',
  'CONFLICTING_IDENTITY',
  'UNBOUND_CAPTURE_EXCEPTION',
]);
export type RazorpayVerificationOutcome = z.infer<typeof razorpayVerificationOutcomeSchema>;

export const razorpayReconciliationSummarySchema = z.object({
  reconciled: z.number().int().nonnegative(),
  review: z.number().int().nonnegative(),
  unbound: z.number().int().nonnegative(),
  conflicts: z.number().int().nonnegative(),
  multipleCaptures: z.number().int().nonnegative(),
  retryExhausted: z.number().int().nonnegative(),
}).strict();
export type RazorpayReconciliationSummary = z.infer<typeof razorpayReconciliationSummarySchema>;

// Batch 2.3D: CRM Razorpay Review & Owner Control Contracts
export const razorpayReviewResolutionCodeSchema = z.enum(['ACKNOWLEDGE', 'REJECT']);
export type RazorpayReviewResolutionCode = z.infer<typeof razorpayReviewResolutionCodeSchema>;

export const adminResolveRazorpayReviewSchema = z.object({
  decision: razorpayReviewResolutionCodeSchema,
  reason: z.string().trim().min(10, 'Provide a justification of at least 10 characters.').max(1000),
  reviewedRevision: z.number().int().min(1),
  idempotencyKey: z.string().trim().min(8).max(200).regex(/\S/),
  password: z.string().min(1, 'Enter your administrator password.').max(256),
}).strict();
export type AdminResolveRazorpayReviewInput = z.infer<typeof adminResolveRazorpayReviewSchema>;

export const adminClearRazorpayFulfillmentSchema = z.object({
  holdIds: z.array(z.string().uuid()).min(1, 'At least one active hold ID is required.'),
  reviewedRevision: z.number().int().min(1),
  reason: z.string().trim().min(10, 'Provide a justification of at least 10 characters.').max(1000),
  idempotencyKey: z.string().trim().min(8).max(200).regex(/\S/),
  password: z.string().min(1, 'Enter your administrator password.').max(256),
}).strict();
export type AdminClearRazorpayFulfillmentInput = z.infer<typeof adminClearRazorpayFulfillmentSchema>;

export const razorpayReviewCaseItemSchema = z.object({
  id: z.string().uuid(),
  mode: razorpayModeSchema,
  status: z.enum(['OPEN', 'RESOLVED', 'REJECTED']),
  revision: z.number().int().nonnegative(),
  openedAt: z.string(),
  resolvedAt: z.string().nullable(),
  resolvedBy: z.string().uuid().nullable(),
  resolutionCode: razorpayReviewResolutionCodeSchema.nullable(),
  resolutionReason: z.string().nullable(),
  events: z.array(z.object({
    id: z.string().uuid(),
    reason: z.string(),
    evidenceObservationId: z.string().uuid(),
    createdAt: z.string(),
  })),
});
export type RazorpayReviewCaseItem = z.infer<typeof razorpayReviewCaseItemSchema>;

export const razorpayHoldItemSchema = z.object({
  id: z.string().uuid(),
  mode: razorpayModeSchema,
  holdCategory: z.string(),
  sourceOperation: z.string(),
  originalReason: z.string(),
  openedAt: z.string(),
  latestEventType: z.string(),
  latestEventSeq: z.number().int().nonnegative(),
  active: z.boolean(),
});
export type RazorpayHoldItem = z.infer<typeof razorpayHoldItemSchema>;

export const razorpayEvidenceItemSchema = z.object({
  id: z.string().uuid(),
  source: z.string(),
  observationKind: z.string(),
  bindingOutcome: z.string().nullable(),
  observedProviderOrderId: z.string().nullable(),
  observedPaymentId: z.string().nullable(),
  observedPaymentOrderId: z.string().nullable(),
  observedAmountPaise: z.number().int().positive().nullable(),
  observedCurrency: z.string().nullable(),
  observedProviderStatus: z.string().nullable(),
  observedCaptured: z.boolean().nullable(),
  associationState: razorpayAssociationStateSchema,
  associationReason: z.string().nullable(),
  observedAt: z.string(),
});
export type RazorpayEvidenceItem = z.infer<typeof razorpayEvidenceItemSchema>;

export const razorpayCaptureExceptionItemSchema = z.object({
  id: z.string().uuid(),
  providerOrderId: z.string(),
  paymentId: z.string(),
  eventId: z.string().nullable(),
  eventType: z.string(),
  claimedNumber: z.string().nullable(),
  amountPaise: z.number().int().positive(),
  receivedAt: z.string(),
});
export type RazorpayCaptureExceptionItem = z.infer<typeof razorpayCaptureExceptionItemSchema>;

export const razorpayReviewSnapshotSchema = z.object({
  orderId: z.string().uuid(),
  orderNumber: z.string(),
  paymentMethod: z.string(),
  razorpayMode: razorpayModeSchema.nullable(),
  orderStatus: z.string(),
  paymentStatus: z.string(),
  totalAmountPaise: moneyPaiseSchema,
  amountPaidPaise: moneyPaiseSchema,
  razorpayOrderId: z.string().nullable(),
  razorpayPaymentId: z.string().nullable(),
  gatewayReviewReason: z.string().nullable(),
  isPaymentUnresolved: z.boolean(),
  isReservationHeld: z.boolean(),
  reservationHeldReason: z.string().nullable(),
  openReviewCaseCount: z.number().int().nonnegative(),
  activeHoldCount: z.number().int().nonnegative(),
  activeHoldIds: z.array(z.string().uuid()),
  holdRevision: z.number().int().nonnegative(),
  hasActiveHold: z.boolean(),
  hasOpenJournalReview: z.boolean(),
  hasBlockingAssociation: z.boolean(),
  hasCaptureException: z.boolean(),
  fulfillmentBlocked: z.boolean(),
  manualReconciliationRequired: z.boolean(),
  eligibleForFulfillmentClearance: z.boolean(),
  reviewCases: z.array(razorpayReviewCaseItemSchema),
  holds: z.array(razorpayHoldItemSchema),
  observations: z.array(razorpayEvidenceItemSchema),
  associations: z.array(z.object({
    id: z.string().uuid(),
    associationState: razorpayAssociationStateSchema,
    source: z.string(),
    createdAt: z.string(),
    consistentAt: z.string().nullable(),
  })),
  captureExceptions: z.array(razorpayCaptureExceptionItemSchema),
});
export type RazorpayReviewSnapshot = z.infer<typeof razorpayReviewSnapshotSchema>;

export const razorpayStatusCheckOutcomeSchema = z.enum([
  'CAPTURE_RECORDED',
  'ORDER_STILL_PAYABLE',
  'AWAITING_CAPTURE',
  'NO_PROVIDER_ORDER_FOUND',
  'CONFLICT_REQUIRES_REVIEW',
  'PROVIDER_LOOKUP_FAILED',
  'NOT_APPLICABLE',
]);
export type RazorpayStatusCheckOutcome = z.infer<typeof razorpayStatusCheckOutcomeSchema>;

export const razorpayStatusCheckResultSchema = z.object({
  outcome: razorpayStatusCheckOutcomeSchema,
  lookupMode: z.enum(['ORDER_ID_RECONCILIATION', 'RECEIPT_RECONCILIATION', 'NONE']),
  providerOrderId: z.string().nullable(),
  providerOrderStatus: z.string().nullable(),
  paymentCount: z.number().int().nonnegative(),
  capturedPaymentId: z.string().nullable(),
  authorizedCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  mismatchedCount: z.number().int().nonnegative(),
  reservationRetained: z.boolean(),
  safeToCancel: z.boolean(),
  recommendedAction: z.string(),
  explanation: z.string(),
  snapshot: razorpayReviewSnapshotSchema.nullable(),
});
export type RazorpayStatusCheckResult = z.infer<typeof razorpayStatusCheckResultSchema>;
