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
  sleeveLength: z.string().optional(),
  chest: z.string().optional(),
  length: z.string().optional(),
  underbust: z.string().optional(),
  hip: z.string().optional(),
  width: z.string().optional(),
  inseam: z.string().optional(),
  rise: z.string().optional(),
  outseam: z.string().optional(),
  armhole: z.string().optional(),
  legOpening: z.string().optional(),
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
  sort: z.enum(['newest', 'oldest', 'price-asc', 'price-desc', 'stock-asc', 'stock-desc', 'name-asc']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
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

const LEGACY_CATEGORY_ALIASES: Record<string, string> = {
  'women wear upperwear': 'womens-upperwear',
  'womens upperwear': 'womens-upperwear',
  "women's upperwear": 'womens-upperwear',
  'women upper': 'womens-upperwear',
  tops: 'womens-upperwear',
  top: 'womens-upperwear',
  'women bottom': 'womens-bottomwear',
  'womens bottom': 'womens-bottomwear',
  'womens bottomwear': 'womens-bottomwear',
  "women's bottomwear": 'womens-bottomwear',
  'women bottom-jeans': 'womens-bottomwear',
  'women bottom-lower': 'womens-bottomwear',
  'women bottom-office': 'womens-bottomwear',
  'shorts & skirts': 'womens-bottomwear',
  'women one piece': 'womens-one-piece',
  'womens one piece': 'womens-one-piece',
  "women's one piece": 'womens-one-piece',
  "women's one-piece": 'womens-one-piece',
  dresses: 'womens-one-piece',
  'co-ords': 'womens-one-piece',
  'mens upper': 'mens-upperwear',
  'men upperwear': 'mens-upperwear',
  "men's upperwear": 'mens-upperwear',
  'mens bottom': 'mens-bottomwear',
  'men bottomwear': 'mens-bottomwear',
  "men's bottomwear": 'mens-bottomwear',
  'ethnic wear': 'ethnic-wear',
  kurti: 'kurti',
  kurtis: 'kurti',
  'short kurti': 'kurti',
  'long kurti': 'kurti',
  footwear: 'footwear',
  jewellery: 'jewellery',
  jewelry: 'jewellery',
  accessories: 'accessories',
  accessory: 'accessories',
  handcrafted: 'handcrafted',
  'thrifted treasure': 'thrifted-treasure',
  'thrifted finds': 'thrifted-treasure',
  'small finds': 'thrifted-treasure',
  rental: 'rentals',
  rentals: 'rentals',
};

export function normalizeCategorySlug(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase().replace(/\s+/g, ' ');
  if (LEGACY_CATEGORY_ALIASES[lower]) {
    return LEGACY_CATEGORY_ALIASES[lower]!;
  }
  const slugified = lower.replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return LEGACY_CATEGORY_ALIASES[slugified] ?? slugified;
}

export function productMatchesCategorySlug(
  product: {
    category?: string | null;
    categories?: readonly string[] | null;
    subcategory?: string | null;
    categoryLabel?: string | null;
    categoryCode?: string | null;
  },
  targetSlug?: string | null,
): boolean {
  const target = normalizeCategorySlug(targetSlug);
  if (!target) return true;

  const productSlugs = new Set<string>();
  if (product.category) productSlugs.add(normalizeCategorySlug(product.category));
  if (Array.isArray(product.categories)) {
    for (const c of product.categories) {
      const normalized = normalizeCategorySlug(c);
      if (normalized) productSlugs.add(normalized);
    }
  }
  if (productSlugs.has(target)) return true;

  // Preserve non-destructive legacy discovery for kurti stored under ethnic-wear + Short/Long Kurti subcategory
  if (target === 'kurti') {
    const subLower = (product.subcategory ?? '').toLowerCase();
    const labelLower = (product.categoryLabel ?? '').toLowerCase();
    const codeUpper = (product.categoryCode ?? '').toUpperCase();
    return subLower.includes('kurti') || labelLower.includes('kurti') || codeUpper === 'KU';
  }
  if (target === 'ethnic-wear' && productSlugs.has('kurti')) {
    return false;
  }

  return false;
}

const INTERNAL_OR_CLASSIFICATION_TAGS = new Set([
  'thrift',
  'thrifted',
  'pre-loved',
  'preloved',
  "pre'loved",
  'brand new',
  'brand-new',
  'fresh find',
  'fresh-find',
  'handcrafted',
  'rental',
  'rentals',
  'internal',
  'admin',
  'draft',
  'staged',
  'drop-staged',
  'archived',
  'deleted',
  'missing',
  'need_attention',
  'booked',
  'sold',
  'sold_out',
]);

export function getCustomerVisibleProductTags(product: {
  tags?: readonly string[] | null;
  serialNumber?: string | null;
  categoryCode?: string | null;
}): string[] {
  if (!Array.isArray(product.tags) || product.tags.length === 0) return [];
  const serialUpper = (product.serialNumber ?? '').trim().toUpperCase();
  const codeUpper = (product.categoryCode ?? '').trim().toUpperCase();
  const seen = new Set<string>();
  const visible: string[] = [];

  for (const rawTag of product.tags) {
    const trimmed = typeof rawTag === 'string' ? rawTag.trim() : '';
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    const upper = trimmed.toUpperCase();
    if (
      INTERNAL_OR_CLASSIFICATION_TAGS.has(lower) ||
      lower.startsWith('internal:') ||
      lower.startsWith('admin:') ||
      lower.startsWith('crm:') ||
      (serialUpper && upper === serialUpper) ||
      (codeUpper && upper === codeUpper)
    ) {
      continue;
    }
    if (seen.has(lower)) continue;
    seen.add(lower);
    visible.push(trimmed);
  }

  return visible;
}

export type StockIndicatorTone = 'green' | 'amber' | 'red' | 'neutral';

export interface CustomerStockIndicator {
  tone: StockIndicatorTone;
  label: string;
  availableCount: number;
}

export function getCustomerStockIndicator(product: {
  stock?: number | null;
  status?: string | null;
  productType?: string | null;
  condition?: string | null;
}): CustomerStockIndicator {
  const status = (product.status ?? 'AVAILABLE').toUpperCase();
  const numericStock = Math.max(0, Number(product.stock ?? 0) || 0);

  if (status === 'SOLD' || status === 'SOLD_OUT' || status === 'ARCHIVED' || numericStock <= 0) {
    return { tone: 'neutral', label: 'Sold out', availableCount: 0 };
  }
  if (status === 'BOOKED') {
    return { tone: 'neutral', label: 'Booked / Reserved', availableCount: 0 };
  }
  if (numericStock === 1) {
    return {
      tone: 'red',
      label: isThriftedProduct(product) ? 'Only one available' : 'Only 1 left',
      availableCount: 1,
    };
  }
  if (numericStock === 2) {
    return {
      tone: 'amber',
      label: 'Limited stock — only 2 left',
      availableCount: 2,
    };
  }
  return {
    tone: 'green',
    label: 'In stock',
    availableCount: numericStock,
  };
}
