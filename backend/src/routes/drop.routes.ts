import { Router } from 'express';
import { noStoreCache } from '../middleware/cacheControl.js';
import { dropService } from '../services/drop.service.js';
import { sendSuccess } from '../utils/apiResponse.js';

export const dropRouter = Router();

dropRouter.get('/active', noStoreCache, async (_req, res, next) => {
  try {
    sendSuccess(res, await dropService.active());
  } catch (error) {
    next(error);
  }
});
