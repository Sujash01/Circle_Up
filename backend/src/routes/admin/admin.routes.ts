import { Router } from 'express';
import { dropDeleteSchema, dropDraftSchema, dropParamsSchema, dropPublishSchema, dropScheduleSchema, dropUpdateSchema } from '@circleup/shared';
import { adminDropController } from '../../controllers/admin/adminDrop.controller.js';
import { validate } from '../../middleware/validate.js';
import multer from 'multer';
import { adminAuthController } from '../../controllers/admin/adminAuth.controller.js';
import { adminProductController } from '../../controllers/admin/adminProduct.controller.js';
import { adminOrderController } from '../../controllers/admin/adminOrder.controller.js';
import { adminMediaController } from '../../controllers/admin/adminMedia.controller.js';
import { adminSettingsController } from '../../controllers/admin/adminSettings.controller.js';
import { adminCouponController } from '../../controllers/admin/adminCoupon.controller.js';
import { adminRentalController } from '../../controllers/admin/adminRental.controller.js';
import { adminEventController } from '../../controllers/admin/adminEvent.controller.js';
import { adminCustomerController } from '../../controllers/admin/adminCustomer.controller.js';
import { adminOverviewController } from '../../controllers/admin/adminOverview.controller.js';
import { adminInquiryController } from '../../controllers/admin/adminInquiry.controller.js';
import { requireAdminAuth, verifyAdminCsrf } from '../../middleware/adminAuth.js';
import { adminAuthRateLimiter, adminOrderReauthenticationLimiter } from '../../middleware/rateLimiter.js';
import { noStoreCache } from '../../middleware/cacheControl.js';

export const adminRouter = Router();

// Configure multer for memory storage (files kept in buffer for real MIME verification & Sharp processing)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 10 }, // 8MB per file, max 10 files per request
});

// Admin routes must never be cached by CDN or browser
adminRouter.use(noStoreCache);

adminRouter.get('/drops', requireAdminAuth('products:view'), adminDropController.list);
adminRouter.get('/drops/:id', requireAdminAuth('products:view'), validate({ params: dropParamsSchema }), adminDropController.detail);
adminRouter.post('/drops', requireAdminAuth('products:edit'), verifyAdminCsrf,
  validate({ body: dropDraftSchema }), adminDropController.change('create'));
adminRouter.put('/drops/:id', requireAdminAuth('products:edit'), verifyAdminCsrf,
  validate({ params: dropParamsSchema, body: dropUpdateSchema }), adminDropController.change('update'));
adminRouter.delete('/drops/:id', requireAdminAuth('products:edit'), verifyAdminCsrf,
  validate({ params: dropParamsSchema, body: dropDeleteSchema }), adminDropController.change('delete'));
adminRouter.post('/drops/:id/publish', requireAdminAuth('products:edit'), verifyAdminCsrf,
  validate({ params: dropParamsSchema, body: dropPublishSchema }), adminDropController.change('publish'));
adminRouter.post('/drops/:id/schedule', requireAdminAuth('products:edit'), verifyAdminCsrf,
  validate({ params: dropParamsSchema, body: dropScheduleSchema }), adminDropController.change('schedule'));
adminRouter.post('/drops/:id/unschedule', requireAdminAuth('products:edit'), verifyAdminCsrf,
  validate({ params: dropParamsSchema, body: dropDeleteSchema }), adminDropController.change('unschedule'));
adminRouter.post('/products/:id/release-staging', requireAdminAuth('products:edit'), verifyAdminCsrf,
  validate({ params: dropParamsSchema }), adminDropController.releaseProduct);

// === DASHBOARD OVERVIEW & AGGREGATES (P1-6) ===
adminRouter.get('/overview', requireAdminAuth('overview:view'), adminOverviewController.getOverview);

// === AUTHENTICATION ===
adminRouter.post('/auth/login', adminAuthRateLimiter, adminAuthController.login);
adminRouter.post('/auth/logout', requireAdminAuth(), verifyAdminCsrf, adminAuthController.logout);
adminRouter.get('/auth/me', requireAdminAuth(), adminAuthController.me);
adminRouter.post(
  '/auth/change-password',
  adminAuthRateLimiter,
  requireAdminAuth(),
  verifyAdminCsrf,
  adminAuthController.changePassword,
);
adminRouter.get('/users', requireAdminAuth('owner'), adminAuthController.listUsers);
adminRouter.get('/users/:id', requireAdminAuth('owner'), adminAuthController.getUser);
adminRouter.post('/users', requireAdminAuth('owner'), verifyAdminCsrf, adminAuthController.createUser);
adminRouter.patch('/users/:id', requireAdminAuth('owner'), verifyAdminCsrf, adminAuthController.updateUser);
adminRouter.delete('/users/:id', requireAdminAuth('owner'), verifyAdminCsrf, adminAuthController.deleteUser);

// === PRODUCTS (CRUD, BULK, SOFT & PERMANENT DELETE) ===
adminRouter.get('/products', requireAdminAuth('products:view'), adminProductController.list);
adminRouter.get('/products/:id', requireAdminAuth('products:view'), adminProductController.getById);
adminRouter.post('/products', requireAdminAuth('products:create'), verifyAdminCsrf, adminProductController.create);
adminRouter.put('/products/:id', requireAdminAuth('products:edit'), verifyAdminCsrf, adminProductController.update);
adminRouter.patch('/products/:id', requireAdminAuth('products:edit'), verifyAdminCsrf, adminProductController.update);
adminRouter.patch('/products/:id/status', requireAdminAuth('products:edit'), verifyAdminCsrf, adminProductController.updateStatus);
adminRouter.post(
  '/products/:id/duplicate',
  requireAdminAuth('products:copy'),
  verifyAdminCsrf,
  adminProductController.duplicate,
);
adminRouter.post('/products/bulk', requireAdminAuth(['products:edit', 'products:archive']), verifyAdminCsrf, adminProductController.bulk);
adminRouter.delete(
  '/products/:id',
  requireAdminAuth('products:archive'),
  verifyAdminCsrf,
  adminProductController.softDelete,
);
adminRouter.post(
  '/products/:id/restore',
  requireAdminAuth('products:archive'),
  verifyAdminCsrf,
  adminProductController.restore,
);
adminRouter.delete(
  '/products/:id/permanent',
  requireAdminAuth('products:delete'),
  verifyAdminCsrf,
  adminProductController.permanentDelete,
);

// === ORDERS (LIST & STATUS TRANSITIONS) ===
adminRouter.get('/financials', requireAdminAuth('owner'), adminOrderController.listFinancialOrders);
adminRouter.get('/orders/:id/financial-history', requireAdminAuth('owner'), adminOrderController.getFinancialHistory);
adminRouter.get('/orders/:id/razorpay-review', requireAdminAuth('owner'), adminOrderController.getRazorpayReview);
adminRouter.post(
  '/orders/:id/razorpay-check',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminOrderReauthenticationLimiter,
  adminOrderController.checkRazorpayStatus,
);
adminRouter.post(
  '/orders/:id/razorpay-cancel-unbound',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminOrderReauthenticationLimiter,
  adminOrderController.cancelUnboundUncertainOrder,
);
adminRouter.post(
  '/orders/:id/razorpay-review/:caseId/resolve',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminOrderReauthenticationLimiter,
  adminOrderController.resolveRazorpayReview,
);
adminRouter.post(
  '/orders/:id/razorpay-fulfillment/clear',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminOrderReauthenticationLimiter,
  adminOrderController.clearRazorpayFulfillment,
);
adminRouter.get('/orders/reconciliation', requireAdminAuth('owner'), adminOrderController.getReconciliation);
adminRouter.get('/orders', requireAdminAuth('orders:view'), adminOrderController.list);
adminRouter.post('/orders/:id/cancel', requireAdminAuth('owner'), verifyAdminCsrf,
  adminOrderReauthenticationLimiter, adminOrderController.cancel);
adminRouter.post('/orders/:id/cancel/reconcile', requireAdminAuth('owner'), verifyAdminCsrf,
  adminOrderReauthenticationLimiter, adminOrderController.reconcileCancellation);
adminRouter.put(
  '/orders/:id/status',
  requireAdminAuth('orders:manage'),
  verifyAdminCsrf,
  adminOrderController.updateStatus,
);
adminRouter.put(
  '/orders/:id/payment-status',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminOrderReauthenticationLimiter,
  adminOrderController.markPaymentReceived,
);
adminRouter.post(
  '/orders/:id/refunds',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminOrderReauthenticationLimiter,
  adminOrderController.processRefund,
);
adminRouter.post(
  '/refunds/:refundId/decision',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminOrderReauthenticationLimiter,
  adminOrderController.decideRefund,
);
adminRouter.post(
  '/refunds/:refundId/settlement-pending',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminOrderReauthenticationLimiter,
  adminOrderController.markRefundPendingSettlement,
);
adminRouter.post(
  '/refunds/:refundId/settlement',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminOrderReauthenticationLimiter,
  adminOrderController.settleRefund,
);
adminRouter.post(
  '/refunds/:refundId/failure',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminOrderReauthenticationLimiter,
  adminOrderController.failRefund,
);
adminRouter.post(
  '/orders/:id/returns/inspection',
  requireAdminAuth('orders:manage'),
  verifyAdminCsrf,
  adminOrderController.recordReturnInspection,
);
adminRouter.post(
  '/orders/:id/reservation/release',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminOrderReauthenticationLimiter,
  adminOrderController.authorizeReservationRelease,
);
adminRouter.post(
  '/orders/:id/fulfillments',
  requireAdminAuth('orders:manage'),
  verifyAdminCsrf,
  adminOrderController.createFulfillment,
);

// === INQUIRIES (CONTACT INBOX) ===
adminRouter.get('/inquiries', requireAdminAuth('inquiries:view'), adminInquiryController.list);
adminRouter.get('/inquiries/:id', requireAdminAuth('inquiries:view'), adminInquiryController.getById);
adminRouter.patch('/inquiries/:id', requireAdminAuth('inquiries:manage'), verifyAdminCsrf, adminInquiryController.update);

// === CUSTOMERS (CRM) ===
adminRouter.get('/customers', requireAdminAuth('customers:view'), adminCustomerController.list);
adminRouter.get('/customers/:id', requireAdminAuth('customers:view'), adminCustomerController.getById);
adminRouter.patch('/customers/:id', requireAdminAuth('customers:manage'), verifyAdminCsrf, adminCustomerController.update);

// === MEDIA UPLOAD ===
adminRouter.post(
  '/media/upload',
  requireAdminAuth(['products:create', 'products:edit', 'settings:manage']),
  verifyAdminCsrf,
  upload.any(),
  adminMediaController.upload,
);
adminRouter.delete('/media', requireAdminAuth(['products:create', 'products:edit', 'products:delete', 'settings:manage']), verifyAdminCsrf, adminMediaController.delete);

// === SITE SETTINGS (OWNER ONLY FOR SENSITIVE SETTINGS; SETTINGS:MANAGE FOR CATEGORY TILES) ===
adminRouter.get('/settings', requireAdminAuth('settings:view'), adminSettingsController.getSettings);
adminRouter.put(
  '/settings/category-tiles',
  requireAdminAuth('settings:manage'),
  verifyAdminCsrf,
  adminSettingsController.updateCategoryTiles,
);
adminRouter.put(
  '/settings',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminSettingsController.updateSettings,
);
adminRouter.get('/activity', requireAdminAuth('activity:view'), adminSettingsController.getActivity);

// === COUPONS ===
adminRouter.get('/coupons', requireAdminAuth('coupons:view'), adminCouponController.list);
adminRouter.get('/coupons/redemptions', requireAdminAuth('coupons:view'), adminCouponController.listRedemptions);
adminRouter.get('/coupons/announcement', requireAdminAuth('coupons:view'), adminCouponController.getAnnouncement);
adminRouter.post('/coupons', requireAdminAuth('coupons:manage'), verifyAdminCsrf, adminCouponController.create);
adminRouter.post('/coupons/issue-customer', requireAdminAuth('coupons:manage'), verifyAdminCsrf, adminCouponController.issueCustomerCoupon);
adminRouter.put('/coupons/announcement', requireAdminAuth('coupons:manage'), verifyAdminCsrf, adminCouponController.updateAnnouncement);
adminRouter.put('/coupons/:id', requireAdminAuth('coupons:manage'), verifyAdminCsrf, adminCouponController.update);
adminRouter.delete(
  '/coupons/:id',
  requireAdminAuth('owner'),
  verifyAdminCsrf,
  adminCouponController.delete,
);

// === RENTALS ===
adminRouter.get('/rental-bookings', requireAdminAuth('rentals_events:view'), adminRentalController.listBookings);
adminRouter.patch('/rental-bookings/:id', requireAdminAuth('rentals_events:manage'), verifyAdminCsrf, adminRentalController.updateBooking);
adminRouter.get('/rentals', requireAdminAuth('rentals_events:view'), adminRentalController.list);
adminRouter.post('/rentals', requireAdminAuth('rentals_events:manage'), verifyAdminCsrf, adminRentalController.create);
adminRouter.put('/rentals/:id', requireAdminAuth('rentals_events:manage'), verifyAdminCsrf, adminRentalController.update);
adminRouter.delete('/rentals/:id', requireAdminAuth('owner'), verifyAdminCsrf, adminRentalController.delete);

// === EVENTS ===
adminRouter.get('/events', requireAdminAuth('rentals_events:view'), adminEventController.list);
adminRouter.post('/events/media', requireAdminAuth('rentals_events:manage'), verifyAdminCsrf, upload.any(),
  (req, res, next) => adminMediaController.upload(req, res, next, true));
adminRouter.delete('/events/media', requireAdminAuth('rentals_events:manage'), verifyAdminCsrf,
  (req, res, next) => adminMediaController.delete(req, res, next, true));
adminRouter.post('/events', requireAdminAuth('rentals_events:manage'), verifyAdminCsrf, adminEventController.create);
adminRouter.put('/events/:id', requireAdminAuth('rentals_events:manage'), verifyAdminCsrf, adminEventController.update);
adminRouter.delete('/events/:id', requireAdminAuth('owner'), verifyAdminCsrf, adminEventController.delete);

