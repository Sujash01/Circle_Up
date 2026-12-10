import { Router } from 'express';
import { productController } from './product.controller.js';
import { noStoreCache } from '../../middleware/cacheControl.js';
import { requireAdminAuth, verifyAdminCsrf } from '../../middleware/adminAuth.js';

export const productRouter = Router();

// List all products with filtering & pagination
productRouter.get('/', noStoreCache, productController.list);

// Seed catalog with initial thrift products
productRouter.post('/seed', requireAdminAuth('owner'), verifyAdminCsrf, productController.seed);

// Create a new thrift item (with serialNumber, name, price, stock, images, sizes, etc.)
productRouter.post('/', requireAdminAuth('products:create'), verifyAdminCsrf, productController.create);

// Get related products by identifier
productRouter.get('/:identifier/related', noStoreCache, productController.getRelated);

// Get single product by serialNumber, slug, or ID
productRouter.get('/:identifier', noStoreCache, productController.getOne);

// Update product by serialNumber
productRouter.put('/:serialNumber', requireAdminAuth('products:edit'), verifyAdminCsrf, productController.update);

// Archive product by serialNumber
productRouter.delete('/:serialNumber', requireAdminAuth('products:archive'), verifyAdminCsrf, productController.delete);

