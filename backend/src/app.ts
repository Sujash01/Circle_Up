import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { corsOptions } from './config/cors.js';
import { errorHandler } from './errors/errorHandler.js';
import { NotFoundError } from './errors/AppError.js';
import { globalRateLimiter } from './middleware/rateLimiter.js';
import { attachRequestId, httpLogger } from './middleware/requestContext.js';
import { sanitizeRequest } from './middleware/sanitize.js';
import { healthRouter } from './modules/health/health.routes.js';
import { productRouter } from './modules/products/product.routes.js';
import { orderRouter } from './modules/orders/order.routes.js';
import { contactRouter } from './modules/contact/contact.routes.js';
import { homepageRouter } from './routes/homepage.routes.js';
import { dropRouter } from './routes/drop.routes.js';
import { searchRouter } from './routes/search.routes.js';
import { couponRouter } from './routes/coupon.routes.js';
import { categoryRouter } from './routes/category.routes.js';
import { rentalRouter } from './routes/rental.routes.js';
import { eventRouter } from './routes/event.routes.js';
import { reviewRouter } from './routes/review.routes.js';
import { communityRouter } from './routes/community.routes.js';
import { cronRouter } from './routes/cron.routes.js';
import { marketingRouter } from './routes/marketing.routes.js';
import { shippingTaxRouter } from './routes/shippingTax.routes.js';
import { paymentRouter } from './routes/payment.routes.js';
import { adminRouter } from './routes/admin/admin.routes.js';

/**
 * Constructs and configures the modular Express application without binding a port,
 * enabling clean Supertest integration testing.
 */
export function createApp(): Express {
  const app = express();

  app.set('trust proxy', 1);
  app.set('etag', 'strong');

  // 1. Request correlation & structured logging
  app.use(attachRequestId);
  app.use(httpLogger);

  // 2. Security headers, gzip/brotli compression, strict CORS, body/cookie parsing, NoSQL sanitization & rate limit
  app.use(helmet());
  app.use(compression());
  app.use(cors(corsOptions));
  app.use(express.json({
    limit: '100kb',
    verify: (req, _res, buf) => {
      (req as { rawBody?: Buffer }).rawBody = buf;
    },
  }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(cookieParser());
  app.use(sanitizeRequest);
  app.use('/api', globalRateLimiter);

  // 3. Mount public endpoints on both /api and /api/v1 for seamless frontend client compatibility
  const apiRouters = [
    { path: '/homepage', router: homepageRouter },
    { path: '/drops', router: dropRouter },
    { path: '/search', router: searchRouter },
    { path: '/coupons', router: couponRouter },
    { path: '/', router: categoryRouter }, // /categories and /collections
    { path: '/rentals', router: rentalRouter },
    { path: '/events', router: eventRouter },
    { path: '/reviews', router: reviewRouter },
    { path: '/community', router: communityRouter },
    { path: '/cron', router: cronRouter },
    { path: '/products', router: productRouter },
    { path: '/orders', router: orderRouter },
    { path: '/payments/razorpay', router: paymentRouter },
    { path: '/contact', router: contactRouter },
    { path: '/marketing', router: marketingRouter },
    { path: '/shipping-tax', router: shippingTaxRouter },
    { path: '/health', router: healthRouter },
  ];

  for (const prefix of ['/api', '/api/v1']) {
    app.use(`${prefix}/admin`, adminRouter);
    for (const { path: routePath, router } of apiRouters) {
      if (routePath === '/') {
        app.use(prefix, router);
      } else {
        app.use(`${prefix}${routePath}`, router);
      }
    }
  }

  // 4. 404 fallback & global error serialization
  app.use((_req, _res, next) => {
    next(new NotFoundError('API endpoint not found', 'ROUTE_NOT_FOUND'));
  });
  app.use(errorHandler);

  return app;
}

