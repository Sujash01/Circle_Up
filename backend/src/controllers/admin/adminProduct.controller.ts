import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  moneyPaiseSchema,
  productConditionSchema,
  productGenderSchema,
  productMeasurementValueSchema,
  productStatusSchema,
  productTypeSchema,
  productVariantSchema,
  productImageSchema,
  MAX_PRODUCT_STOCK,
  PUBLIC_STOREFRONT_CATEGORY_SLUGS,
  isBrandNewProduct,
  normalizeCategorySlug,
  normalizeExplicitSizeList,
  normalizeProductCategories,
  hasPermission,
  sanitizeMeasurementsData,
  type ProductListQuery,
} from '@circleup/shared';
import { adminProductService } from '../../services/adminProduct.service.js';
import { auditService } from '../../services/audit.service.js';
import { sendCreated, sendSuccess } from '../../utils/apiResponse.js';
import { invalidateHomepageCache } from '../../services/homepage.service.js';
import { BadRequestError, ForbiddenError } from '../../errors/AppError.js';

const ALLOWED_PRODUCT_CATEGORIES = new Set<string>([
  ...PUBLIC_STOREFRONT_CATEGORY_SLUGS,
  'rentals',
  'new-arrivals',
  'tops',
  'bottoms',
  'blazers',
]);

const validCategoryValueSchema = z
  .string()
  .trim()
  .min(1, 'Category is required')
  .max(100)
  .transform((value) => (ALLOWED_PRODUCT_CATEGORIES.has(value) ? value : normalizeCategorySlug(value)))
  .refine((value) => ALLOWED_PRODUCT_CATEGORIES.has(value), {
    message: 'Category is not a supported CircleUp category.',
  });

const adminConditionSchema = z.preprocess(
  (val) => {
    if (typeof val !== 'string') return val;
    const trimmed = val.trim();
    if (trimmed === 'Vintage Worn') return 'Vintage Wear';
    if (trimmed.toLowerCase() === 'pre-loved' || trimmed.toLowerCase() === 'preloved') return 'Gently Used';
    return trimmed;
  },
  productConditionSchema,
);

const adminProductTypeSchema = z.preprocess(
  (val) => {
    if (typeof val !== 'string') return val;
    const lower = val.trim().toLowerCase();
    if (lower === 'pre-loved' || lower === 'preloved' || lower === "pre'loved") return 'Pre-Loved';
    if (lower === 'brand new' || lower === 'fresh find') return 'Fresh Find';
    if (lower === 'handcrafted') return 'Handcrafted';
    if (lower === 'rental') return 'Rental';
    return val.trim();
  },
  productTypeSchema,
);

const nullableOptionalText = (maxLen: number) =>
  z.preprocess(
    (val) => (val === null ? '' : typeof val === 'string' ? val.trim() : val),
    z.string().max(maxLen).optional(),
  );

const sanitizedSizesSchema = z.preprocess(
  (val) => (Array.isArray(val) ? normalizeExplicitSizeList(val) : val),
  z.array(z.string().trim().min(1).max(40)).default([]),
);

const sanitizedMeasurementsDataSchema = z.preprocess(
  (val) => (val === null ? {} : val && typeof val === 'object' ? sanitizeMeasurementsData(val) : val),
  z.record(z.string().max(120)).nullable().optional(),
);

const sanitizedVariantSchema = productVariantSchema.extend({
  label: z.string().trim().min(1).max(64),
  size: z.string().trim().min(1).max(40),
  stock: z.coerce.number().int().nonnegative().max(MAX_PRODUCT_STOCK).default(1),
  priceOverride: moneyPaiseSchema.nullable().optional().transform((v) => v ?? undefined),
  measurements: z.preprocess(
    (val) => (val === null ? undefined : val && typeof val === 'object' ? sanitizeMeasurementsData(val) : val),
    productVariantSchema.shape.measurements,
  ),
});

const adminProductListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  category: z.string().max(100).optional(),
  status: z.string().trim().max(64).optional(),
  sort: z.enum(['newest', 'oldest', 'price-asc', 'price-desc', 'stock-asc', 'stock-desc', 'name-asc']).optional(),
  search: z.string().max(200).optional(),
  includeArchived: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  includeDeleted: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
});

const adminProductCreateSchema = z.object({
  serialNumber: z.string().trim().min(1).max(64).nullable().optional().transform((v) => v ?? undefined),
  categoryCode: nullableOptionalText(32),
  sizeCategory: nullableOptionalText(64),
  name: z.string().trim().min(1, 'Product name is required').max(200),
  slug: z.string().trim().min(1).max(200).nullable().optional().transform((v) => v ?? undefined),
  description: z.preprocess((v) => (v == null ? '' : v), z.string().max(10000).default('')),
  price: moneyPaiseSchema,
  originalPrice: moneyPaiseSchema.nullable().optional(),
  compareAtPrice: moneyPaiseSchema.nullable().optional(),
  stock: z.coerce.number().int().nonnegative().max(MAX_PRODUCT_STOCK).default(1),
  images: z.array(z.string().min(1)).default([]),
  imageDetails: z.array(productImageSchema).nullable().optional().transform((v) => v ?? undefined),
  sizes: sanitizedSizesSchema,
  variants: z.array(sanitizedVariantSchema).default([]),
  category: validCategoryValueSchema.nullable().optional().transform((v) => v ?? undefined),
  categories: z.array(validCategoryValueSchema).max(20).nullable().optional().transform((v) => v ?? undefined),
  categoryLabel: nullableOptionalText(100),
  subcategory: nullableOptionalText(100),
  productType: adminProductTypeSchema.nullable().optional().transform((v) => v ?? undefined),
  condition: adminConditionSchema.nullable().optional().transform((v) => v ?? undefined),
  gender: productGenderSchema.nullable().optional().transform((v) => v ?? undefined),
  measurements: productMeasurementValueSchema
    .refine((value) => typeof value !== 'string' || value.length <= 2000, 'Measurements must be at most 2000 characters.')
    .optional(),
  measurementsData: sanitizedMeasurementsDataSchema,
  makerNote: nullableOptionalText(2000),
  tags: z.preprocess(
    (val) => (Array.isArray(val) ? val.map((t) => String(t ?? '').trim()).filter(Boolean) : val === null ? [] : val),
    z.array(z.string().max(64)).default([]),
  ),
  featured: z.boolean().optional(),
  isNewArrival: z.boolean().optional(),
  chestPick: z.boolean().optional(),
  badge: nullableOptionalText(64),
  sku: nullableOptionalText(64),
  seoTitle: nullableOptionalText(200),
  seoDescription: nullableOptionalText(500),
  status: productStatusSchema.optional(),
});

const adminProductUpdateSchema = adminProductCreateSchema.partial();

const adminProductStatusUpdateSchema = z.object({
  status: productStatusSchema,
});

const adminProductBulkSchema = z.object({
  action: z.enum(['publish', 'unpublish', 'archive', 'changeCategory', 'delete']),
  ids: z.array(z.string().trim().min(1)).min(1, 'At least one product ID is required').max(200),
  payload: z.object({
    category: z.string().trim().min(1).max(100).optional(),
  }).optional(),
});

function parseOrThrow<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  input: unknown,
  message = 'Invalid product input.',
): z.infer<TSchema> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'payload',
      issue: issue.message,
      message: issue.message,
    }));
    const summary = details
      .slice(0, 3)
      .map((d) => `${d.field}: ${d.message}`)
      .join('; ');
    throw new BadRequestError(
      summary ? `${message} (${summary})` : message,
      'VALIDATION_ERROR',
      details,
    );
  }
  return parsed.data;
}

function parseProductIdParam(rawId: unknown): string {
  const id = String(rawId || '').trim();
  if (!id || id.length > 128 || /[\s/\\]/.test(id) || /[\0\r\n]/.test(id) || id.includes('..')) {
    throw new BadRequestError('Product ID is invalid.', 'VALIDATION_ERROR', [
      { field: 'id', message: 'Product ID must be a non-empty UUID, serial number, or slug without slashes or spaces.' },
    ]);
  }
  return id;
}

export const adminProductController = {
  async list(req: Request, res: Response, next: NextFunction) {
    try {
      const query = parseOrThrow(adminProductListQuerySchema, req.query, 'Invalid product list query parameters.') as unknown as ProductListQuery;

      const result = await adminProductService.listAll(query);
      const page = result.page || 1;
      const limit = result.limit || 20;
      return sendSuccess(res, result.products, {
        meta: {
          total: result.total,
          page,
          limit,
          totalPages: Math.ceil(result.total / limit) || 1,
          hasNext: page * limit < result.total,
        },
      });
    } catch (error) {
      next(error);
    }
  },

  async getById(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseProductIdParam(req.params.id);
      const product = await adminProductService.getById(id);
      return sendSuccess(res, product);
    } catch (error) {
      next(error);
    }
  },

  async create(req: Request, res: Response, next: NextFunction) {
    try {
      const { stageForDrop, ...payload } = parseOrThrow(
        adminProductCreateSchema.extend({ stageForDrop: z.boolean().optional() }),
        req.body,
        'Invalid product creation payload.',
      );
      const hasPrimary = Boolean(payload.category?.trim());
      const hasArray = Array.isArray(payload.categories) && payload.categories.length > 0;
      if (!hasPrimary && !hasArray) {
        throw new BadRequestError('At least one product category is required.', 'VALIDATION_ERROR', [
          { field: 'category', message: 'At least one product category is required.' },
        ]);
      }
      const normalizedCats = normalizeProductCategories(payload.category, payload.categories);
      const normalizedPayload = {
        ...payload,
        originalPrice: payload.originalPrice ?? undefined,
        compareAtPrice: payload.compareAtPrice ?? undefined,
        measurementsData: payload.measurementsData ?? undefined,
        category: normalizedCats.category,
        categories: normalizedCats.categories,
        productType: payload.productType ??
          (isBrandNewProduct({ condition: payload.condition }) ? 'Fresh Find' : 'Pre-Loved'),
      };
      const totalStock =
        normalizedPayload.variants.length > 0
          ? normalizedPayload.variants.reduce((sum, v) => sum + v.stock, 0)
          : normalizedPayload.stock;
      if (totalStock > MAX_PRODUCT_STOCK) {
        throw new BadRequestError(`Total stock must be at most ${MAX_PRODUCT_STOCK}.`, 'VALIDATION_ERROR');
      }
      normalizedPayload.stock = totalStock;
      if (stageForDrop) normalizedPayload.status = 'DRAFT';
      const product = stageForDrop
        ? await adminProductService.create(normalizedPayload, true)
        : await adminProductService.create(normalizedPayload);
      await auditService.record({
        actor: req.adminUser,
        action: 'PRODUCT_CREATE',
        entity: 'Product',
        entityId: (product as { id?: string; serialNumber?: string }).id || (product as { serialNumber?: string }).serialNumber || 'unknown',
        diff: normalizedPayload,
        req,
      });
      invalidateHomepageCache();
      return sendCreated(res, product, 'Product created successfully.');
    } catch (error) {
      next(error);
    }
  },

  async update(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseProductIdParam(req.params.id);
      const payload = parseOrThrow(adminProductUpdateSchema, req.body, 'Invalid product update payload.');
      const normalizedPayload =
        payload.category !== undefined || payload.categories !== undefined
          ? {
              ...payload,
              ...normalizeProductCategories(payload.category, payload.categories),
            }
          : payload;
      const product = await adminProductService.update(id, normalizedPayload as Record<string, unknown>);
      invalidateHomepageCache();
      await auditService.record({
        actor: req.adminUser,
        action: 'PRODUCT_UPDATE',
        entity: 'Product',
        entityId: product.id || id,
        diff: normalizedPayload,
        req,
      });
      return sendSuccess(res, product, { message: 'Product updated successfully.' });
    } catch (error) {
      next(error);
    }
  },

  async updateStatus(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseProductIdParam(req.params.id);
      const { status } = parseOrThrow(
        adminProductStatusUpdateSchema,
        req.body,
        'Invalid inventory status payload.',
      );
      const product = await adminProductService.update(id, { status });
      invalidateHomepageCache();
      await auditService.record({
        actor: req.adminUser,
        action: 'PRODUCT_STATUS_UPDATE',
        entity: 'Product',
        entityId: product.id || id,
        diff: { status },
        req,
      });
      return sendSuccess(res, product, { message: 'Inventory status updated successfully.' });
    } catch (error) {
      next(error);
    }
  },

  async duplicate(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseProductIdParam(req.params.id);
      const duplicated = await adminProductService.duplicate(id);
      await auditService.record({
        actor: req.adminUser,
        action: 'PRODUCT_DUPLICATE',
        entity: 'Product',
        entityId: (duplicated as { id?: string }).id || id,
        req,
      });
      invalidateHomepageCache();
      return sendCreated(res, duplicated, 'Product duplicated as draft.');
    } catch (error) {
      next(error);
    }
  },

  async bulk(req: Request, res: Response, next: NextFunction) {
    try {
      const { action, ids, payload } = parseOrThrow(adminProductBulkSchema, req.body, 'Invalid bulk product action payload.');
      const requiredPermission =
        action === 'archive' || action === 'delete' ? 'products:archive' : 'products:edit';
      if (req.adminUser?.role !== 'owner' && !hasPermission(req.adminUser, requiredPermission)) {
        throw new ForbiddenError(
          `Permission denied: missing "${requiredPermission}" permission.`,
          'FORBIDDEN_PERMISSION',
        );
      }
      const result = await adminProductService.bulkAction(action, ids, payload);
      await auditService.record({
        actor: req.adminUser,
        action: `PRODUCT_BULK_${action.toUpperCase()}`,
        entity: 'Product',
        entityId: ids.join(','),
        diff: { ids, payload },
        req,
      });
      invalidateHomepageCache();
      return sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  },

  async softDelete(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseProductIdParam(req.params.id);
      const result = await adminProductService.softDelete(id);
      await auditService.record({
        actor: req.adminUser,
        action: 'PRODUCT_SOFT_DELETE',
        entity: 'Product',
        entityId: id,
        req,
      });
      invalidateHomepageCache();
      return sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  },

  async restore(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseProductIdParam(req.params.id);
      const result = await adminProductService.restore(id);
      await auditService.record({
        actor: req.adminUser,
        action: 'PRODUCT_RESTORE',
        entity: 'Product',
        entityId: id,
        req,
      });
      invalidateHomepageCache();
      return sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  },

  async permanentDelete(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseProductIdParam(req.params.id);
      const result = await adminProductService.permanentDelete(id);
      await auditService.record({
        actor: req.adminUser,
        action: result.archivedForDrop ? 'PRODUCT_ARCHIVE' : 'PRODUCT_PERMANENT_DELETE',
        entity: 'Product',
        entityId: id,
        req,
      });
      invalidateHomepageCache();
      return sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  },
};
