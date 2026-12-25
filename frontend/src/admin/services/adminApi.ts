import type { FulfillmentInput } from '@circleup/shared';
import axios, { type AxiosInstance } from 'axios';
import { normalizeApiError } from '@/services/apiClient';
import { clearStorefrontCache } from '@/services/storefrontApi';
import type {
  AdminUser,
  AdminCatalogProduct,
  AdminInquiry,
  AdminInquiryUpdate,
  AdminCancelOrderInput,
  AdminCancellationOutcome,
  AdminCancellationInventoryReview,
  AdminCancellationReconciliationInput,
  AdminRentalBooking,
  RentalBookingStatus,
  PaginationMeta,
  Coupon,
  Customer,
  Order,
  Product,
  ProductImage,
  ProductListQuery,
  SiteSettings,
  SiteSettingsUpdate,
  AdminEventInput,
  StoreEvent,
} from '@circleup/shared';

export interface AdminFinancialOrder {
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  paymentStatus: string;
  paymentMethod: string;
  orderValuePaise: number;
  confirmedPaymentPaise: number;
  outstandingAmountPaise: number;
  unresolvedPaymentPaise: number;
  refundObligationPaise: number;
  settledRefundPaise: number;
  netCollectedPaise: number;
  manualReconciliationRequired: boolean;
  customerName: string;
  customerEmail: string;
  payments: Array<{
    id: string;
    paymentId: string;
    paymentMethod: string;
    amountPaise: number;
    status: string;
    evidenceClass: string;
    isUnresolved: boolean;
    capturedAt: string | null;
    verifiedAt: string | null;
    evidence: Record<string, unknown> | null;
    createdAt: string;
  }>;
  refunds: Array<{
    id: string;
    amountPaise: number;
    reason: string;
    status: string;
    requestedBy: string | null;
    requestedAt: string | null;
    approvedBy: string | null;
    approvalReason: string | null;
    rejectedBy: string | null;
    rejectionReason: string | null;
    settledBy: string | null;
    settlementReference: string | null;
    settlementReason: string | null;
    settlementEvidence: Record<string, unknown> | null;
    settledAt: string | null;
    sourceReturnId: string | null;
    createdAt: string;
  }>;
  returns: Array<{
    id: string;
    inspectionStatus: string;
    createdAt: string;
    eligibleAmountPaise: number;
  }>;
}

const CSRF_TOKEN_KEY = 'circleup_admin_csrf_token';
const SETTINGS_OVERRIDES_KEY = 'circleup_site_settings_override';

function refreshCatalogAfterWrite() {
  clearStorefrontCache();
}

const inFlightProductUpdates = new Map<string, Promise<Product>>();
const inFlightStatusUpdates = new Map<string, Promise<Product>>();

let currentCsrfToken = typeof window !== 'undefined' ? (localStorage.getItem(CSRF_TOKEN_KEY) || '') : '';

export function setAdminCsrfToken(token: string) {
  currentCsrfToken = token;
  if (typeof window !== 'undefined') {
    if (token) localStorage.setItem(CSRF_TOKEN_KEY, token);
    else localStorage.removeItem(CSRF_TOKEN_KEY);
  }
}

export function getAdminCsrfToken(): string {
  if (!currentCsrfToken && typeof window !== 'undefined') {
    currentCsrfToken = localStorage.getItem(CSRF_TOKEN_KEY) || '';
  }
  return currentCsrfToken;
}

export const adminClient: AxiosInstance = axios.create({
  baseURL: '/api/admin',
  timeout: 20000,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
    'X-Requested-With': 'CircleUpAdmin',
  },
});

adminClient.interceptors.request.use((config) => {
  const csrf = getAdminCsrfToken();
  if (csrf && config.headers && !['get', 'head', 'options'].includes(config.method?.toLowerCase() || '')) {
    config.headers['X-CSRF-Token'] = csrf;
  }
  // When transmitting FormData, remove default Content-Type so Axios/browser sets boundary automatically
  if (config.data instanceof FormData && config.headers) {
    if (typeof config.headers.delete === 'function') {
      config.headers.delete('Content-Type');
      config.headers.delete('content-type');
    } else {
      delete config.headers['Content-Type'];
      delete config.headers['content-type'];
    }
  }
  return config;
});

adminClient.interceptors.response.use(
  (response) => {
    const url = String(response?.config?.url || '');
    if (!url.includes('/auth/logout') && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('circleup:admin-session-activity'));
    }
    return response;
  },
  (error) => {
    const status = error?.response?.status;
    const url = String(error?.config?.url || '');
    if (status === 401 && !url.includes('/auth/')) {
      setAdminCsrfToken('');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('circleup:admin-session-expired'));
      }
    }
    return Promise.reject(error);
  },
);

export interface AdminProductFormValues {
  name: string;
  slug?: string;
  serialNumber?: string;
  categoryCode?: string;
  sizeCategory?: string;
  measurementsData?: Record<string, string>;
  measurements?: string | null;
  description: string;
  price: number;
  originalPrice?: number;
  compareAtPrice?: number;
  stock: number;
  category: string;
  categories?: string[];
  categoryLabel?: string;
  subcategory?: string;
  productType?: string;
  condition?: string;
  makerNote?: string;
  gender?: string;
  badge?: string;
  sku?: string;
  seoTitle?: string;
  seoDescription?: string;
  tags?: string[];
  featured?: boolean;
  chestPick?: boolean;
  isNewArrival?: boolean;
  status:
    | 'AVAILABLE'
    | 'SOLD'
    | 'BOOKED'
    | 'MISSING'
    | 'NEED_ATTENTION'
    | 'EXCHANGE_BARTER'
    | 'RENT'
    | 'DRAFT'
    | 'PUBLISHED'
    | 'ARCHIVED'
    | 'SOLD_OUT'
    | string;
  images: string[];
  imageDetails?: ProductImage[];
  sizes: string[];
  variants?: Array<{
    id: string;
    label: string;
    size: string;
    stock: number;
    priceOverride?: number;
    measurements?: Record<string, string>;
  }>;
}

export interface OverviewMetricsData {
  liveProductsCount: number;
  lowStockCount: number;
  activeOrdersCount: number;
  totalRevenuePaise: number;
  totalOrdersCount: number;
}

export interface OverviewResponse {
  metrics: OverviewMetricsData;
  recentOrders: Order[];
}

export interface MediaUploadResult {
  original: string;
  w400: string;
  w800: string;
  w1600: string;
  hash: string;
}

export const adminApi = {
  // === AUTH ===
  async login(credentials: { email: string; password: string }) {
    try {
      const res = await adminClient.post<{
        data: {
          user: AdminUser;
          csrfToken: string;
          session?: { expiresAt: number; idleTimeoutMs: number; idleExpiresAt: number };
        };
      }>('/auth/login', credentials);
      if (res.data.data.csrfToken) {
        setAdminCsrfToken(res.data.data.csrfToken);
      }
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async logout() {
    try {
      await adminClient.post('/auth/logout');
    } catch {
      throw normalizeApiError(new Error('Unable to revoke the admin session.'));
    } finally {
      setAdminCsrfToken('');
    }
    return { success: true };
  },

  async getMe() {
    try {
      const res = await adminClient.get<{
        data: {
          user: AdminUser;
          csrfToken: string;
          session?: { expiresAt: number; idleTimeoutMs: number; idleExpiresAt: number };
        };
      }>('/auth/me');
      if (res.data.data.csrfToken) {
        setAdminCsrfToken(res.data.data.csrfToken);
      }
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async changePassword(passwords: { currentPassword: string; newPassword: string }) {
    try {
      const res = await adminClient.post('/auth/change-password', passwords);
      return res.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async getAdminUsers() {
    try {
      const res = await adminClient.get<{ data: AdminUser[] }>('/users');
      return res.data.data;
    } catch (err) { throw normalizeApiError(err); }
  },

  async getAdminUserById(id: string) {
    try {
      const res = await adminClient.get<{ data: AdminUser }>(`/users/${id}`);
      return res.data.data;
    } catch (err) { throw normalizeApiError(err); }
  },

  async createAdminUser(input: { email: string; name: string; password: string; role: 'owner' | 'staff'; permissions?: string[] }) {
    try {
      const res = await adminClient.post<{ data: AdminUser }>('/users', input);
      return res.data.data;
    } catch (err) { throw normalizeApiError(err); }
  },

  async updateAdminUser(id: string, input: { email?: string; name?: string; role?: 'owner' | 'staff'; isActive?: boolean; password?: string; permissions?: string[] }) {
    try {
      const res = await adminClient.patch<{ data: AdminUser }>(`/users/${id}`, input);
      return res.data.data;
    } catch (err) { throw normalizeApiError(err); }
  },

  async deleteAdminUser(id: string) {
    try {
      const res = await adminClient.delete<{ data: { success: boolean; deletedId: string } }>(`/users/${id}`);
      return res.data.data;
    } catch (err) { throw normalizeApiError(err); }
  },

  // === PRODUCTS ===
  async getProducts(params?: ProductListQuery & { status?: string; includeArchived?: boolean; includeDeleted?: boolean }) {
    try {
      const res = await adminClient.get<{
        data: AdminCatalogProduct[];
        meta: { total: number; page: number; limit: number; totalPages: number; hasNext: boolean };
      }>('/products', { params });
      return res.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async getProduct(id: string) {
    try {
      const res = await adminClient.get<{ data: Product }>(`/products/${encodeURIComponent(id)}`);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async createProduct(data: AdminProductFormValues, options?: { stageForDrop: true }) {
    try {
      const payload = options?.stageForDrop ? { ...data, stageForDrop: true } : data;
      const res = await adminClient.post<{ data: Product }>('/products', payload);
      refreshCatalogAfterWrite();
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async updateProduct(id: string, data: Partial<AdminProductFormValues>) {
    const encoded = encodeURIComponent(id);
    const existing = inFlightProductUpdates.get(encoded);
    if (existing) return existing;

    const reqPromise = (async () => {
      try {
        const res = await adminClient.put<{ data: Product }>(`/products/${encoded}`, data);
        refreshCatalogAfterWrite();
        return res.data.data;
      } catch (err) {
        throw normalizeApiError(err);
      } finally {
        inFlightProductUpdates.delete(encoded);
      }
    })();

    inFlightProductUpdates.set(encoded, reqPromise);
    return reqPromise;
  },

  async updateProductStatus(id: string, status: string) {
    const encoded = encodeURIComponent(id);
    const flightKey = `${encoded}:${status}`;
    const existing = inFlightStatusUpdates.get(flightKey);
    if (existing) return existing;

    const reqPromise = (async () => {
      try {
        const res = await adminClient.patch<{ data: Product }>(`/products/${encoded}/status`, { status });
        refreshCatalogAfterWrite();
        return res.data.data;
      } catch (err) {
        throw normalizeApiError(err);
      } finally {
        inFlightStatusUpdates.delete(flightKey);
      }
    })();

    inFlightStatusUpdates.set(flightKey, reqPromise);
    return reqPromise;
  },

  async duplicateProduct(id: string) {
    try {
      const res = await adminClient.post<{ data: Product }>(`/products/${encodeURIComponent(id)}/duplicate`);
      refreshCatalogAfterWrite();
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async bulkAction(action: 'publish' | 'unpublish' | 'archive' | 'changeCategory' | 'delete', ids: string[], payload?: { category?: string }) {
    try {
      const res = await adminClient.post('/products/bulk', { action, ids, payload });
      refreshCatalogAfterWrite();
      return res.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async softDeleteProduct(id: string) {
    try {
      const res = await adminClient.delete(`/products/${encodeURIComponent(id)}`);
      refreshCatalogAfterWrite();
      return res.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async restoreProduct(id: string) {
    try {
      const res = await adminClient.post<{ data: { message: string } }>(`/products/${encodeURIComponent(id)}/restore`);
      refreshCatalogAfterWrite();
      return res.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async permanentDeleteProduct(id: string) {
    try {
      const res = await adminClient.delete<{ data: { message: string; archivedForDrop?: true } }>(`/products/${encodeURIComponent(id)}/permanent`);
      refreshCatalogAfterWrite();
      return res.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  // === ORDERS ===
  async cancelOrder(id: string, input: AdminCancelOrderInput) {
    try {
      const res = await adminClient.post<{ data: {
        order: Order;
        outcome: AdminCancellationOutcome;
        refundRequired: boolean;
        restoredItemsCount: number;
        inventoryReview: AdminCancellationInventoryReview | null;
      } }>(`/orders/${id}/cancel`, input);
      return res.data.data;
    } catch (err) { throw normalizeApiError(err); }
  },
  async reconcileCancellation(id: string, input: AdminCancellationReconciliationInput) {
    try {
      const res = await adminClient.post<{ data: {
        order: Order;
        outcome: AdminCancellationOutcome;
        refundRequired: boolean;
        restoredItemsCount: number;
        inventoryDecision: 'RESTORE_STOCK' | 'NO_STOCK_CHANGE' | null;
        idempotent: boolean;
      } }>(`/orders/${id}/cancel/reconcile`, input);
      return res.data.data;
    } catch (err) { throw normalizeApiError(err); }
  },
  async getOrders(params?: { page?: number; limit?: number; status?: string; search?: string }) {
    try {
      const res = await adminClient.get<{
        data: Order[];
        meta: { total: number; page: number; limit: number; totalPages: number; hasNext: boolean };
      }>('/orders', { params });
      return res.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async updateOrderStatus(id: string, status: string) {
    try {
      const res = await adminClient.put<{ data: Order }>(`/orders/${id}/status`, { status });
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async markOrderPaymentReceived(id: string, options: {
    utrNumber: string;
    paymentProofUrl?: string;
    confirmedAmountPaise: number;
    bankStatementConfirmed: true;
    verificationReason: string;
    password: string;
  }) {
    try {
      const res = await adminClient.put<{ data: Order }>(`/orders/${id}/payment-status`, {
        utrNumber: options.utrNumber,
        paymentProofUrl: options.paymentProofUrl,
        confirmedAmountPaise: options.confirmedAmountPaise,
        bankStatementConfirmed: options.bankStatementConfirmed,
        verificationReason: options.verificationReason,
        password: options.password,
      });
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async getFinancialOrders(search?: string) {
    try {
      const res = await adminClient.get<{ data: AdminFinancialOrder[] }>('/financials', {
        params: search?.trim() ? { search: search.trim() } : undefined,
      });
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async getOrderFinancialHistory(id: string) {
    try {
      const res = await adminClient.get<{ data: AdminFinancialOrder }>(`/orders/${id}/financial-history`);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async getRazorpayReviewSnapshot(id: string) {
    try {
      const res = await adminClient.get<{ data: import('@circleup/shared').RazorpayReviewSnapshot }>(`/orders/${id}/razorpay-review`);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async checkRazorpayStatus(id: string) {
    try {
      const res = await adminClient.post<{ data: import('@circleup/shared').RazorpayStatusCheckResult }>(`/orders/${id}/razorpay-check`, {});
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async cancelUnboundUncertainOrder(
    id: string,
    payload: {
      requestId?: string | null;
      reason: string;
      idempotencyKey: string;
      dashboardVerifiedNoOrder: true;
      password: string;
    },
  ) {
    try {
      const res = await adminClient.post<{ data: { outcome: 'CANCELLED'; duplicate: boolean; refundRequired: boolean; restoredItemsCount: number; order: Order } }>(
        `/orders/${id}/razorpay-cancel-unbound`,
        payload,
      );
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async resolveRazorpayReview(
    orderId: string,
    caseId: string,
    payload: import('@circleup/shared').AdminResolveRazorpayReviewInput,
  ) {
    try {
      const res = await adminClient.post<{ data: Record<string, unknown> }>(
        `/orders/${orderId}/razorpay-review/${caseId}/resolve`,
        payload,
      );
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async clearRazorpayFulfillment(
    orderId: string,
    payload: import('@circleup/shared').AdminClearRazorpayFulfillmentInput,
  ) {
    try {
      const res = await adminClient.post<{ data: Record<string, unknown> }>(
        `/orders/${orderId}/razorpay-fulfillment/clear`,
        payload,
      );
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async requestOrderRefund(id: string, payload: {
    amountPaise: number;
    reason: string;
    idempotencyKey: string;
    password: string;
    sourceReturnId?: string;
  }) {
    try {
      const res = await adminClient.post<{ data: { refund: unknown; idempotent: boolean } }>(`/orders/${id}/refunds`, payload);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async decideRefund(id: string, payload: { decision: 'APPROVE' | 'REJECT'; reason: string; password: string }) {
    try {
      const res = await adminClient.post<{ data: unknown }>(`/refunds/${id}/decision`, payload);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async markRefundPendingSettlement(id: string, payload: { reason: string; password: string }) {
    try {
      const res = await adminClient.post<{ data: unknown }>(`/refunds/${id}/settlement-pending`, payload);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async settleRefund(id: string, payload: {
    settlementReference: string;
    evidenceReference: string;
    reason: string;
    password: string;
  }) {
    try {
      const res = await adminClient.post<{ data: unknown }>(`/refunds/${id}/settlement`, payload);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async failRefund(id: string, payload: {
    reason: string;
    evidenceReference: string;
    verifiedNonExecution: true;
    password: string;
  }) {
    try {
      const res = await adminClient.post<{ data: unknown }>(`/refunds/${id}/failure`, payload);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async createOrderFulfillment(id: string, payload: FulfillmentInput) {
    try {
      const res = await adminClient.post<{ data: { order: Order; fulfillment: unknown } }>(`/orders/${id}/fulfillments`, payload);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async getDailyReconciliation(days = 30) {
    try {
      const res = await adminClient.get<{ data: unknown[] }>('/orders/reconciliation', { params: { days } });
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  // === INQUIRIES (CONTACT INBOX) ===
  async getInquiries(params?: { status?: AdminInquiry['status']; search?: string; page?: number; limit?: number }) {
    try {
      const res = await adminClient.get<{ data: AdminInquiry[]; meta: PaginationMeta }>('/inquiries', { params });
      return res.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async getInquiry(id: string) {
    try {
      const res = await adminClient.get<{ data: AdminInquiry }>(`/inquiries/${id}`);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async updateInquiry(id: string, patch: AdminInquiryUpdate) {
    try {
      const res = await adminClient.patch<{ data: AdminInquiry }>(`/inquiries/${id}`, patch);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  // === DASHBOARD OVERVIEW (METRICS & RECENT ORDERS) ===
  async getOverview(): Promise<OverviewResponse> {
    try {
      const res = await adminClient.get<{ data: OverviewResponse }>('/overview');
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  // === MEDIA UPLOAD ===
  async uploadMedia(files: File[], collection: 'products' | 'events' | 'rentals' | 'general' = 'products'): Promise<MediaUploadResult[]> {
    try {
      const formData = new FormData();
      for (const file of files) {
        formData.append('images', file);
      }
      formData.append('collection', collection);
      const res = await adminClient.post<{ data: MediaUploadResult | MediaUploadResult[] }>(
        collection === 'events' ? '/events/media' : '/media/upload',
        formData,
      );
      return Array.isArray(res.data.data) ? res.data.data : [res.data.data];
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async deleteMedia(url: string, collection?: 'events'): Promise<{ deleted: boolean }> {
    try {
      const res = await adminClient.delete<{ data: { deleted: boolean } }>(collection === 'events' ? '/events/media' : '/media', { data: { url } });
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  // === SETTINGS ===
  async getSettings() {
    try {
      const res = await adminClient.get<{ data: SiteSettings }>('/settings');
      if (typeof window !== 'undefined') localStorage.removeItem(SETTINGS_OVERRIDES_KEY);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async updateSettings(data: SiteSettingsUpdate) {
    try {
      const isCategoryTilesOnly =
        Object.keys(data).length === 1 && Array.isArray(data.categoryTiles);
      const res = await adminClient.put<{ data: SiteSettings }>(
        isCategoryTilesOnly ? '/settings/category-tiles' : '/settings',
        isCategoryTilesOnly ? { categoryTiles: data.categoryTiles } : data,
      );
      clearStorefrontCache();
      if (typeof window !== 'undefined') localStorage.removeItem(SETTINGS_OVERRIDES_KEY);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  // === COUPONS ===
  async getCoupons() {
    try {
      const res = await adminClient.get<{ data: Coupon[] }>('/coupons');
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async createCoupon(data: Partial<Coupon> & Record<string, unknown>) {
    try {
      const res = await adminClient.post<{ data: Coupon }>('/coupons', data);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async updateCoupon(id: string, data: Partial<Coupon> & Record<string, unknown>) {
    try {
      const res = await adminClient.put<{ data: Coupon }>(`/coupons/${id}`, data);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async deleteCoupon(id: string) {
    try {
      const res = await adminClient.delete(`/coupons/${id}`);
      return res.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async getCouponRedemptions(couponId?: string) {
    try {
      const res = await adminClient.get<{ data: import('@circleup/shared').CouponRedemptionReport }>('/coupons/redemptions', {
        params: couponId ? { couponId } : undefined,
      });
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async issueCustomerCoupon(data: import('@circleup/shared').CustomerCouponIssueInput) {
    try {
      const res = await adminClient.post<{ data: Coupon }>('/coupons/issue-customer', data);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async getAnnouncementSettings() {
    try {
      const res = await adminClient.get<{ data: import('@circleup/shared').AnnouncementUpdate }>('/coupons/announcement');
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async updateAnnouncementSettings(data: import('@circleup/shared').AnnouncementUpdate) {
    try {
      const res = await adminClient.put<{ data: SiteSettings }>('/coupons/announcement', data);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  // === RENTALS ===
  async getRentalBookings(page: number) {
    try {
      const res = await adminClient.get<{ data: AdminRentalBooking[]; meta: PaginationMeta }>('/rental-bookings', { params: { page } });
      return res.data;
    } catch (err) { throw normalizeApiError(err); }
  },

  async updateRentalBooking(id: string, status: RentalBookingStatus) {
    try {
      const res = await adminClient.patch<{ data: AdminRentalBooking }>(`/rental-bookings/${id}`, { status });
      clearStorefrontCache();
      return res.data.data;
    } catch (err) { throw normalizeApiError(err); }
  },
  async getRentals() {
    try {
      const res = await adminClient.get<{ data: Record<string, unknown>[] }>('/rentals');
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async createRental(data: Record<string, unknown>) {
    try {
      const res = await adminClient.post<{ data: Record<string, unknown> }>('/rentals', data);
      clearStorefrontCache();
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async updateRental(id: string, data: Record<string, unknown>) {
    try {
      const res = await adminClient.put<{ data: Record<string, unknown> }>(`/rentals/${id}`, data);
      clearStorefrontCache();
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async deleteRental(id: string) {
    try {
      const res = await adminClient.delete(`/rentals/${id}`);
      clearStorefrontCache();
      return res.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  // === EVENTS ===
  async getEvents() {
    try {
      const res = await adminClient.get<{ data: StoreEvent[] }>('/events');
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async createEvent(data: AdminEventInput) {
    try {
      const res = await adminClient.post<{ data: StoreEvent }>('/events', data);
      clearStorefrontCache();
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async updateEvent(id: string, data: AdminEventInput) {
    try {
      const res = await adminClient.put<{ data: StoreEvent }>(`/events/${id}`, data);
      clearStorefrontCache();
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async deleteEvent(id: string) {
    try {
      const res = await adminClient.delete(`/events/${id}`);
      clearStorefrontCache();
      return res.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  // === ACTIVITY ===
  async getActivity() {
    try {
      const res = await adminClient.get<{
        data: Array<{
          _id?: string;
          id?: string;
          actorEmail: string;
          actorRole: string;
          action: string;
          entity: string;
          entityId: string;
          diff?: Record<string, unknown>;
          ipAddress?: string;
          createdAt: string;
        }>;
      }>('/activity');
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  // === CUSTOMERS (CRM) ===
  async getCustomers(params?: { page?: number; limit?: number; search?: string; tier?: string }) {
    try {
      const res = await adminClient.get<{
        data: Customer[];
        meta?: { page: number; limit: number; total: number; totalPages: number };
      }>('/customers', { params });
      if (!Array.isArray(res.data.data)) throw new Error('Customer API returned an invalid response.');
      return {
        customers: res.data.data,
        meta: res.data.meta || { page: 1, limit: 20, total: 0, totalPages: 1 },
      };
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async getCustomerById(id: string) {
    try {
      const res = await adminClient.get<{
        data: {
          customer: Customer;
          orders: Order[];
          sustainabilityImpact: {
            garmentsSaved: number;
            co2AvoidedKg: number;
            waterSavedLitres: number;
          };
          savedAddresses: Array<{ addressLine?: string; city?: string; state?: string; postalCode?: string; country?: string; landmark?: string }>;
          marketingPreferences: { email: boolean; whatsapp: boolean };
        };
      }>(`/customers/${id}`);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },

  async updateCustomer(id: string, patch: {
    name?: string;
    phone?: string;
    notes?: string;
    tier?: 'VIP' | 'REGULAR' | 'NEW' | 'COMMUNITY';
    savedAddresses?: Array<{ addressLine?: string; city?: string; state?: string; postalCode?: string; country?: string; landmark?: string }>;
    marketingOptInEmail?: boolean;
    marketingOptInWhatsapp?: boolean;
  }) {
    try {
      const res = await adminClient.patch(`/customers/${id}`, patch);
      return res.data.data;
    } catch (err) {
      throw normalizeApiError(err);
    }
  },
};
