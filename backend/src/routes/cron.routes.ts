import { Router, type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { env } from '../config/env.js';
import { orderService } from '../modules/orders/order.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { BadRequestError, UnauthorizedError } from '../errors/AppError.js';
import { noStoreCache } from '../middleware/cacheControl.js';

export const cronRouter = Router();

export function requireCronAuth(req: Request, _res: Response, next: NextFunction) {
  const secret = env.CRON_SECRET;
  if (!secret) {
    return next(new UnauthorizedError('Cron endpoint is not configured on this server.', 'CRON_NOT_CONFIGURED'));
  }

  const authHeader = req.headers.authorization;
  const headerSecret = (req.headers['x-cron-secret'] as string | undefined) ||
    (authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : undefined);

  if (!headerSecret) {
    return next(new UnauthorizedError('Valid cron authorization secret is required.', 'UNAUTHORIZED'));
  }

  const bufProvided = Buffer.from(headerSecret.trim());
  const bufExpected = Buffer.from(secret.trim());

  if (bufProvided.length !== bufExpected.length || !crypto.timingSafeEqual(bufProvided, bufExpected)) {
    return next(new UnauthorizedError('Invalid cron secret.', 'UNAUTHORIZED'));
  }

  next();
}

// Both historical routes now reconcile online payments. Age alone never releases stock.
const reviewRequest = z.object({ expiryHours: z.number().int().min(1).max(720).optional() }).strict();
cronRouter.post(['/expire-reservations', '/release-expired-holds'], noStoreCache, requireCronAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = reviewRequest.safeParse(req.body ?? {});
      if (!body.success) throw new BadRequestError('Invalid review window.', 'VALIDATION_ERROR');
      const result = await orderService.expireStaleReservations(body.data.expiryHours);
      return sendSuccess(res, result, { message: 'Payment reservations reviewed.' });
    } catch (error) {
      next(error);
    }
  },
);
