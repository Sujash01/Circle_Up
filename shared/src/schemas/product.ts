import { z } from 'zod';
import { moneyPaiseSchema } from './money.js';

export const productImageFramingSchema = z.object({
  focusX: z.number().min(0).max(100),
  focusY: z.number().min(0).max(100),
  zoom: z.number().min(1).max(2),
});
export type ProductImageFraming = z.infer<typeof productImageFramingSchema>;

export const productImageSchema = z.object({
  url: z.string().min(1),
  originalUrl: z.string().url().optional(),
  alt: z.string().default('CircleUp product preview'),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  isCover: z.boolean().default(false),
  order: z.number().int().nonnegative().default(0),
}).merge(productImageFramingSchema.partial());
export type ProductImage = z.infer<typeof productImageSchema>;

// Order belongs to the image list. Metadata follows the URL across cover changes.
export function alignProductImageDetails(images: readonly string[], details: unknown): ProductImage[] {
  if (!Array.isArray(details)) return [];
  const byUrl = new Map<string, ProductImage>();
  for (const detail of details) {
    const parsed = productImageSchema.safeParse(detail);
    if (parsed.success && !byUrl.has(parsed.data.url)) byUrl.set(parsed.data.url, parsed.data);
  }
  return images.flatMap((url, order) => {
    const detail = byUrl.get(url);
    if (!detail) return [];
    byUrl.delete(url);
    return [{ ...detail, order, isCover: order === 0 }];
  });
}

export const productMeasurementsSchema = z.object({
  bust: z.string().optional(),
  waist: z.string().optional(),
  shoulder: z.string().optional(),
  sleeve: z.string().optional(),
  chest: z.string().optional(),
  length: z.string().optional(),
  underbust: z.string().optional(),
  hip: z.string().optional(),
  inseam: z.string().optional(),
}).passthrough();
export type ProductMeasurements = z.infer<typeof productMeasurementsSchema>;

export const MAX_PRODUCT_STOCK = 100_000;

export const productVariantSchema = z.object({
  id: z.string(),
  label: z.string(),
  size: z.string(),
  stock: z.number().int().nonnegative().max(MAX_PRODUCT_STOCK).default(1),
  priceOverride: moneyPaiseSchema.optional(),
  measurements: productMeasurementsSchema.optional(),
});
export type ProductVariant = z.infer<typeof productVariantSchema>;

export const productStatusSchema = z.enum([
  'AVAILABLE',
  'SOLD',
  'BOOKED',
  'MISSING',
  'NEED_ATTENTION',
  'EXCHANGE_BARTER',
  'RENT',
  'ACTIVE',
  'PUBLISHED',
  'SOLD_OUT',
  'DRAFT',
  'ARCHIVED',
]);
export const productTypeSchema = z.enum([
  'Pre-Loved',
  'Fresh Find',
  'Handcrafted',
  'Rental',
]);
export const productConditionSchema = z.enum([
  'Brand New',
  'New With Tags',
  'New Without Tags',
  'Mint',
  'Gently Used',
  'Vintage Wear',
  'Minor Defects',
  'Artisan Made',
]);

export const LOW_STOCK_THRESHOLD = 2;

const BRAND_NEW_CONDITIONS = ['Brand New', 'New With Tags', 'New Without Tags'] as const;

export function isBrandNewProduct(product: {
  productType?: string | null;
  condition?: string | null;
}): boolean {
  const type = productTypeSchema.safeParse(product.productType);
  if (type.success) return type.data === 'Fresh Find' || type.data === 'Handcrafted';
  return BRAND_NEW_CONDITIONS.some((condition) => condition === product.condition);
}

export function isThriftedProduct(product: {
  productType?: string | null;
  condition?: string | null;
}): boolean {
  return product.productType === 'Pre-Loved';
}

export function isBrandNewLowStock(product: {
  productType?: string | null;
  condition?: string | null;
  category?: string | null;
  categories?: readonly string[] | null;
  status?: string | null;
  stock: number;
}): boolean {
  const excludedCategories = ['thrifted-treasure', 'rentals'];
  const excludedStatuses = ['ARCHIVED', 'DRAFT', 'RENT', 'SOLD', 'SOLD_OUT'];
  if (!(product.stock > 0 && product.stock <= LOW_STOCK_THRESHOLD) ||
    excludedStatuses.some((status) => status === product.status) ||
    excludedCategories.some((category) => category === product.category || product.categories?.includes(category))) {
    return false;
  }
  return isBrandNewProduct(product);
}
export const productGenderSchema = z.enum(['Women', 'Men', 'Unisex']);

export const productMeasurementValueSchema = z.union([z.string(), productMeasurementsSchema]).nullable();

export const productSchema = z.object({
  id: z.string().optional(),
  _id: z.string().optional(),
  serialNumber: z.string().min(1),
  categoryCode: z.string().optional(),
  sizeCategory: z.string().optional(),
  name: z.string().min(1).max(200),
  slug: z.string().min(1),
  description: z.string().default(''),
  price: moneyPaiseSchema,
  originalPrice: moneyPaiseSchema.optional(),
  compareAtPrice: moneyPaiseSchema.optional(),
  stock: z.number().int().nonnegative().max(MAX_PRODUCT_STOCK).default(1),
  images: z.array(z.string()).min(1, 'At least one image is required'),
  imageDetails: z.array(productImageSchema).optional(),
  sizes: z.array(z.string()).default([]),
  variants: z.array(productVariantSchema).default([]),
  category: z.string().min(1),
  categories: z.array(z.string().trim().min(1)).default([]),
  categoryLabel: z.string().optional(),
  subcategory: z.string().optional(),
  productType: productTypeSchema.default('Pre-Loved'),
  condition: productConditionSchema.default('Gently Used'),
  gender: productGenderSchema.default('Unisex'),
  measurements: productMeasurementValueSchema.optional(),
  measurementsData: z.record(z.string()).optional(),
  makerNote: z.string().optional(),
  tags: z.array(z.string()).default([]),
  featured: z.boolean().default(false),
  isNewArrival: z.boolean().default(false),
  chestPick: z.boolean().default(false),
  badge: z.string().optional(),
  sku: z.string().optional(),
  seoTitle: z.string().optional(),
  seoDescription: z.string().optional(),
  status: productStatusSchema.default('AVAILABLE'),
  deletedAt: z.string().nullable().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type Product = z.infer<typeof productSchema>;
export type IProductItem = Product;

export const productListQuerySchema = z.object({
  category: z.string().optional(),
  subcategory: z.string().optional(),
  condition: z.string().optional(),
  gender: z.string().optional(),
  size: z.string().optional(),
  minPrice: z.coerce.number().int().nonnegative().optional(),
  maxPrice: z.coerce.number().int().nonnegative().optional(),
  inStockOnly: z.coerce.boolean().optional(),
  newArrivalsOnly: z.coerce.boolean().optional(),
  featuredOnly: z.coerce.boolean().optional(),
  search: z.string().optional(),
  sort: z.enum(['newest', 'price-asc', 'price-desc']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(48).optional(),
});
export type ProductListQuery = z.infer<typeof productListQuerySchema>;

export function normalizeProductCategories(
  category?: string | null,
  categories?: readonly string[] | null,
  fallback = 'thrifted-treasure',
): { category: string; categories: string[] } {
  const seen = new Set<string>();
  const normalized: string[] = [];

  const pushUnique = (value?: string | null) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    normalized.push(trimmed);
  };

  if (Array.isArray(categories)) {
    for (const item of categories) pushUnique(item);
  }
  if (category) {
    if (normalized.length === 0) {
      pushUnique(category);
    } else if (!seen.has(category.trim())) {
      const primary = category.trim();
      if (primary) {
        seen.add(primary);
        normalized.unshift(primary);
      }
    }
  }
  if (normalized.length === 0) {
    pushUnique(fallback);
  }

  return {
    category: normalized[0]!,
    categories: normalized,
  };
}
