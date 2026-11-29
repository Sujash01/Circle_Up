import { Router } from 'express';
import { categoryController } from '../controllers/category.controller.js';
import { noStoreCache } from '../middleware/cacheControl.js';

export const categoryRouter = Router();

categoryRouter.get('/categories', noStoreCache, categoryController.listCategories);
categoryRouter.get('/collections', noStoreCache, categoryController.listCollections);

