import { apiClient, ApiClientError } from '@/services/apiClient';
import {
  cancellationInfoSchema,
  customerCancellationSchema,
  type CancellationInfo,
  checkoutDeliverySchema,
  razorpayAvailabilitySchema,
  type OrderStatus,
  type RazorpayAvailability,
  type RazorpayVerificationOutcome,
} from '@circleup/shared';

export const ORDERS_STORAGE_KEY = 'circleup_customer_orders_v1';
type HistoryOrder = Pick<OrderRecord, 'paymentStatus' | 'status' | 'requiresReview' | 'cancellation'>;

export function isPurchase(order: HistoryOrder): boolean {
  return order.paymentStatus === 'PAID' && !order.requiresReview
    && ['CONFIRMED', 'PACKED', 'SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'RETURN_REQUESTED'].includes(order.status);
}

export function orderHistoryLabel(order: HistoryOrder): string {
  if (order.status === 'REFUNDED' && order.cancellation?.refundStatus !== 'SETTLED') return 'Refund under review';
  if (['CANCELLED', 'REFUNDED', 'RETURNED'].includes(order.status)) return order.status;
  if (order.requiresReview) return 'Payment under review';
  return isPurchase(order) ? 'Payment confirmed' : 'Payment pending';
}

export function getOrderAmountLabel(paymentStatus: 'PENDING' | 'PAID', paymentMethod?: string): string {
  if (paymentStatus === 'PAID') return 'Total Paid';
  return paymentMethod === 'CASH_ON_DELIVERY' ? 'Due on Delivery' : 'Total Payable';
}

export function getCheckoutPaymentLabel(
  paymentMethod: string,
  paymentStatus: 'PENDING' | 'PAID',
  options?: { requiresReview?: boolean },
): string {
  const methodLabel = paymentMethod === 'CASH_ON_DELIVERY'
    ? 'Cash on delivery'
    : paymentMethod === 'WHATSAPP_UPI'
      ? 'WhatsApp / UPI'
      : paymentMethod === 'RAZORPAY' || paymentMethod === 'ONLINE_UPI'
        ? 'Razorpay online payment'
        : 'Payment';
  if (paymentStatus === 'PAID' && options?.requiresReview) {
    return `${methodLabel} · Payment received and awaiting verification`;
  }
  return paymentStatus === 'PAID'
    ? `${methodLabel} · Payment received and verified`
    : paymentMethod === 'CASH_ON_DELIVERY'
      ? `${methodLabel} · Payment due on delivery`
      : paymentMethod === 'WHATSAPP_UPI'
        ? `${methodLabel} · Payment pending verification`
        : `${methodLabel} · Payment pending`;
}

export function getCheckoutErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) {
    switch (error.code) {
      case 'PAYMENT_METHOD_DISALLOWED':
        return 'Cash on Delivery is no longer available. Please complete checkout securely with Razorpay.';
      case 'PAYMENT_PROVIDER_UNAVAILABLE':
        return 'Razorpay online payment is temporarily unavailable. If debited, do not pay again.';
      case 'PAYMENT_METHOD_UNAVAILABLE':
        return 'The selected payment method is unavailable. Please try again with Razorpay.';
      case 'PAYMENT_SIGNATURE_INVALID':
        return 'Payment verification failed. If your account was debited, please contact customer support with your payment reference.';
      case 'CHECKOUT_IN_PROGRESS':
        return 'Your payment is being verified. Please do not pay again — refresh your order status shortly.';
      case 'PAYMENT_RECONCILIATION_RETRY_REQUIRED':
        return 'Payment verification is temporarily busy. Please wait a moment and refresh your order status. Do not pay again.';
      case 'CAPTURE_IDENTITY_UNRESOLVED':
      case 'CONFLICTING_IDENTITY':
      case 'UNBOUND_CAPTURE_EXCEPTION':
      case 'CAPTURED_UNDER_REVIEW':
        return 'Your payment reference was received and is awaiting manual verification. Please do not pay again.';
      case 'UNRESOLVED_PAYMENT':
      case 'PAYMENT_VALIDATION_FAILED':
        return 'Payment could not be confirmed yet. If debited, please do not pay again and contact CircleUp with your order number.';
      default:
        break;
    }
  }
  return error instanceof Error && !/SQLSTATE|relation |constraint |pg_|40001|42501|22023|P0001/i.test(error.message)
    ? error.message
    : 'We could not confirm your order status right now. Please check your orders before trying again.';
}

export interface OrderItemRecord {
  name: string;
  size: string;
  color: string;
  image: string;
  price: number;
  qty: number;
  serialNumber?: string;
}

export interface OrderRecord {
  id: string;
  orderNumber: string;
  date: string;
  courier: string;
  trackingNumber: string;
  status: OrderStatus | 'IN_TRANSIT';
  shippingAddress: string;
  totalAmount: number; // in paise
  subtotal: number;
  discount: number;
  shippingFee: number;
  items: OrderItemRecord[];
  customerId?: string;
  customerEmail: string;
  customerName: string;
  customerPhone?: string;
  paymentMethod: string;
  paymentStatus: 'PENDING' | 'PAID';
  verificationOutcome?: RazorpayVerificationOutcome;
  cancellation?: CancellationInfo;
  requiresReview?: boolean;
  razorpayOrderId?: string | null;
  guestAccessToken?: string;
  razorpay?: {
    orderId?: string;
    keyId?: string;
    amount?: number;
    currency?: string;
  };
  createdAt: string;
}

export interface PurchaseRecord {
  id: string;
  title: string;
  category: string;
  condition: string;
  acquiredDate: string;
  orderId: string;
  price: number;
  image: string;
  tag: string;
}

export interface CreateOrderInput {
  customer: {
    name: string;
    email: string;
    phone: string;
  };
  shippingAddress: {
    addressLine: string;
    city: string;
    state: string;
    postalCode: string;
  };
  items: Array<{
    serialNumber: string;
    variantId?: string;
    name: string;
    price: number;
    quantity: number;
    size?: string;
    image?: string;
    color?: string;
  }>;
  subtotal: number;
  discount: number;
  shippingFee: number;
  totalAmount: number;
  paymentMethod: string;
  promoCode?: string;
  notes?: string;
  customerId?: string;
  marketingConsent?: boolean;
}

interface BackendOrderResponse {
  orderNumber?: string;
  subtotal?: number;
  discount?: number;
  deliveryFee?: number;
  totalAmount?: number;
  guestAccessToken?: string;
  status?: OrderStatus | 'IN_TRANSIT';
  createdAt?: string;
  customerId?: string;
  customer?: { name?: string; email?: string; phone?: string };
  shippingAddress?: { addressLine?: string; city?: string; state?: string; postalCode?: string };
  paymentMethod?: string;
  paymentStatus?: 'PENDING' | 'PAID';
  trackingNumber?: string;
  courier?: string;
  cancellation?: CancellationInfo;
  requiresReview?: boolean;
  razorpayOrderId?: string | null;
  razorpay?: {
    orderId?: string;
    keyId?: string;
    amount?: number;
    currency?: string;
  };
  items?: Array<{ serialNumber?: string; name?: string; price?: number; quantity?: number; size?: string; image?: string }>;
}

function formatDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

const storageKey = 'circleup_checkout_idempotency_v1';

// Session data can recover a checkout reference, but never proves a payment.
export function pendingCheckout(customerId: string | undefined, items: CreateOrderInput['items']) {
  try {
    const attempt = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    if (!attempt?.orderNumber || typeof attempt.orderNumber !== 'string' || !/^ORD-[A-Z0-9-]+$/.test(attempt.orderNumber)) return;
    const payload = JSON.parse(attempt.fingerprint);
    if (payload.customerId !== customerId || payload.paymentMethod !== 'RAZORPAY'
      || JSON.stringify(payload.items) !== JSON.stringify(items.map(({ serialNumber, variantId, quantity, size }) =>
        ({ serialNumber, variantId, quantity, size })))) return;
    const delivery = checkoutDeliverySchema.parse({ customer: payload.customer, shippingAddress: payload.shippingAddress });
    return {
      orderNumber: String(attempt.orderNumber),
      guestAccessToken: typeof attempt.guestAccessToken === 'string' ? attempt.guestAccessToken : undefined,
      notes: String(payload.notes ?? ''),
      ...delivery,
    };
  } catch {
    return;
  }
}

export function forgetCheckout(orderNumber: string) {
  if (JSON.parse(sessionStorage.getItem(storageKey) || 'null')?.orderNumber === orderNumber) {
    sessionStorage.removeItem(storageKey);
  }
}

export const orderService = {
  async requestCancellation(orderNumber: string, reason: string): Promise<CancellationInfo> {
    const payload = customerCancellationSchema.parse({ reason });
    const result = await apiClient.post<{ data: unknown }>(
      '/orders/' + encodeURIComponent(orderNumber) + '/cancellation', payload,
    );
    return cancellationInfoSchema.parse(result.data.data);
  },

  async getRazorpayAvailability(signal?: AbortSignal): Promise<RazorpayAvailability> {
    const response = await apiClient.get<{ data: RazorpayAvailability }>('/payments/razorpay/availability', { signal });
    return razorpayAvailabilitySchema.parse(response.data.data);
  },

  /**
   * Creates an order through the authoritative Express backend gateway.
   * Server validates inventory, unit prices, discounts, and computes official totals.
   */
  async createOrder(input: CreateOrderInput): Promise<OrderRecord> {
    // Call authoritative Express backend to place the order
    const payload = {
      customerId: input.customerId,
      customer: input.customer,
      shippingAddress: input.shippingAddress,
      items: input.items.map((it) => ({
        serialNumber: it.serialNumber,
        variantId: it.variantId,
        quantity: it.quantity,
        size: it.size,
      })),
      promoCode: input.promoCode || '',
      paymentMethod: input.paymentMethod,
      notes: input.notes,
    };

    const fingerprint = JSON.stringify(payload);
    let attempt: { fingerprint: string; key: string } | undefined;
    try { attempt = JSON.parse(sessionStorage.getItem(storageKey) || 'null') as typeof attempt; } catch { attempt = undefined; }
    if (!attempt || attempt.fingerprint !== fingerprint) {
      const key = typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
      attempt = { fingerprint, key };
      sessionStorage.setItem(storageKey, JSON.stringify(attempt));
    }
    const res = await apiClient.post<{ data: BackendOrderResponse }>('/orders', payload, {
      headers: { 'Idempotency-Key': attempt.key },
    }).catch((error: unknown) => {
      if (error instanceof ApiClientError && error.code === 'PROVIDER_CREATION_DENIED') {
        sessionStorage.removeItem(storageKey);
      }
      throw error;
    });
    const serverOrder = res.data?.data;
    if (
      !serverOrder?.orderNumber ||
      typeof serverOrder.subtotal !== 'number' ||
      typeof serverOrder.discount !== 'number' ||
      typeof serverOrder.deliveryFee !== 'number' ||
      typeof serverOrder.totalAmount !== 'number' ||
      !Array.isArray(serverOrder.items) ||
      serverOrder.items.length === 0
    ) {
      throw new Error('The server did not return a persisted order confirmation. Please check your orders before trying again.');
    }

    const now = serverOrder.createdAt ? new Date(serverOrder.createdAt) : new Date();
    const fullAddress = `${input.shippingAddress.addressLine}, ${input.shippingAddress.city}, ${input.shippingAddress.state} ${input.shippingAddress.postalCode}`;

    const guestAccessToken = serverOrder?.guestAccessToken;
    if (serverOrder.razorpay) {
      sessionStorage.setItem(storageKey, JSON.stringify({ ...attempt, orderNumber: serverOrder.orderNumber, guestAccessToken }));
    } else {
      sessionStorage.removeItem(storageKey);
    }

    const orderRecord: OrderRecord = {
      id: serverOrder.orderNumber,
      orderNumber: serverOrder.orderNumber,
      date: formatDate(now),
      courier: '',
      trackingNumber: '',
      status: (serverOrder.status as OrderStatus) || 'PENDING',
      shippingAddress: fullAddress,
      totalAmount: serverOrder.totalAmount,
      subtotal: serverOrder.subtotal,
      discount: serverOrder.discount,
      shippingFee: serverOrder.deliveryFee,
      items: serverOrder.items.map((it) => ({
        name: it.name || '',
        size: it.size || 'Free Size',
        color: 'Curated Wash',
        image: it.image || '',
        price: it.price || 0,
        qty: it.quantity || 0,
        serialNumber: it.serialNumber,
      })),
      customerId: serverOrder.customerId,
      customerEmail: serverOrder.customer?.email?.toLowerCase().trim() || input.customer.email.toLowerCase().trim(),
      customerName: serverOrder.customer?.name?.trim() || input.customer.name.trim(),
      customerPhone: serverOrder.customer?.phone?.trim() || input.customer.phone.trim(),
      paymentMethod: serverOrder.paymentMethod || input.paymentMethod,
      paymentStatus: serverOrder.paymentStatus === 'PAID' ? 'PAID' : 'PENDING',
      guestAccessToken,
      razorpay: serverOrder.razorpay,
      createdAt: serverOrder.createdAt || now.toISOString(),
    };

    // Notify listening UI components
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('circleup_orders_updated', { detail: orderRecord }));
    }

    return orderRecord;
  },

  /**
   * Confirms payment signature with backend and updates order to PAID & CONFIRMED.
   */
  async verifyRazorpayPayment(input: {
    orderNumber: string;
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
    guestAccessToken?: string;
  }): Promise<OrderRecord> {
    const headers: Record<string, string> = {};
    if (input.guestAccessToken) {
      headers['x-guest-order-token'] = input.guestAccessToken;
    }

    const res = await apiClient.post<{
      data: {
        order: BackendOrderResponse & Record<string, unknown>;
        items: Array<Record<string, unknown>>;
        paymentStatus: 'PAID';
        status: OrderStatus;
        outcome?: RazorpayVerificationOutcome;
        requiresReview?: boolean;
  razorpayOrderId?: string | null;
      };
    }>(
      '/payments/razorpay/verify',
      {
        orderNumber: input.orderNumber,
        razorpay_order_id: input.razorpay_order_id,
        razorpay_payment_id: input.razorpay_payment_id,
        razorpay_signature: input.razorpay_signature,
      },
      { headers },
    );

    const data = res.data?.data;
    if (data?.paymentStatus !== 'PAID' || !data.order || !Array.isArray(data.items)
      || (data.order.order_number ?? data.order.orderNumber) !== input.orderNumber) {
      throw new Error('Payment confirmation is still pending.');
    }
    const requiresReview = Boolean(
      data.requiresReview
      || data.outcome === 'CAPTURED_UNDER_REVIEW'
      || data.outcome === 'CONFLICTING_IDENTITY'
      || data.outcome === 'UNBOUND_CAPTURE_EXCEPTION',
    );
    if (!requiresReview && (data.order.status !== 'CONFIRMED' || (data.order.payment_status ?? data.order.paymentStatus) !== 'PAID')) {
      throw new Error('Payment confirmation is still pending. If debited, do not pay again.');
    }
    if (!requiresReview) forgetCheckout(input.orderNumber);
    const rawOrder = data.order;
    const now = new Date();
    const customer = (rawOrder.customer || {}) as { name?: string; email?: string; phone?: string };

    const record: OrderRecord = {
      id: String(rawOrder.orderNumber || rawOrder.order_number || input.orderNumber),
      orderNumber: String(rawOrder.orderNumber || rawOrder.order_number || input.orderNumber),
      date: formatDate(rawOrder.createdAt ? new Date(rawOrder.createdAt) : now),
      courier: '',
      trackingNumber: '',
      status: (rawOrder.status as OrderStatus) || 'PENDING',
      shippingAddress: typeof rawOrder.shippingAddress === 'string'
        ? rawOrder.shippingAddress
        : typeof rawOrder.shipping_address === 'object' && rawOrder.shipping_address
          ? `${(rawOrder.shipping_address as Record<string, unknown>).addressLine || ''}, ${(rawOrder.shipping_address as Record<string, unknown>).city || ''}`
          : '',
      totalAmount: Number(rawOrder.totalAmount || rawOrder.total_amount || 0),
      subtotal: Number(rawOrder.subtotal || 0),
      discount: Number(rawOrder.discount || rawOrder.discount_amount || 0),
      shippingFee: Number(rawOrder.deliveryFee || rawOrder.shipping_amount || 0),
      items: (data?.items || []).map((it) => ({
        name: String(it.name || 'Curated Find'),
        size: String(it.size || 'One Size'),
        color: 'Curated Wash',
        image: String(it.image || it.image_url || ''),
        price: Number(it.price || 0),
        qty: Number(it.quantity || 1),
        serialNumber: String(it.serialNumber || it.serial_number || ''),
      })),
      customerId: rawOrder.customerId ? String(rawOrder.customerId) : undefined,
      customerEmail: String(customer.email || rawOrder.customer_email || ''),
      customerName: String(customer.name || rawOrder.customer_name || 'Customer'),
      customerPhone: String(customer.phone || rawOrder.customer_phone || ''),
      paymentMethod: 'RAZORPAY',
      paymentStatus: 'PAID',
      verificationOutcome: data.outcome,
      requiresReview,
      guestAccessToken: input.guestAccessToken,
      createdAt: String(rawOrder.createdAt || rawOrder.created_at || now.toISOString()),
    };

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('circleup_orders_updated', { detail: record }));
    }

    return record;
  },

  /**
   * Acknowledges dismissal without releasing a reservation.
   */
  async cancelPendingReservation(input: {
    orderNumber: string;
    reason?: string;
    guestAccessToken?: string;
  }): Promise<boolean> {
    const headers: Record<string, string> = {};
    if (input.guestAccessToken) {
      headers['x-guest-order-token'] = input.guestAccessToken;
    }

    const res = await apiClient.post<{ data: { cancelled: boolean } }>(
      '/payments/razorpay/cancel',
      {
        orderNumber: input.orderNumber,
        reason: input.reason || 'Checkout modal dismissed',
      },
      { headers },
    );

    return Boolean(res.data?.data?.cancelled);
  },

  /**
   * Retrieves orders through the authenticated Express API. Supabase remains the
   * only persistence source; the browser never queries or substitutes order rows.
   */
  async resumeOrderPayment(orderNumber: string): Promise<{
    orderNumber: string;
    totalAmount: number;
    razorpay: { orderId: string; keyId: string; amount: number; currency: 'INR' };
  }> {
    const res = await apiClient.post<{
      data: {
        orderNumber: string;
        totalAmount: number;
        razorpay: { orderId: string; keyId: string; amount: number; currency: 'INR' };
      };
    }>(`/orders/${encodeURIComponent(orderNumber)}/resume-payment`, {});
    if (!res.data?.data?.razorpay?.orderId) {
      throw new Error('This order cannot be resumed right now. If debited, do not pay again.');
    }
    return res.data.data;
  },

  async getOrders(customerId?: string, _customerEmail?: string): Promise<OrderRecord[]> {
    if (!customerId) return [];
    const res = await apiClient.get<{ data: BackendOrderResponse[] }>('/orders/my-orders');
    if (!Array.isArray(res.data?.data)) {
      throw new Error('The server did not return customer orders. Please try again.');
    }
    return res.data.data.map((row) => {
      const createdAt = new Date(row.createdAt || Date.now());
      const address = row.shippingAddress
        ? `${row.shippingAddress.addressLine || ''}, ${row.shippingAddress.city || ''}, ${row.shippingAddress.state || ''} ${row.shippingAddress.postalCode || ''}`.trim()
        : 'Delivery Address on File';
      return {
        id: row.orderNumber || '',
        orderNumber: row.orderNumber || '',
        date: formatDate(createdAt),
        cancellation: row.cancellation,
        requiresReview: row.requiresReview,
        razorpayOrderId: row.razorpayOrderId ?? null,
        courier: row.courier || '',
        trackingNumber: row.trackingNumber || '',
        status: (row.status as OrderStatus) || 'PENDING',
        shippingAddress: address,
        totalAmount: Number(row.totalAmount || 0),
        subtotal: Number(row.subtotal || 0),
        discount: Number(row.discount || 0),
        shippingFee: Number(row.deliveryFee || 0),
        customerId: row.customerId,
        customerEmail: row.customer?.email || '',
        customerName: row.customer?.name || '',
        customerPhone: row.customer?.phone || '',
        paymentMethod: row.paymentMethod || 'WHATSAPP_UPI',
        paymentStatus: row.paymentStatus === 'PAID' ? 'PAID' : 'PENDING',
        createdAt: row.createdAt || createdAt.toISOString(),
        items: (row.items || []).map((item) => ({
          name: item.name || 'Thrift Find',
          size: item.size || 'Free Size',
          color: 'Curated Wash',
          image: item.image || '',
          price: Number(item.price || 0),
          qty: Number(item.quantity || 1),
          serialNumber: item.serialNumber,
        })),
      };
    });
  },

  /**
   * Derives acquired wardrobe pieces from confirmed/delivered orders.
   */
  getPurchases(orders: OrderRecord[]): PurchaseRecord[] {
    const list: PurchaseRecord[] = [];
    orders.forEach((ord) => {
      if (!isPurchase(ord)) return;
      ord.items.forEach((item, idx) => {
        list.push({
          id: `pur-${ord.id}-${idx}`,
          title: item.name,
          category: 'Curated Archival',
          condition: 'Authentic Verified Find',
          acquiredDate: ord.date,
          orderId: ord.id,
          price: item.price,
          image: item.image,
          tag: item.size || 'Archival Find',
        });
      });
    });
    return list;
  },

  /**
   * Tracks an order using secure header authentication (for guest or customer).
   * Never passes guest tokens in URL query strings.
   */
  async trackOrderByNumber(orderNumber: string, guestToken?: string): Promise<OrderRecord> {
    const headers: Record<string, string> = {};
    if (guestToken) {
      headers['x-guest-order-token'] = guestToken;
    }
    const res = await apiClient.get<{ data: BackendOrderResponse }>(`/orders/${orderNumber}`, { headers });
    const row = res.data.data;
    const createdAt = new Date(row.createdAt || Date.now());
    const address = row.shippingAddress
      ? `${row.shippingAddress.addressLine || ''}, ${row.shippingAddress.city || ''}, ${row.shippingAddress.state || ''} ${row.shippingAddress.postalCode || ''}`.trim()
      : 'Delivery Address on File';

    return {
      id: row.orderNumber || '',
      orderNumber: row.orderNumber || '',
      date: formatDate(createdAt),
      cancellation: row.cancellation,
      requiresReview: row.requiresReview,
      courier: row.courier || '',
      trackingNumber: row.trackingNumber || '',
      status: (row.status as OrderStatus) || 'PENDING',
      shippingAddress: address,
      totalAmount: Number(row.totalAmount || 0),
      subtotal: Number(row.subtotal || 0),
      discount: Number(row.discount || 0),
      shippingFee: Number(row.deliveryFee || 0),
      customerId: row.customerId,
      customerEmail: row.customer?.email || '',
      customerName: row.customer?.name || '',
      customerPhone: row.customer?.phone || '',
      paymentMethod: row.paymentMethod || 'WHATSAPP_UPI',
      paymentStatus: row.paymentStatus === 'PAID' ? 'PAID' : 'PENDING',
      guestAccessToken: guestToken,
      createdAt: row.createdAt || new Date().toISOString(),
      items: (row.items || []).map((it) => ({
        name: it.name || 'Thrift Find',
        size: it.size || 'Free Size',
        color: 'Curated Wash',
        image: it.image || '',
        price: Number(it.price || 0),
        qty: Number(it.quantity || 1),
        serialNumber: it.serialNumber,
      })),
    };
  },
};
