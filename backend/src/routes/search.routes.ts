import { Router } from 'express';
import { searchController } from '../controllers/search.controller.js';
import { searchRateLimiter } from '../middleware/rateLimiter.js';
import { noStoreCache } from '../middleware/cacheControl.js';

export const searchRouter = Router();

searchRouter.get('/', searchRateLimiter, noStoreCache, searchController.search);

