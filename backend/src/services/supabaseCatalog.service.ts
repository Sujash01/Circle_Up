import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseAdminClient } from './supabase.service.js';
import { logger } from '../config/logger.js';
import { NotFoundError, ServiceUnavailableError, BadRequestError, ConflictError } from '../errors/AppError.js';

function catalogDbError(
  safeMessage: string,
  error: { message?: string; code?: string } | null | undefined,
  code: 'DATABASE_ERROR' | 'DATABASE_UNAVAILABLE' = 'DATABASE_ERROR',
): ServiceUnavailableError {
  logger.error({ code: error?.code, message: error?.message }, safeMessage);
  return new ServiceUnavailableError(safeMessage, code);
}
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';
import {
  alignProductImageDetails,
  extractCategoryCodeFromSerial,
  HOMEPAGE_RAILS,
  isBrandNewProduct,
  isThriftedProduct,
  normalizeCategoryLabel,
  normalizeCategorySlug,
  normalizeExplicitSizeList,
  normalizePriceToPaise,
  normalizeProductCategories,
  productMatchesHomepageRail,
  sanitizeMeasurementsData,
  type HomepageRailId,
  type IProductItem,
  type ProductListQuery,
  type Product as ProductType,
} from '@circleup/shared';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const cleanFilterText = (value: string) => value.trim().replace(/[^a-zA-Z0-9\s-]/g, '').slice(0, 80);
const missingCatalogView = (error: { code: string } | null) =>
  error?.code === 'PGRST205' || error?.code === '42P01';

// Publicly visible statuses for storefront customers
export const PUBLIC_STOREFRONT_STATUSES = [
  'AVAILABLE',
  'ACTIVE',
  'PUBLISHED',
  'SOLD',
  'BOOKED',
  'EXCHANGE_BARTER',
  'RENT',
  'SOLD_OUT',
];

// Back-of-house internal statuses hidden from public shoppers
export const INTERNAL_HIDDEN_STATUSES = [
  'MISSING',
  'NEED_ATTENTION',
  'DRAFT',
  'ARCHIVED',
];

export async function generateUniqueSerialNumber(
  client: SupabaseClient,
  preferredPrefix = 'CU-'
): Promise<string> {
  const prefix = preferredPrefix.toUpperCase();
  const escapedIlikePrefix = prefix.replace(/[\\%_]/g, '\\$&');
  const serialQuery = client.from('products').select('serial_number');
  const { data, error } =
    typeof (serialQuery as { ilike?: unknown }).ilike === 'function'
      ? await serialQuery.ilike('serial_number', `${escapedIlikePrefix}%`).limit(1000)
      : await serialQuery;
  if (error) {
    throw catalogDbError('Failed to check existing serial numbers.', error, 'DATABASE_ERROR');
  }
  const existingSerials = new Set(
    (data || []).map((r) => String(r.serial_number || '').trim().toUpperCase())
  );

  const escapedPrefix = prefix.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  const regex = new RegExp(`^${escapedPrefix}(\\d+)$`, 'i');

  let maxNum = 0;
  for (const serial of existingSerials) {
    const match = serial.match(regex);
    if (match && match[1]) {
      const n = parseInt(match[1], 10);
      if (!isNaN(n) && n > maxNum) {
        maxNum = n;
      }
    }
  }

  // Also check standard CU-(\\d+) pattern if custom prefix had no numeric matches
  if (maxNum === 0 && prefix !== 'CU-') {
    for (const serial of existingSerials) {
      const match = serial.match(/^CU-(\d+)$/i);
      if (match && match[1]) {
        const n = parseInt(match[1], 10);
        if (!isNaN(n) && n > maxNum) maxNum = n;
      }
    }
  }

  let candidateNum = Math.max(maxNum + 1, 1);
  let candidate = `${prefix}${String(candidateNum).padStart(3, '0')}`;
  while (existingSerials.has(candidate.toUpperCase())) {
    candidateNum++;
    candidate = `${prefix}${String(candidateNum).padStart(3, '0')}`;
  }

  return candidate;
}

export async function generateUniqueSlug(
  client: SupabaseClient,
  baseText: string
): Promise<string> {
  const sanitized = baseText
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'product';

  const escapedSanitized = sanitized.replace(/[\\%_]/g, '\\$&');
  const slugQuery = client.from('products').select('slug');
  const { data, error } =
    typeof (slugQuery as { ilike?: unknown }).ilike === 'function'
      ? await slugQuery.ilike('slug', `${escapedSanitized}%`).limit(1000)
      : await slugQuery;
  if (error) {
    throw catalogDbError('Failed to check existing product slugs.', error, 'DATABASE_ERROR');
  }
  const existingSlugs = new Set(
    (data || []).map((r) => String(r.slug || '').trim().toLowerCase())
  );

  if (!existingSlugs.has(sanitized)) {
    return sanitized;
  }

  let counter = 1;
  let candidate = `${sanitized}-${counter}`;
  while (existingSlugs.has(candidate.toLowerCase())) {
    counter++;
    candidate = `${sanitized}-${counter}`;
  }
  return candidate;
}

function sanitizeVariants(rawVariants: unknown): ProductType['variants'] {
  if (!Array.isArray(rawVariants)) return [];
  const valid: ProductType['variants'] = [];
  for (const variant of rawVariants) {
    if (!variant || typeof variant !== 'object') continue;
    const rec = variant as Record<string, unknown>;
    const size = typeof rec.size === 'string' ? rec.size.trim() : '';
    const label = typeof rec.label === 'string' ? rec.label.trim() : size;
    if (!size && !label) continue;
    const rawMeas = sanitizeMeasurementsData(rec.measurements);
    valid.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `var-${valid.length}-${size.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      label: label || size,
      size: size || label,
      stock: Math.max(0, Math.floor(Number(rec.stock ?? 0) || 0)),
      ...(rec.priceOverride != null ? { priceOverride: normalizePriceToPaise(rec.priceOverride) } : {}),
      ...(Object.keys(rawMeas).length > 0 ? { measurements: rawMeas } : {}),
    });
  }
  return valid;
}

function buildProductRow(
  data: Partial<ProductType>,
  serialNumber: string,
  slug: string,
  categoryCode: string | undefined,
): Record<string, unknown> {
  const measurements = data.measurements;
  const rawMeasurementsData = (data as Partial<ProductType> & { measurementsData?: Record<string, string> }).measurementsData;
  const cleanedMeasData = sanitizeMeasurementsData(
    rawMeasurementsData || (typeof measurements === 'object' && measurements ? measurements : {}),
  );
  const cleanedSizes = normalizeExplicitSizeList(data.sizes);
  const cleanedVariants = sanitizeVariants(data.variants);
  return {
    serial_number: serialNumber,
    category_code: categoryCode || null,
    size_category: data.sizeCategory || null,
    measurements: typeof measurements === 'string' && measurements.trim() ? measurements.trim() : null,
    measurements_data: cleanedMeasData,
    maker_note: data.makerNote || null,
    name: data.name,
    slug,
    description: data.description || '',
    price: data.price !== undefined ? normalizePriceToPaise(data.price) : 0,
    original_price: data.originalPrice != null ? normalizePriceToPaise(data.originalPrice) : null,
    compare_at_price: data.compareAtPrice != null ? normalizePriceToPaise(data.compareAtPrice) : null,
    stock: data.stock ?? 1,
    images: Array.isArray(data.images) ? data.images : [],
    ...(Array.isArray(data.imageDetails)
      ? { image_details: alignProductImageDetails(data.images ?? [], data.imageDetails) }
      : {}),
    sizes: cleanedSizes,
    variants: cleanedVariants,
    ...normalizeProductCategories(data.category, data.categories),
    category_label: data.categoryLabel || (data.productType === 'Fresh Find' ? 'Brand New' : 'Small Finds'),
    subcategory: data.subcategory || '',
    product_type: data.productType || 'Pre-Loved',
    condition: data.condition || 'Gently Used',
    gender: data.gender || 'Unisex',
    badge: data.badge || null,
    sku: data.sku || serialNumber,
    seo_title: data.seoTitle || data.name,
    seo_description: data.seoDescription || data.description || '',
    tags: Array.isArray(data.tags) ? data.tags : ['thrift'],
    featured: Boolean(data.featured),
    chest_pick: Boolean(data.chestPick),
    is_new_arrival: Boolean(data.isNewArrival ?? true),
    status: data.status || 'PUBLISHED',
  };
}

/**
 * Maps a snake_case Supabase `public.products` row into the canonical camelCase `IProductItem`.
 * Guarantees zero fields are discarded.
 */
export function mapSupabaseRowToProductItem(row: Record<string, unknown>): IProductItem {
  const stock = typeof row.stock === 'number' ? row.stock : Number(row.stock ?? 0);
  const images = Array.isArray(row.images) ? (row.images as string[]).filter((u) => typeof u === 'string' && u.length > 0) : [];
  const rawSizes = Array.isArray(row.sizes) ? (row.sizes as string[]) : [];
  const sizes = normalizeExplicitSizeList(rawSizes);
  const tags = Array.isArray(row.tags)
    ? (row.tags as unknown[]).map((t) => String(t ?? '').trim()).filter(Boolean)
    : [];
  const rawSerial = String(row.serial_number || row.id || '').toUpperCase();
  const serialForCode = rawSerial.startsWith('CU-') ? rawSerial.slice(3) : rawSerial;
  const catCode =
    (row.category_code as string) ||
    (serialForCode ? extractCategoryCodeFromSerial(serialForCode) : undefined);
  const explicitVariants = sanitizeVariants(row.variants);
  const cleanedMeasData = sanitizeMeasurementsData(row.measurements_data);

  return {
    id: String(row.id),
    _id: String(row.id),
    serialNumber: rawSerial,
    categoryCode: catCode,
    sizeCategory: (row.size_category as string) || undefined,
    name: String(row.name || ''),
    slug: String(row.slug || ''),
    description: String(row.description || ''),
    price: normalizePriceToPaise(row.price),
    originalPrice: row.original_price != null ? normalizePriceToPaise(row.original_price) : undefined,
    compareAtPrice: row.compare_at_price != null ? normalizePriceToPaise(row.compare_at_price) : undefined,
    stock,
    images,
    imageDetails: Array.isArray(row.image_details) ? alignProductImageDetails(images, row.image_details) : undefined,
    sizes,
    variants:
      explicitVariants.length > 0
        ? explicitVariants
        : sizes.map((sz, idx) => ({
            id: `${rawSerial || 'var'}-${idx}-${sz.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
            label: sz,
            size: sz,
            stock: Math.floor(stock / sizes.length) + (idx < stock % sizes.length ? 1 : 0),
          })),
    ...normalizeProductCategories(
      String(row.category || ''),
      Array.isArray(row.categories) ? (row.categories as string[]) : undefined,
      '',
    ),
    categoryLabel: normalizeCategoryLabel(String(row.category_label || '')) || undefined,
    subcategory: (row.subcategory as string) || undefined,
    productType: (row.product_type as ProductType['productType']) ||
      (isBrandNewProduct({ condition: row.condition as string }) ? 'Fresh Find' : 'Pre-Loved'),
    condition: (row.condition as ProductType['condition']) || 'Gently Used',
    gender: (row.gender as ProductType['gender']) || 'Unisex',
    measurements:
      typeof row.measurements === 'string' && row.measurements.trim().length > 0
        ? row.measurements
        : undefined,
    measurementsData: Object.keys(cleanedMeasData).length > 0 ? cleanedMeasData : undefined,
    makerNote: (row.maker_note as string) || undefined,
    tags,
    featured: Boolean(row.featured),
    isNewArrival: Boolean(row.is_new_arrival),
    chestPick: Boolean(row.chest_pick),
    badge: (row.badge as string) || undefined,
    sku: (row.sku as string) || undefined,
    seoTitle: (row.seo_title as string) || undefined,
    seoDescription: (row.seo_description as string) || undefined,
    status: (row.status as ProductType['status']) || (stock > 0 ? 'AVAILABLE' : 'SOLD_OUT'),
    createdAt: row.created_at ? new Date(row.created_at as string).toISOString() : undefined,
    updatedAt: row.updated_at ? new Date(row.updated_at as string).toISOString() : undefined,
  };
}

async function getAnyProductRowByIdentifier(
  identifier: string,
  client: SupabaseClient,
): Promise<Record<string, unknown>> {
  const trimmed = identifier.trim();
  if (!trimmed) throw new NotFoundError('Product identifier is required.', 'PRODUCT_NOT_FOUND');
  if (UUID_REGEX.test(trimmed)) {
    const { data, error } = await client.from('products').select('*').eq('id', trimmed).maybeSingle();
    if (error) throw catalogDbError('Failed to retrieve product from catalog database.', error, 'DATABASE_UNAVAILABLE');
    if (data) return data;
    throw new NotFoundError('Product not found.', 'PRODUCT_NOT_FOUND');
  }
  const { data: bySerial, error: serialError } = await client
    .from('products').select('*').eq('serial_number', trimmed.toUpperCase()).maybeSingle();
  if (serialError) throw new ServiceUnavailableError(`Failed to retrieve product: ${serialError.message}`, 'DATABASE_UNAVAILABLE');
  if (bySerial) return bySerial;
  const { data: bySlug, error: slugError } = await client
    .from('products').select('*').eq('slug', trimmed.toLowerCase()).maybeSingle();
  if (slugError) throw new ServiceUnavailableError(`Failed to retrieve product: ${slugError.message}`, 'DATABASE_UNAVAILABLE');
  if (!bySlug) throw new NotFoundError(`Product not found for identifier "${identifier}".`, 'PRODUCT_NOT_FOUND');
  return bySlug;
}

async function getAnyProductByIdentifier(identifier: string, client: SupabaseClient): Promise<IProductItem> {
  return mapSupabaseRowToProductItem(await getAnyProductRowByIdentifier(identifier, client));
}

export const supabaseCatalogService = {
  /**
   * Public product listing with filtering, searching, sorting, and pagination.
   * Public shoppers can view available and sold items, but internal statuses are excluded.
   */
  async listProducts(query: ProductListQuery, clientOverride?: SupabaseClient) {
    const client = clientOverride || getSupabaseAdminClient();
    const { page, limit, skip } = parsePagination(query as { page?: unknown; limit?: unknown });

    const {
      category,
      subcategory,
      condition,
      gender,
      size,
      minPrice,
      maxPrice,
      inStockOnly,
      newArrivalsOnly,
      featuredOnly,
      search,
      sort = 'newest',
    } = query;

    const list = async (source: string) => {
      let dbQuery = client
        .from(source)
        .select(
          'id, serial_number, category_code, size_category, name, slug, price, original_price, compare_at_price, stock, images, image_details, sizes, variants, category, categories, category_label, subcategory, product_type, condition, gender, measurements, measurements_data, tags, featured, is_new_arrival, chest_pick, badge, status, created_at, updated_at',
          { count: 'exact' },
        );

      // 1. Storefront visibility gate: exclude internal back-of-house statuses
      if (inStockOnly) {
        dbQuery = dbQuery
          .gt('stock', 0)
          .in('status', ['AVAILABLE', 'ACTIVE', 'PUBLISHED']);
      } else {
        dbQuery = dbQuery.in('status', PUBLIC_STOREFRONT_STATUSES);
      }

      // 2. Category (matches primary category, multi-category membership, and canonical legacy aliases)
      if (category && category !== 'all') {
        const cleanCat = cleanFilterText(normalizeCategorySlug(category) || category);
        if (cleanCat === 'kurti') {
          dbQuery = dbQuery.or('category.eq.kurti,categories.cs.{kurti},subcategory.ilike.%kurti%,category_code.eq.KU');
        } else if (cleanCat === 'womens-bottomwear') {
          dbQuery = dbQuery.or('category.eq.womens-bottomwear,categories.cs.{womens-bottomwear},category.ilike.Women bottom%');
        } else if (cleanCat) {
          dbQuery = dbQuery.or(`category.eq.${cleanCat},categories.cs.{${cleanCat}}`);
        }
      }

      // 3. Subcategory
      if (subcategory && subcategory !== 'all') {
        dbQuery = dbQuery.ilike('subcategory', `%${subcategory.trim()}%`);
      }

      // 4. Condition
      if (condition && condition !== 'all') {
        dbQuery = dbQuery.eq('condition', condition);
      }

      // 5. Gender
      if (gender && gender !== 'all') {
        dbQuery = dbQuery.in('gender', [gender, 'Unisex']);
      }

      // 6. Size
      if (size && size !== 'all') {
        dbQuery = dbQuery.contains('sizes', [size]);
      }

      // 7. Price range
      if (typeof minPrice === 'number') {
        dbQuery = dbQuery.gte('price', minPrice);
      }
      if (typeof maxPrice === 'number') {
        dbQuery = dbQuery.lte('price', maxPrice);
      }

      // 9. Featured only
      if (featuredOnly) {
        dbQuery = dbQuery.eq('featured', true);
      }

      // 10. Search query across serial number, name, description, and subcategory
      if (search && search.trim()) {
        const q = cleanFilterText(search);
        if (q) {
          dbQuery = dbQuery.or(
            `name.ilike.%${q}%,serial_number.ilike.%${q}%,description.ilike.%${q}%,subcategory.ilike.%${q}%`
          );
        }
      }

      // 11. Sorting
      if (newArrivalsOnly) {
        dbQuery = dbQuery.order('drop_position');
      } else if (sort === 'oldest') {
        dbQuery = dbQuery.order('created_at', { ascending: true });
      } else if (sort === 'price-asc') {
        dbQuery = dbQuery.order('price', { ascending: true });
      } else if (sort === 'price-desc') {
        dbQuery = dbQuery.order('price', { ascending: false });
      } else {
        dbQuery = dbQuery.order('created_at', { ascending: false });
      }

      // 12. Pagination range
      dbQuery = dbQuery.range(skip, skip + limit - 1);

      return dbQuery;
    };

    const { data, error, count } = newArrivalsOnly
      ? await list('storefront_active_drop_products')
      : !search && ((category && category !== 'all') || featuredOnly)
        ? await list('storefront_curated_products')
        : await list('storefront_public_products');

    if (error && !(newArrivalsOnly && missingCatalogView(error))) {
      throw catalogDbError('Failed to query product catalogue.', error, 'DATABASE_UNAVAILABLE');
    }

    const products = (data || []).map(mapSupabaseRowToProductItem);
    const total = typeof count === 'number' ? count : products.length;
    const meta = buildPaginationMeta(page, limit, total);

    return {
      products,
      total,
      page,
      limit,
      totalPages: meta.totalPages,
      hasNext: meta.hasNext,
      hasPrev: page > 1,
      meta,
    };
  },

  /**
   * Fetches a single product by serialNumber, slug, or UUID id.
   */
  async getProductByIdentifier(identifier: string, clientOverride?: SupabaseClient): Promise<IProductItem> {
    const client = clientOverride || getSupabaseAdminClient();
    const trimmed = identifier.trim();

    if (!trimmed) {
      throw new NotFoundError('Product identifier is required', 'PRODUCT_NOT_FOUND');
    }

    let row: Record<string, unknown> | null = null;
    if (UUID_REGEX.test(trimmed)) {
      const { data, error } = await client.from('products').select('*').eq('id', trimmed).maybeSingle();
      if (error) throw catalogDbError('Failed to retrieve product from catalog database.', error, 'DATABASE_UNAVAILABLE');
      row = data;
    }
    if (!row) {
      const { data, error } = await client.from('products').select('*').eq('serial_number', trimmed.toUpperCase()).maybeSingle();
      if (error) throw catalogDbError('Failed to retrieve product from catalog database.', error, 'DATABASE_UNAVAILABLE');
      row = data;
    }
    if (!row) {
      const { data, error } = await client.from('products').select('*').eq('slug', trimmed.toLowerCase()).maybeSingle();
      if (error) throw catalogDbError('Failed to retrieve product from catalog database.', error, 'DATABASE_UNAVAILABLE');
      row = data;
    }
    if (!row) throw new NotFoundError(`Product not found for identifier "${identifier}"`, 'PRODUCT_NOT_FOUND');

    const status = String(row.status || '').toUpperCase();
    if (!PUBLIC_STOREFRONT_STATUSES.includes(status) || row.drop_staged === true || row.deleted_at != null) {
      throw new NotFoundError(
        `Product "${identifier}" is not currently available.`,
        'PRODUCT_NOT_FOUND'
      );
    }

    return mapSupabaseRowToProductItem(row);
  },

  /**
   * Retrieves related products in the same category, excluding the target product.
   */
  async getRelatedProducts(identifier: string, limit = 4, clientOverride?: SupabaseClient): Promise<IProductItem[]> {
    const client = clientOverride || getSupabaseAdminClient();
    const target = await this.getProductByIdentifier(identifier, clientOverride);

    const targetCategories = normalizeProductCategories(target.category, target.categories).categories
      .map((c) => cleanFilterText(c))
      .filter(Boolean);
    const relatedOr = targetCategories.flatMap((c) => [`category.eq.${c}`, `categories.cs.{${c}}`]).join(',');

    const query = client.from('storefront_public_products').select('*')
      .neq('id', target.id)
      .in('status', ['AVAILABLE', 'ACTIVE', 'PUBLISHED'])
      .order('created_at', { ascending: false })
      .limit(limit);
    const { data, error } = await (relatedOr ? query.or(relatedOr) : query);

    if (error) {
      throw catalogDbError('Failed to retrieve related products.', error, 'DATABASE_UNAVAILABLE');
    }

    const items = (data || []).map(mapSupabaseRowToProductItem);

    // If fewer than requested limit, backfill with general published products
    if (items.length < limit) {
      const remainingLimit = limit - items.length;
      const excludedIds = [target.id, ...items.map((it) => it.id)];
      const { data: fallbackData, error: fallbackError } = await client
        .from('storefront_public_products')
        .select('*')
        .not('id', 'in', `(${excludedIds.join(',')})`)
        .in('status', ['AVAILABLE', 'ACTIVE', 'PUBLISHED'])
        .order('created_at', { ascending: false })
        .limit(remainingLimit);

      if (fallbackError) throw new ServiceUnavailableError(`Failed to retrieve related products: ${fallbackError.message}`, 'DATABASE_UNAVAILABLE');
      if (fallbackData) items.push(...fallbackData.map(mapSupabaseRowToProductItem));
    }

    return items;
  },

  /**
   * Fetches 4-6 chest picks for 3D treasure chest on the homepage.
   */
  async findChestPicks(clientOverride?: SupabaseClient): Promise<IProductItem[]> {
    const client = clientOverride || getSupabaseAdminClient();

    // 1. Primary: explicitly tagged chest_pick = true
    const { data: chestData, error: chestError } = await client
      .from('storefront_curated_products')
      .select('*')
      .eq('chest_pick', true)
      .eq('product_type', 'Pre-Loved')
      .in('status', ['AVAILABLE', 'ACTIVE', 'PUBLISHED'])
      .order('created_at', { ascending: false })
      .limit(6);

    if (chestError) {
      throw new ServiceUnavailableError(
        `Failed to fetch chest picks: ${chestError.message}`,
        'DATABASE_UNAVAILABLE'
      );
    }

    const picks = (chestData || [])
      .map(mapSupabaseRowToProductItem)
      .filter(isThriftedProduct);
    if (picks.length > 0) {
      if (picks.length >= 6) {
        return picks.slice(0, 6);
      }
      // If 1-5 products are picked, pad remaining slots with active products not already in picks
      const existingIds = new Set(picks.map((p) => p.id));
      const remainingSlots = 6 - picks.length;
      const { data: fallbackData, error: fallbackError } = await client
        .from('storefront_curated_products')
        .select('*')
        .eq('product_type', 'Pre-Loved')
        .in('status', ['AVAILABLE', 'ACTIVE', 'PUBLISHED'])
        .order('featured', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(remainingSlots + picks.length);

      if (fallbackError) throw new ServiceUnavailableError(`Failed to retrieve chest picks: ${fallbackError.message}`, 'DATABASE_UNAVAILABLE');
      const extra = (fallbackData || [])
        .map(mapSupabaseRowToProductItem)
        .filter((p) => isThriftedProduct(p) && !existingIds.has(p.id))
        .slice(0, remainingSlots);

      return [...picks, ...extra];
    }

    // 2. Fallback: featured active products if zero explicitly tagged
    const { data: featuredData, error: featuredError } = await client
      .from('storefront_curated_products')
      .select('*')
      .eq('product_type', 'Pre-Loved')
      .in('status', ['AVAILABLE', 'ACTIVE', 'PUBLISHED'])
      .order('featured', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(6);

    if (featuredError) throw new ServiceUnavailableError(`Failed to retrieve featured products: ${featuredError.message}`, 'DATABASE_UNAVAILABLE');
    return (featuredData || [])
      .map(mapSupabaseRowToProductItem)
      .filter(isThriftedProduct);
  },

  /**
   * Fetches one of the classified home product sections using the persisted product type.
   */
  async findHomepageProductsByType(
    productType: 'Fresh Find' | 'Pre-Loved',
    limit = 4,
    clientOverride?: SupabaseClient,
  ): Promise<IProductItem[]> {
    const client = clientOverride || getSupabaseAdminClient();
    let query = client.from('storefront_curated_products').select('*');
    if (productType === 'Pre-Loved') {
      query = query.eq('product_type', productType);
    } else {
      query = query.or(
        'product_type.in.("Fresh Find","Handcrafted"),and(product_type.is.null,condition.in.("Brand New","New With Tags","New Without Tags"))',
      );
    }
    const fetchLimit = productType === 'Fresh Find' ? Math.max(limit * 5, 20) : limit;
    const { data, error } = await query
      .in('status', ['AVAILABLE', 'ACTIVE', 'PUBLISHED'])
      .order('created_at', { ascending: false })
      .limit(fetchLimit);

    if (error) {
      throw catalogDbError('Failed to fetch classified homepage products.', error, 'DATABASE_UNAVAILABLE');
    }

    return (data || [])
      .map(mapSupabaseRowToProductItem)
      .filter((product) => productType === 'Pre-Loved'
        ? isThriftedProduct(product)
        : product.productType === 'Fresh Find' && isBrandNewProduct(product))
      .slice(0, limit);
  },

  /**
   * Fetches collection row products for homepage sections (ready-to-wear, handbags).
   * Supports primary + secondary categories and enforces rail-specific scoping.
   */
  async findCollectionRow(categoryOrRailId: string, limit = 4, clientOverride?: SupabaseClient): Promise<IProductItem[]> {
    const client = clientOverride || getSupabaseAdminClient();
    const isRailId = categoryOrRailId in HOMEPAGE_RAILS;
    const rail = isRailId ? HOMEPAGE_RAILS[categoryOrRailId as HomepageRailId] : null;
    const targetCategories = rail
      ? rail.categories.map((c) => cleanFilterText(c)).filter(Boolean)
      : [cleanFilterText(categoryOrRailId)].filter(Boolean);

    if (targetCategories.length === 0) {
      return [];
    }

    const orClauses = targetCategories.flatMap((c) => [`category.eq.${c}`, `categories.cs.{${c}}`]).join(',');
    const fetchLimit = rail ? Math.max(limit * 25, 100) : limit;

    const { data, error } = await client
      .from('storefront_curated_products')
      .select('*')
      .or(orClauses)
      .in('status', ['AVAILABLE', 'ACTIVE', 'PUBLISHED'])
      .order('is_new_arrival', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(fetchLimit);

    if (error) {
      throw catalogDbError('Failed to fetch collection row.', error, 'DATABASE_UNAVAILABLE');
    }

    const mapped = (data || []).map(mapSupabaseRowToProductItem);
    if (rail) {
      return mapped.filter((p) => productMatchesHomepageRail(p, rail.id)).slice(0, limit);
    }
    return mapped.slice(0, limit);
  },

  /**
   * Admin product listing. Supports viewing all statuses (DRAFT, ARCHIVED, etc.)
   */
  async listAdminProducts(
    query: ProductListQuery & { status?: string; includeArchived?: boolean; includeDeleted?: boolean },
    clientOverride?: SupabaseClient
  ) {
    const client = clientOverride || getSupabaseAdminClient();
    const page = Math.max(Number(query.page || 1), 1);
    const limit = Math.min(Math.max(Number(query.limit || 20), 1), 100);
    const skip = (page - 1) * limit;

    let dbQuery = client
      .from('products')
      .select(
        'id, serial_number, category_code, size_category, name, slug, price, original_price, compare_at_price, stock, images, image_details, sizes, variants, category, categories, category_label, subcategory, product_type, condition, gender, featured, chest_pick, is_new_arrival, badge, tags, status, created_at, updated_at, drop_staged',
        { count: 'exact' },
      );

    if (!query.includeArchived && !query.includeDeleted) {
      dbQuery = dbQuery.neq('status', 'ARCHIVED');
    }

    if (query.status && query.status !== 'ALL') {
      const upperStatus = query.status.trim().toUpperCase();
      if (upperStatus === 'AVAILABLE') {
        dbQuery = dbQuery.in('status', ['AVAILABLE', 'ACTIVE', 'PUBLISHED']);
      } else if (upperStatus === 'SOLD') {
        dbQuery = dbQuery.or('status.eq.SOLD,status.eq.SOLD_OUT,stock.lte.0');
      } else {
        dbQuery = dbQuery.eq('status', upperStatus);
      }
    }

    if (query.category && query.category !== 'all' && query.category !== 'ALL') {
      const cleanCat = cleanFilterText(normalizeCategorySlug(query.category) || query.category);
      if (cleanCat === 'kurti') {
        dbQuery = dbQuery.or('category.eq.kurti,categories.cs.{kurti},subcategory.ilike.%kurti%,category_code.eq.KU');
      } else if (cleanCat === 'womens-bottomwear') {
        dbQuery = dbQuery.or('category.eq.womens-bottomwear,categories.cs.{womens-bottomwear},category.ilike.Women bottom%');
      } else if (cleanCat) {
        dbQuery = dbQuery.or(`category.eq.${cleanCat},categories.cs.{${cleanCat}}`);
      }
    }

    if (query.search && query.search.trim()) {
      const q = cleanFilterText(query.search);
      if (q) {
        dbQuery = dbQuery.or(
          `name.ilike.%${q}%,serial_number.ilike.%${q}%,slug.ilike.%${q}%,category_code.ilike.%${q}%,subcategory.ilike.%${q}%`
        );
      }
    }

    if (query.sort === 'oldest') {
      dbQuery = dbQuery.order('created_at', { ascending: true });
    } else if (query.sort === 'price-asc') {
      dbQuery = dbQuery.order('price', { ascending: true });
    } else if (query.sort === 'price-desc') {
      dbQuery = dbQuery.order('price', { ascending: false });
    } else if (query.sort === 'stock-asc') {
      dbQuery = dbQuery.order('stock', { ascending: true });
    } else if (query.sort === 'stock-desc') {
      dbQuery = dbQuery.order('stock', { ascending: false });
    } else if (query.sort === 'name-asc') {
      dbQuery = dbQuery.order('name', { ascending: true });
    } else {
      dbQuery = dbQuery.order('created_at', { ascending: false });
    }
    dbQuery = dbQuery.range(skip, skip + limit - 1);

    const { data, error, count } = await dbQuery;

    if (error) {
      throw catalogDbError('Failed to retrieve admin products.', error, 'DATABASE_UNAVAILABLE');
    }

    const products = (data || []).map((row) => ({
      ...mapSupabaseRowToProductItem(row),
      dropStaged: row.drop_staged === true,
    }));
    const total = typeof count === 'number' ? count : products.length;

    return {
      products,
      total,
      page,
      limit,
    };
  },

  /**
   * Admin product creation in Supabase.
   */
  async createProduct(
    data: Partial<ProductType>,
    clientOverride?: SupabaseClient,
    options?: { stageForDrop: boolean },
  ): Promise<IProductItem> {
    const client = clientOverride || getSupabaseAdminClient();

    if (!data.name) throw new BadRequestError('Product name is required.', 'NAME_REQUIRED');
    if (typeof data.price !== 'number' || !Number.isSafeInteger(data.price) || data.price < 0) {
      throw new BadRequestError('Valid product price in paise is required.', 'INVALID_PRICE');
    }
    if (data.stock !== undefined && (!Number.isInteger(data.stock) || data.stock < 0)) {
      throw new BadRequestError('Valid non-negative product stock is required.', 'INVALID_STOCK');
    }

    const rawSerial = data.serialNumber?.trim().toUpperCase() || '';
    const isBarePrefix = /^[A-Z0-9]{1,8}(?:-[A-Z0-9]{1,8})*[-_]$/.test(rawSerial);
    const autoGenerateSerial = !rawSerial || isBarePrefix;
    const preferredPrefix = isBarePrefix ? rawSerial : 'CU-';
    const maxAttempts = autoGenerateSerial ? 3 : 1;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const serialNumber = autoGenerateSerial
        ? await generateUniqueSerialNumber(client, preferredPrefix)
        : rawSerial;

      const slug =
        data.slug?.trim().toLowerCase() ||
        `${data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${serialNumber.toLowerCase()}`;

      const catCode = data.categoryCode || extractCategoryCodeFromSerial(serialNumber);

      const rowToInsert = buildProductRow(data, serialNumber, slug, catCode);
      if (options?.stageForDrop) {
        rowToInsert.status = 'DRAFT';
        rowToInsert.drop_staged = true;
      }

      const { data: inserted, error } = await client
        .from('products')
        .insert(rowToInsert)
        .select('*')
        .single();

      if (!error) {
        return mapSupabaseRowToProductItem(inserted);
      }

      if (error.code === '23505') {
        if (autoGenerateSerial && attempt < maxAttempts - 1) {
          continue;
        }
        throw new BadRequestError('Serial number or slug already in use.', 'DUPLICATE_PRODUCT');
      }
      throw catalogDbError('Failed to create product in catalog database.', error, 'DATABASE_ERROR');
    }

    throw new BadRequestError('Serial number or slug already in use.', 'DUPLICATE_PRODUCT');
  },

  /** Seeds only the supplied products and reports failure if Supabase did not persist them. */
  async seedProducts(products: Array<Partial<ProductType>>, clientOverride?: SupabaseClient): Promise<number> {
    const client = clientOverride || getSupabaseAdminClient();
    if (products.length === 0) return 0;
    const rows = products.map((product, index) => {
      if (!product.name || typeof product.price !== 'number' || !Number.isSafeInteger(product.price) || product.price < 0) {
        throw new BadRequestError(`Seed product at position ${index + 1} has invalid name or price.`, 'INVALID_PRODUCT');
      }
      const serial = product.serialNumber?.trim().toUpperCase();
      if (!serial) throw new BadRequestError(`Seed product at position ${index + 1} has no serial number.`, 'INVALID_SERIAL_NUMBER');
      const slug = product.slug?.trim().toLowerCase() || `${product.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${serial.toLowerCase()}`;
      return buildProductRow(product, serial, slug, product.categoryCode || extractCategoryCodeFromSerial(serial));
    });
    const { data, error } = await client
      .from('products')
      .upsert(rows, { onConflict: 'serial_number' })
      .select('id');
    if (error) {
      throw catalogDbError('Failed to seed products in catalog database.', error, 'DATABASE_ERROR');
    }
    if (!Array.isArray(data) || data.length !== rows.length) {
      throw new ServiceUnavailableError('Supabase did not confirm persistence of every seed product.', 'DATABASE_ERROR');
    }
    return data.length;
  },

  /**
   * Admin product update in Supabase.
   */
  async updateProduct(id: string, updates: Partial<ProductType>, clientOverride?: SupabaseClient): Promise<IProductItem> {
    const client = clientOverride || getSupabaseAdminClient();
    const trimmed = id.trim();

    const rowUpdates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    if (updates.name !== undefined) rowUpdates.name = updates.name;
    if (updates.slug !== undefined) rowUpdates.slug = updates.slug;
    if (updates.description !== undefined) rowUpdates.description = updates.description;
    if (updates.price !== undefined) rowUpdates.price = normalizePriceToPaise(updates.price);
    if (updates.originalPrice !== undefined) rowUpdates.original_price = updates.originalPrice != null ? normalizePriceToPaise(updates.originalPrice) : null;
    if (updates.compareAtPrice !== undefined) rowUpdates.compare_at_price = updates.compareAtPrice != null ? normalizePriceToPaise(updates.compareAtPrice) : null;
    if (updates.stock !== undefined) {
      rowUpdates.stock = updates.stock;
    }
    if (updates.images !== undefined) rowUpdates.images = updates.images;
    if (updates.sizes !== undefined) rowUpdates.sizes = normalizeExplicitSizeList(updates.sizes);
    if (updates.variants !== undefined) rowUpdates.variants = sanitizeVariants(updates.variants);
    if (updates.category !== undefined || updates.categories !== undefined) {
      const normalized = normalizeProductCategories(updates.category, updates.categories);
      rowUpdates.category = normalized.category;
      rowUpdates.categories = normalized.categories;
    }
    if (updates.categoryLabel !== undefined) rowUpdates.category_label = updates.categoryLabel || null;
    if (updates.categoryCode !== undefined) rowUpdates.category_code = updates.categoryCode || null;
    if (updates.sizeCategory !== undefined) rowUpdates.size_category = updates.sizeCategory || null;
    if (updates.measurements !== undefined) {
      rowUpdates.measurements = typeof updates.measurements === 'string' && updates.measurements.trim() ? updates.measurements.trim() : null;
      if (typeof updates.measurements === 'object' && updates.measurements !== null) {
        rowUpdates.measurements_data = sanitizeMeasurementsData(updates.measurements);
      }
    }
    if (updates.measurementsData !== undefined) rowUpdates.measurements_data = sanitizeMeasurementsData(updates.measurementsData);
    if (updates.makerNote !== undefined) rowUpdates.maker_note = updates.makerNote;
    if (updates.subcategory !== undefined) rowUpdates.subcategory = updates.subcategory;
    if (updates.productType !== undefined) rowUpdates.product_type = updates.productType;
    if (updates.condition !== undefined) rowUpdates.condition = updates.condition;
    if (updates.gender !== undefined) rowUpdates.gender = updates.gender;
    if (updates.badge !== undefined) rowUpdates.badge = updates.badge;
    if (updates.sku !== undefined) rowUpdates.sku = updates.sku;
    if (updates.seoTitle !== undefined) rowUpdates.seo_title = updates.seoTitle;
    if (updates.seoDescription !== undefined) rowUpdates.seo_description = updates.seoDescription;
    if (updates.tags !== undefined) rowUpdates.tags = updates.tags;
    if (updates.featured !== undefined) rowUpdates.featured = updates.featured;
    if (updates.chestPick !== undefined) rowUpdates.chest_pick = updates.chestPick;
    if (updates.isNewArrival !== undefined) rowUpdates.is_new_arrival = updates.isNewArrival;
    if (updates.status !== undefined) rowUpdates.status = updates.status;
    if (updates.serialNumber !== undefined && updates.serialNumber.trim()) {
      rowUpdates.serial_number = updates.serialNumber.trim().toUpperCase();
      if (updates.categoryCode === undefined) {
        const derivedCode = extractCategoryCodeFromSerial(rowUpdates.serial_number as string);
        if (derivedCode) rowUpdates.category_code = derivedCode;
      }
    }

    const existingRow = await getAnyProductRowByIdentifier(trimmed, client);
    const existing = mapSupabaseRowToProductItem(existingRow);
    const variants = updates.variants ?? existingRow.variants;
    if (updates.sizeCategory === 'none' && updates.measurements === null && Array.isArray(variants) && variants.length) {
      rowUpdates.variants = variants.map((variant: unknown) => {
        if (!variant || typeof variant !== 'object' || !('measurements' in variant)) return variant;
        const { measurements: _measurements, ...rest } = variant;
        return rest;
      });
    }
    const changesImages = updates.images !== undefined || updates.imageDetails !== undefined;
    const hadImageDetails = Array.isArray(existingRow.image_details) && existingRow.image_details.length > 0;
    if (updates.imageDetails !== undefined || (updates.images !== undefined && hadImageDetails)) {
      rowUpdates.image_details = alignProductImageDetails(updates.images ?? existing.images, [
        ...(updates.imageDetails ?? []),
        ...(existing.imageDetails ?? []),
      ]);
    }
    if (updates.variants?.length && updates.stock === undefined) {
      rowUpdates.stock = updates.variants.reduce((sum, v) => sum + Math.max(0, Number(v.stock ?? 0)), 0);
    }
    const effectiveStock = rowUpdates.stock !== undefined ? Number(rowUpdates.stock) : updates.stock;
    if (effectiveStock !== undefined) {
      rowUpdates.stock = effectiveStock;
      if (effectiveStock === 0 && updates.status === undefined && ['ACTIVE', 'AVAILABLE', 'PUBLISHED'].includes(existing.status)) {
        rowUpdates.status = 'SOLD_OUT';
      } else if (effectiveStock > 0 && updates.status === undefined && existing.status === 'SOLD_OUT') {
        rowUpdates.status = 'ACTIVE';
      }
    }
    if (existingRow.drop_staged && rowUpdates.status && !['DRAFT', 'ARCHIVED', 'MISSING', 'NEED_ATTENTION'].includes(String(rowUpdates.status))) {
      throw new ConflictError('This product will go live when its drop is published.', 'DROP_PRODUCT_STAGED');
    }
    if (updates.status && ['AVAILABLE', 'PUBLISHED', 'ACTIVE'].includes(updates.status) && (effectiveStock ?? existing.stock) === 0) {
      throw new ConflictError('Restock this product before making it available.', 'INVENTORY_CONFLICT');
    }
    const query = client.from('products').update(rowUpdates).eq('id', existing.id);
    const changesStock = updates.stock !== undefined || updates.variants !== undefined;
    const checksVersion = (changesStock || updates.status !== undefined || changesImages || rowUpdates.variants !== undefined) && typeof existingRow.updated_at === 'string';
    if (checksVersion) {
      query.eq('updated_at', existingRow.updated_at);
    }
    const { data: updated, error } = await query.select('*').maybeSingle();

    if (error) {
      if (error.code === '23505') throw new BadRequestError('Serial number or slug already in use.', 'DUPLICATE_PRODUCT');
      if (error.message === 'DROP_PRODUCT_STAGED') throw new ConflictError('This product will go live when its drop is published.', 'DROP_PRODUCT_STAGED');
      if (error.code === '23514' && /variant stock|active reservation|product stock/i.test(error.message)) {
        throw new ConflictError(error.message, 'INVENTORY_CONFLICT');
      }
      throw new ServiceUnavailableError('Failed to update product in catalog database.', 'DATABASE_ERROR');
    }
    if (!updated && changesStock) {
      throw new ConflictError('Stock changed while saving this product. Reload it and retry.', 'INVENTORY_CONFLICT');
    }
    if (!updated && checksVersion) {
      throw new ConflictError('This product changed while saving. Reload it and retry.', 'PRODUCT_UPDATE_CONFLICT');
    }
    if (!updated) throw new NotFoundError(`Product "${id}" not found.`, 'PRODUCT_NOT_FOUND');
    return mapSupabaseRowToProductItem(updated);
  },

  /**
   * Fetches an authoritative admin product item by UUID, serialNumber, or slug,
   * without suppressing internal or hidden statuses (DRAFT, ARCHIVED, NEED_ATTENTION, MISSING).
   */
  async getAdminProduct(identifier: string, clientOverride?: SupabaseClient): Promise<IProductItem> {
    const client = clientOverride || getSupabaseAdminClient();
    return getAnyProductByIdentifier(identifier, client);
  },

  /**
   * Duplicates an existing product with a fresh unique serial number, unique slug, and DRAFT status.
   */
  async duplicateProduct(id: string, clientOverride?: SupabaseClient): Promise<IProductItem> {
    const client = clientOverride || getSupabaseAdminClient();
    const source = await this.getAdminProduct(id, client);

    let preferredPrefix = 'CU-';
    const prefixMatch = source.serialNumber?.match(/^(.*[A-Za-z_-]+)(\d+)$/);
    if (prefixMatch && prefixMatch[1]) {
      preferredPrefix = prefixMatch[1];
    }

    const newSerial = await generateUniqueSerialNumber(client, preferredPrefix);
    const newName = `${source.name} (Copy)`;
    const baseSlugText = `${source.name}-copy-${newSerial}`;
    const newSlug = await generateUniqueSlug(client, baseSlugText);

    const rowData: Partial<ProductType> = {
      name: newName,
      serialNumber: newSerial,
      slug: newSlug,
      description: source.description || '',
      price: source.price,
      originalPrice: source.originalPrice,
      compareAtPrice: source.compareAtPrice,
      stock: Array.isArray(source.variants) && source.variants.length > 0 ? source.variants.length : 1,
      status: 'DRAFT',
      category: source.category,
      categories: source.categories,
      categoryLabel: source.categoryLabel,
      categoryCode: source.categoryCode,
      sizeCategory: source.sizeCategory,
      subcategory: source.subcategory,
      productType: source.productType,
      condition: source.condition,
      gender: source.gender,
      images: Array.isArray(source.images) ? [...source.images] : [],
      imageDetails: Array.isArray(source.imageDetails) ? [...source.imageDetails] : undefined,
      sizes: Array.isArray(source.sizes) ? [...source.sizes] : [],
      variants: Array.isArray(source.variants)
        ? source.variants.map((v, idx) => ({
          ...v,
          id: `${newSerial.toLowerCase()}-var-${idx}`,
          stock: 1,
        }))
        : [],
      measurements: source.measurements,
      measurementsData: source.measurementsData ? { ...source.measurementsData } : undefined,
      makerNote: source.makerNote,
      tags: Array.isArray(source.tags) ? [...source.tags] : [],
      featured: false,
      isNewArrival: false,
      chestPick: false,
      badge: source.badge,
      sku: newSerial,
      seoTitle: source.seoTitle ? `${source.seoTitle} (Copy)` : undefined,
      seoDescription: source.seoDescription,
    };

    return this.createProduct(rowData, client);
  },

  /**
   * Soft deletes a product by archiving it.
   */
  async softDeleteProduct(id: string, clientOverride?: SupabaseClient): Promise<{ message: string }> {
    const client = clientOverride || getSupabaseAdminClient();
    const product = await this.updateProduct(id, { status: 'ARCHIVED' }, client);
    return { message: `Product ${product.serialNumber} soft-deleted successfully.` };
  },

  async restoreProduct(id: string, clientOverride?: SupabaseClient): Promise<{ message: string }> {
    const client = clientOverride || getSupabaseAdminClient();
    try {
      const product = await this.updateProduct(id, { status: 'PUBLISHED' }, client);
      return { message: `Product ${product.serialNumber} restored successfully.` };
    } catch (error) {
      if (!(error instanceof ConflictError) || error.code !== 'DROP_PRODUCT_STAGED') throw error;
      const product = await this.updateProduct(id, { status: 'DRAFT' }, client);
      return { message: `Product ${product.serialNumber} restored as a private draft.` };
    }
  },

  /**
   * Bulk action on multiple product IDs or serial numbers.
   */
  async bulkAction(
    action: 'publish' | 'unpublish' | 'archive' | 'changeCategory' | 'delete',
    ids: string[],
    payload?: { category?: string },
    clientOverride?: SupabaseClient
  ): Promise<{ modifiedCount: number }> {
    const client = clientOverride || getSupabaseAdminClient();
    if (!ids || ids.length === 0) return { modifiedCount: 0 };
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (action === 'publish') update.status = 'PUBLISHED';
    else if (action === 'unpublish') update.status = 'DRAFT';
    else if (action === 'archive' || action === 'delete') update.status = 'ARCHIVED';
    else if (action === 'changeCategory' && payload?.category) update.category = payload.category;
    const uuids = ids.filter((value) => UUID_REGEX.test(value.trim()));
    const serials = ids.filter((value) => !UUID_REGEX.test(value.trim())).map((value) => value.trim().toUpperCase());
    let modifiedCount = 0;
    if (uuids.length) {
      const { data, error } = await client.from('products').update(update).in('id', uuids).select('id');
      if (error?.message === 'DROP_PRODUCT_STAGED') throw new ConflictError('A selected product is staged for a future drop.', 'DROP_PRODUCT_STAGED');
      if (error) throw catalogDbError('Failed to bulk update products.', error, 'DATABASE_ERROR');
      modifiedCount += data?.length || 0;
    }
    if (serials.length) {
      const { data, error } = await client.from('products').update(update).in('serial_number', serials).select('id');
      if (error?.message === 'DROP_PRODUCT_STAGED') throw new ConflictError('A selected product is staged for a future drop.', 'DROP_PRODUCT_STAGED');
      if (error) throw catalogDbError('Failed to bulk update products.', error, 'DATABASE_ERROR');
      modifiedCount += data?.length || 0;
    }
    return { modifiedCount };
  },

  /** Permanently deletes only when no order item references the product. */
  async permanentDeleteProduct(
    id: string,
    clientOverride?: SupabaseClient,
  ): Promise<{ message: string; archivedForDrop?: true }> {
    const client = clientOverride || getSupabaseAdminClient();
    const product = await getAnyProductByIdentifier(id, client);
    const archiveForDrop = async () => {
      if (product.status !== 'ARCHIVED') await this.softDeleteProduct(product.id ?? product.serialNumber, client);
      return { message: `Product ${product.serialNumber} archived to preserve its drop history.`, archivedForDrop: true as const };
    };
    const { data, error } = await client.rpc('delete_product_if_unordered', { p_product_id: product.id });
    if (error) {
      if (error.code === '23503' && error.message?.includes('drop_products_product_id_fkey')) {
        return archiveForDrop();
      }
      if (error.code === '23503' || error.message?.includes('PRODUCT_IN_ORDERS')) {
        throw new BadRequestError(`Cannot permanently delete product ${product.serialNumber} because it exists in existing orders. Soft-delete (archive) instead to preserve customer audit trail.`, 'PRODUCT_IN_ORDERS');
      }
      if (error.code === 'P0002' || error.message?.includes('PRODUCT_NOT_FOUND')) {
        throw new NotFoundError(`Product "${id}" not found.`, 'PRODUCT_NOT_FOUND');
      }

      const isMissingRpc =
        error.code === 'PGRST202' ||
        error.message?.includes('schema cache') ||
        error.message?.includes('delete_product_if_unordered') ||
        error.message?.includes('does not exist');

      if (isMissingRpc) {
        // Safe fallback when RPC is not in schema cache:
        // 1. Verify product has no references in order_items (by product_id or serial_number)
        const { data: orderRefs, error: orderCheckErr } = await client
          .from('order_items')
          .select('id')
          .or(`product_id.eq.${product.id},serial_number.ilike.${product.serialNumber.trim()}`)
          .limit(1);

        if (orderCheckErr) {
          throw new ServiceUnavailableError(`Failed to verify product order history: ${orderCheckErr.message}`, 'DATABASE_ERROR');
        }

        if (orderRefs && orderRefs.length > 0) {
          throw new BadRequestError(
            `Cannot permanently delete product ${product.serialNumber} because it exists in existing orders. Soft-delete (archive) instead to preserve customer audit trail.`,
            'PRODUCT_IN_ORDERS',
          );
        }

        // 2. Verify product has no active stock reservations
        const { data: reservationRefs, error: resCheckErr } = await client
          .from('stock_reservations')
          .select('id')
          .eq('product_id', product.id)
          .limit(1);

        if (!resCheckErr && reservationRefs && reservationRefs.length > 0) {
          throw new BadRequestError(
            `Cannot permanently delete product ${product.serialNumber} because it is referenced in stock reservations.`,
            'PRODUCT_IN_ORDERS',
          );
        }

        // 3. Atomically delete the row from products
        const { data: deleted, error: delErr } = await client
          .from('products')
          .delete()
          .eq('id', product.id)
          .select('id, serial_number');

        if (delErr) {
          if (delErr.code === '23503' && delErr.message?.includes('drop_products_product_id_fkey')) {
            return archiveForDrop();
          }
          if (delErr.code === '23503') {
            throw new BadRequestError(
              `Cannot permanently delete product ${product.serialNumber} because it is referenced by existing orders.`,
              'PRODUCT_IN_ORDERS',
            );
          }
          throw new ServiceUnavailableError(`Failed to delete product: ${delErr.message}`, 'DATABASE_ERROR');
        }

        if (!deleted || deleted.length === 0) {
          throw new NotFoundError(`Product "${id}" not found.`, 'PRODUCT_NOT_FOUND');
        }

        return { message: `Product ${product.serialNumber} permanently removed.` };
      }

      throw catalogDbError('Failed to delete product from catalog database.', error, 'DATABASE_ERROR');
    }
    if (!Array.isArray(data) || data.length !== 1) {
      throw new ServiceUnavailableError('Supabase did not confirm product deletion.', 'DATABASE_ERROR');
    }
    return { message: `Product ${product.serialNumber} permanently removed.` };
  },

  /** Retrieves item counts by category for active/published products. */
  async getCategoryCounts(clientOverride?: SupabaseClient): Promise<Map<string, number>> {
    const client = clientOverride || getSupabaseAdminClient();
    const countMap = new Map<string, number>();
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await client.from('storefront_curated_products').select('category, categories, subcategory, category_code')
        .in('status', ['AVAILABLE', 'ACTIVE', 'PUBLISHED']).range(offset, offset + pageSize - 1);
      if (error) throw catalogDbError('Failed to fetch category counts.', error, 'DATABASE_ERROR');
      for (const row of data || []) {
        const cats = normalizeProductCategories(
          (row.category as string) || '',
          Array.isArray(row.categories) ? (row.categories as string[]) : undefined,
          '',
        ).categories;
        const countedForRow = new Set<string>();
        for (const cat of cats) {
          const slug = normalizeCategorySlug(cat) || cat;
          if (slug && !countedForRow.has(slug)) {
            countedForRow.add(slug);
            countMap.set(slug, (countMap.get(slug) || 0) + 1);
          }
        }
        const sub = String(row.subcategory || '').toLowerCase();
        const code = String(row.category_code || '').toUpperCase();
        if ((sub.includes('kurti') || code === 'KU') && !countedForRow.has('kurti')) {
          countMap.set('kurti', (countMap.get('kurti') || 0) + 1);
        }
      }
      if (!data || data.length < pageSize) break;
    }
    return countMap;
  },

  /**
   * Retrieves active/published products formatted for search ranking.
   */
  async searchCatalogItems(clientOverride?: SupabaseClient) {
    const client = clientOverride || getSupabaseAdminClient();
    const rows: Array<Record<string, unknown>> = [];
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await client
        .from('storefront_public_products')
        .select('id, serial_number, name, description, slug, category, category_label, price, images, tags, subcategory')
        .in('status', ['AVAILABLE', 'ACTIVE', 'PUBLISHED'])
        .range(offset, offset + pageSize - 1);
      if (error) throw catalogDbError('Failed to fetch products for search.', error, 'DATABASE_ERROR');
      rows.push(...(data || []) as Array<Record<string, unknown>>);
      if (!data || data.length < pageSize) break;
    }
    return rows.map((row) => ({
      id: String(row.id),
      serialNumber: String(row.serial_number || ''),
      name: String(row.name || ''),
      description: String(row.description || ''),
      slug: String(row.slug || ''),
      category: String(row.category || ''),
      categoryLabel: normalizeCategoryLabel(String(row.category_label || '')) || undefined,
      price: Number(row.price || 0),
      images: Array.isArray(row.images) ? (row.images as string[]) : [],
      tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
      subcategory: (row.subcategory as string) || undefined,
    }));
  },

  /**
   * Restores product stock (e.g. after order cancellation).
   */
  async restoreStock(serialNumber: string, quantity: number, clientOverride?: SupabaseClient): Promise<void> {
    const client = clientOverride || getSupabaseAdminClient();
    const product = await this.getProductByIdentifier(serialNumber, client);
    const newStock = product.stock + quantity;
    const targetId = product.id || product.serialNumber;
    await this.updateProduct(targetId, { stock: newStock, status: 'ACTIVE' }, client);
  },
};
