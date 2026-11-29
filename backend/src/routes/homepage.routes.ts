import { Router } from 'express';
import { homepageController } from '../controllers/homepage.controller.js';
import { noStoreCache } from '../middleware/cacheControl.js';

export const homepageRouter = Router();

homepageRouter.get('/', noStoreCache, homepageController.getHomepage);

