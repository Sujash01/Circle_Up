import { useEffect, useState } from 'react';
import { CATEGORIES, CATEGORY_MAP } from '@/data/categories';
import { normalizeCategoryLabel, type ActiveDrop } from '@circleup/shared';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import { apiClient } from '@/services/apiClient';
import { clearStorefrontCache } from '@/services/storefrontApi';
import {
  alignProductImageDetails,
  INVENTORY_CATEGORIES,
  extractCategoryCodeFromSerial,
  normalizePriceToPaise,
  cleanOptionalSizeLabel,
  formatDisplaySerial,
  isBrandNewProduct,
  isThriftedProduct,
  isBrandNewLowStock,
  normalizeExplicitSizeList,
  productMatchesCategorySlug,
  sanitizeMeasurementsData,
} from '@circleup/shared';
import type {
  CategoryMeta,
  GenderTag,
  Product,
  ProductCategorySlug,
  ProductCondition,
} from '@/types/storefront';

export type ProductSortOption = 'newest' | 'price-asc' | 'price-desc';

export interface ProductQueryParams {
  category?: ProductCategorySlug | 'all';
  subcategory?: string;
  size?: string;
  condition?: ProductCondition | 'all';
  gender?: GenderTag | 'all';
  maxPrice?: number;
  inStockOnly?: boolean;
  newArrivalsOnly?: boolean;
  brandNewOnly?: boolean;
  thriftedOnly?: boolean;
  curatedOnly?: boolean;
  search?: string;
  sort?: ProductSortOption;
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/**
 * Normalizes raw category text (from CSV, spreadsheet, or legacy DB) into canonical ProductCategorySlug.
 */
export function normalizeCategorySlug(rawCategory?: string, rawSerial?: string): ProductCategorySlug {
  const normalizedSerial = rawSerial ? rawSerial.trim().toUpperCase() : '';
  const serialForCode = normalizedSerial.startsWith('CU-') ? normalizedSerial.slice(3) : normalizedSerial;
  const codeFromSerial = serialForCode ? extractCategoryCodeFromSerial(serialForCode) : undefined;
  if (!rawCategory) {
    if (codeFromSerial && INVENTORY_CATEGORIES[codeFromSerial]?.defaultCategorySlug) {
      return INVENTORY_CATEGORIES[codeFromSerial].defaultCategorySlug as ProductCategorySlug;
    }
    return 'womens-upperwear';
  }
  const c = String(rawCategory).trim().toLowerCase();

  // If already a valid canonical slug, preserve it
  if (
    c === 'womens-upperwear' ||
    c === 'womens-bottomwear' ||
    c === 'womens-one-piece' ||
    c === 'mens-upperwear' ||
    c === 'mens-bottomwear' ||
    c === 'footwear' ||
    c === 'ethnic-wear' ||
    c === 'jewellery' ||
    c === 'accessories' ||
    c === 'rentals' ||
    c === 'handcrafted' ||
    c === 'thrifted-treasure' ||
    c === 'other-items'
  ) {
    return c as ProductCategorySlug;
  }

  // Exact & substring matching for spreadsheet import strings
  if (
    c.includes('one piece') ||
    c.includes('dress') ||
    c.includes('gown') ||
    c.includes('bodysuit') ||
    c.includes('co-ord') ||
    c.includes('jumpsuit') ||
    c.includes('romper')
  ) {
    return 'womens-one-piece';
  }
  if (c.includes('women') && (c.includes('upper') || c.includes('winter') || c.includes('hoodie') || c.includes('jacket') || c.includes('top'))) {
    return 'womens-upperwear';
  }
  if (c.includes('women') && (c.includes('bottom') || c.includes('pant') || c.includes('jean') || c.includes('skirt') || c.includes('lower'))) {
    return 'womens-bottomwear';
  }
  if (c.includes('men') && (c.includes('upper') || c.includes('winter') || c.includes('shirt') || c.includes('hoodie') || c.includes('jacket') || c.includes('t-shirt'))) {
    return 'mens-upperwear';
  }
  if (c.includes('men') && (c.includes('bottom') || c.includes('pant') || c.includes('jean') || c.includes('trouser') || c.includes('lower'))) {
    return 'mens-bottomwear';
  }
  if (c.includes('unisex') && c.includes('upper')) {
    return 'mens-upperwear';
  }
  if (c.includes('unisex') && c.includes('bottom')) {
    return 'mens-bottomwear';
  }
  if (c.includes('footwear') || c.includes('shoe') || c.includes('boot') || c.includes('sneaker')) {
    return 'footwear';
  }
  if (c === 'kurti' || c === 'kurtis' || c === 'short kurti' || c === 'long kurti') {
    return 'kurti';
  }
  if (c.includes('ethnic') || c.includes('kurta') || c.includes('saree')) {
    return 'ethnic-wear';
  }
  if (c.includes('jewel') || c.includes('ring') || c.includes('necklace') || c.includes('earring')) {
    return 'jewellery';
  }
  if (c.includes('accessor') || c.includes('bag') || c.includes('belt') || c.includes('scarf') || c.includes('sling')) {
    return 'accessories';
  }
  if (c.includes('handcraft') || c.includes('artisan') || c.includes('diy')) {
    return 'handcrafted';
  }
  if (c.includes('rental')) {
    return 'womens-one-piece';
  }
  if (
    c.includes('treasure') ||
    c === 'small finds' ||
    c.includes('book') ||
    c.includes('toy') ||
    c.includes('radio') ||
    c.includes('electron') ||
    c.includes('collectible') ||
    c.includes('home')
  ) {
    return 'thrifted-treasure';
  }
  if (
    c.includes('shirt') ||
    c.includes('tee') ||
    c.includes('hoodie') ||
    c.includes('sweatshirt') ||
    c.includes('jacket') ||
    c.includes('blazer') ||
    c.includes('sweater') ||
    c.includes('top') ||
    c.includes('apparel') ||
    c.includes('clothing')
  ) {
    return 'mens-upperwear';
  }
  if (c.includes('pant') || c.includes('jean') || c.includes('trouser') || c.includes('skirt') || c.includes('short')) {
    return 'womens-bottomwear';
  }

  // Fallback to inventory serial code prefix if available
  if (codeFromSerial && INVENTORY_CATEGORIES[codeFromSerial]?.defaultCategorySlug) {
    return INVENTORY_CATEGORIES[codeFromSerial].defaultCategorySlug as ProductCategorySlug;
  }

  return 'womens-upperwear';
}

// Tracks whether a live database connection is active
let liveDatabaseConnected = false;

// Production-ready in-memory reactive product cache (starts empty for production data)
let productCache: Product[] = [];
type StorefrontDrop = Omit<NonNullable<ActiveDrop>, 'products'> & { products: Product[] };
let activeDrop: StorefrontDrop | null | undefined;
let dropLoadError = false;
let dropRequest: Promise<void> | null = null;
let activeDropIds = new Set<string>();
let activeDropSnapshot = '';
const dropPublicationKey = 'circleup:drop-published';

// Listeners for catalog state updates
const listeners = new Set<() => void>();
let liveSyncPromise: Promise<void> | null = null;
function notifyListeners() {
  listeners.forEach((fn) => fn());
}

/**
 * Maps a Supabase `products` table row or API response into the frontend `Product` domain model.
 */
export function mapRawProductToStorefront(row: Record<string, unknown>): Product {
  const stock = Number(row.stock ?? 1);
  const images = Array.isArray(row.images) ? (row.images as string[]).filter((u) => typeof u === 'string' && u.length > 0) : [];
  const rawSizes = Array.isArray(row.sizes) ? (row.sizes as string[]) : [];
  const cleanSizes = normalizeExplicitSizeList(rawSizes);
  const tags = Array.isArray(row.tags)
    ? (row.tags as unknown[]).map((t) => String(t ?? '').trim()).filter(Boolean)
    : [];

  const rawSerial = (row.serial_number as string) || (row.serialNumber as string) || undefined;
  const displaySerial = formatDisplaySerial(rawSerial, row.id as string);
  const rawStatus = (row.status as string) || (stock > 0 ? 'AVAILABLE' : 'SOLD');
  const catCode = (row.category_code as string) || (row.categoryCode as string) || (rawSerial ? extractCategoryCodeFromSerial(rawSerial) : undefined);

  const explicitVariants = Array.isArray(row.variants)
    ? (row.variants as Product['variants']).filter((v) => v && (cleanOptionalSizeLabel(v.size || v.label) !== null))
    : [];
  const resolvedVariants: Product['variants'] =
    explicitVariants.length > 0
      ? explicitVariants
      : cleanSizes.map((sz, idx) => ({
          // Keep this in lockstep with storefront_checkout_atomic's fallback
          // variant ownership check, which uses the persisted serial number.
          id: `${(rawSerial || displaySerial || 'var').toUpperCase()}-${idx}-${sz.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
          label: sz,
          size: sz,
          stock: Math.floor(stock / cleanSizes.length) + (idx < stock % cleanSizes.length ? 1 : 0),
        }));

  const origPrice = row.original_price ?? row.originalPrice;
  const compPrice = row.compare_at_price ?? row.compareAtPrice;

  const rawMeasurementsData =
    row.measurements_data && typeof row.measurements_data === 'object' && !Array.isArray(row.measurements_data)
      ? sanitizeMeasurementsData(row.measurements_data)
      : row.measurementsData && typeof row.measurementsData === 'object' && !Array.isArray(row.measurementsData)
        ? sanitizeMeasurementsData(row.measurementsData)
        : undefined;
  const cleanMeasurementsData =
    rawMeasurementsData && Object.keys(rawMeasurementsData).length > 0 ? rawMeasurementsData : undefined;
  const formattedObjectMeasurements =
    row.measurements && typeof row.measurements === 'object' && !Array.isArray(row.measurements)
      ? Object.entries(row.measurements as Record<string, unknown>)
          .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
          .map(([key, val]) => `${key}: ${String(val).trim()}`)
          .join(' · ')
      : '';
  const cleanMeasurementsText =
    typeof row.measurements === 'string' && row.measurements.trim().length > 0
      ? row.measurements.trim()
      : formattedObjectMeasurements || undefined;

  const category = normalizeCategorySlug((row.category as string) || '', rawSerial);
  const rawCategories = Array.isArray(row.categories) ? (row.categories as string[]) : [];
  const categories = Array.from(new Set([category, ...rawCategories.map((value) => normalizeCategorySlug(String(value || ''), rawSerial))]));
  const productType = (row.product_type || row.productType) as Product['productType'] | undefined;
  const condition = (row.condition as ProductCondition) || 'Gently Used';
  const imageDetails = row.image_details ?? row.imageDetails;

  return {
    id: (row.id as string) || (row.serial_number as string) || (row.serialNumber as string) || 'cu-unknown',
    serialNumber: rawSerial,
    categoryCode: catCode,
    sizeCategory: (row.size_category as string) || (row.sizeCategory as string) || undefined,
    measurementsData: cleanMeasurementsData,
    name: (row.name as string) || 'Untitled Piece',
    slug: (row.slug as string) || normalizeToken((row.name as string) || 'untitled-piece'),
    description: (row.description as string) || '',
    price: normalizePriceToPaise(row.price),
    originalPrice: origPrice != null
      ? normalizePriceToPaise(origPrice)
      : undefined,
    compareAtPrice: compPrice != null ? normalizePriceToPaise(compPrice) : undefined,
    stock,
    images,
    imageDetails: Array.isArray(imageDetails) ? alignProductImageDetails(images, imageDetails) : undefined,
    sizes: cleanSizes,
    variants: resolvedVariants,
    category,
    categories,
    categoryLabel: normalizeCategoryLabel((row.category_label as string) || (row.categoryLabel as string) || (row.category as string) || 'Curated Piece'),
    subcategory: (row.subcategory as string) || '',
    productType: productType || (isBrandNewProduct({ condition }) ? 'Fresh Find' : 'Pre-Loved'),
    condition,
    gender: (row.gender as GenderTag) || 'Unisex',
    measurements: cleanMeasurementsText,
    makerNote: (row.maker_note as string) || (row.makerNote as string) || undefined,
    tags,
    badge: typeof row.badge === 'string' && row.badge.trim() ? row.badge.trim() : undefined,
    featured: Boolean(row.featured),
    chestPick: Boolean(row.chest_pick ?? row.chestPick),
    isNewArrival: Boolean(row.is_new_arrival ?? row.isNewArrival),
    availability: stock <= 0 ? 'Sold Out' : isBrandNewLowStock({
      productType, condition, category: typeof row.category === 'string' ? row.category : category,
      categories: rawCategories, stock, status: rawStatus,
    }) ? 'Low Stock' : 'In Stock',
    status: rawStatus,
    createdAt: (row.created_at as string) || (row.createdAt as string) || new Date().toISOString(),
  };
}

const mapSupabaseRowToProduct = mapRawProductToStorefront;

/**
 * React hook that subscribes components to live product catalog updates (e.g. Supabase sync).
 */
export function useCatalogVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    return productService.subscribe(() => setVersion((v) => v + 1));
  }, []);
  return version;
}

const HIDDEN_STOREFRONT_STATUSES = new Set([
  'DRAFT',
  'ARCHIVED',
  'MISSING',
  'NEED_ATTENTION',
]);

function isPublicStorefrontProduct(product: Product): boolean {
  const normalized = String(product.status || '').trim().toUpperCase();
  return !HIDDEN_STOREFRONT_STATUSES.has(normalized);
}

export const productService = {
  subscribe(callback: () => void): () => void {
    listeners.add(callback);
    return () => listeners.delete(callback);
  },

  isDatabaseLive(): boolean {
    return liveDatabaseConnected;
  },

  async refreshActiveDrop(): Promise<void> {
    if (dropRequest) return dropRequest;
    dropRequest = (async () => {
      try {
        const { data } = await apiClient.get<{ data: ActiveDrop }>('/drops/active');
        const next = data.data;
        const nextSnapshot = JSON.stringify(next);
        const hadError = dropLoadError;
        dropLoadError = false;
        if (activeDropSnapshot === nextSnapshot) {
          if (hadError) notifyListeners();
          return;
        }
        const wasLoaded = activeDrop !== undefined;
        const previousDropId = activeDrop?.id;
        activeDropSnapshot = nextSnapshot;
        activeDrop = next && {
          ...next,
          products: next.products.map((product) => mapRawProductToStorefront(product)),
        };
        activeDropIds = new Set(activeDrop?.products.map((product) => product.id));
        if (activeDrop?.products.length) {
          productCache = [...activeDrop.products, ...productCache.filter((product) => !activeDropIds.has(product.id))];
        }
        notifyListeners();
        if (wasLoaded && previousDropId !== activeDrop?.id) {
          clearStorefrontCache();
          void this.refreshLiveSync();
        }
      } catch {
        if (!dropLoadError) {
          dropLoadError = true;
          notifyListeners();
        }
      } finally {
        dropRequest = null;
      }
    })();
    return dropRequest;
  },

  getActiveDrop() {
    return { drop: activeDrop, error: dropLoadError };
  },

  async refreshAfterDropPublication(broadcast = true): Promise<void> {
    if (broadcast) {
      try {
        localStorage.setItem(dropPublicationKey, crypto.randomUUID());
      } catch {
        // Focus and periodic refresh still work if browser storage is unavailable.
      }
    }
    if (dropRequest) await dropRequest;
    await this.refreshActiveDrop();
  },

  isInActiveDrop(id: string | undefined): boolean {
    return Boolean(id && activeDropIds.has(id));
  },

  /**
   * Directly sets the in-memory product cache (used for unit tests and local mock fixtures).
   * Normalizes prices so that raw rupee values or price strings like "700 (Rental)" are
   * converted to integer paise (* 100 -> 70000) before storage and rendering.
   */
  setProducts(products: Product[]): void {
    productCache = products.map((p) => ({
      ...p,
      price: normalizePriceToPaise(p.price),
      originalPrice: p.originalPrice != null ? normalizePriceToPaise(p.originalPrice) : undefined,
      compareAtPrice: p.compareAtPrice != null ? normalizePriceToPaise(p.compareAtPrice) : undefined,
    }));
    liveDatabaseConnected = true;
    notifyListeners();
  },

  /**
   * Initializes live catalog sync from Supabase database or backend API.
   * If the connected database is empty, productCache remains empty ([])
   * so no demo products are displayed.
   */
  async initLiveSync(): Promise<void> {
    if (liveSyncPromise) return liveSyncPromise;
    const syncColumns =
      'id, serial_number, category_code, size_category, name, slug, description, price, original_price, compare_at_price, stock, images, image_details, sizes, variants, category, categories, category_label, subcategory, product_type, condition, gender, measurements, measurements_data, maker_note, tags, featured, chest_pick, is_new_arrival, badge, status, created_at, updated_at';

    const run = (async () => {
      try {
        // 1. Try Supabase direct query if configured (paginated in 500-row chunks with column projection)
        if (isSupabaseConfigured()) {
          const pageSize = 500;
          const allRows: Array<Record<string, unknown>> = [];
          let supabaseSucceeded = true;

          for (let offset = 0; offset < 5000; offset += pageSize) {
            const timeoutPromise = new Promise<{ data: null; error: Error }>((resolve) =>
              setTimeout(() => resolve({ data: null, error: new Error('Supabase live sync timeout') }), 3500),
            );
            const { data, error } = await Promise.race([
              supabase
                .from('products')
                .select(syncColumns)
                .not('status', 'in', '("MISSING","NEED_ATTENTION","DRAFT","ARCHIVED")')
                .order('created_at', { ascending: false })
                .range(offset, offset + pageSize - 1),
              timeoutPromise,
            ]);

            if (error || !Array.isArray(data)) {
              supabaseSucceeded = false;
              break;
            }
            allRows.push(...(data as Array<Record<string, unknown>>));
            if (data.length < pageSize) {
              break;
            }
          }

          if (supabaseSucceeded) {
            // Exclude internal/back-of-house statuses: MISSING, NEED_ATTENTION, DRAFT, ARCHIVED
            const visibleRows = allRows.filter((row: Record<string, unknown>) => {
              const st = String(row.status || '').toUpperCase();
              return !['MISSING', 'NEED_ATTENTION', 'DRAFT', 'ARCHIVED'].includes(st);
            });
            productCache = visibleRows.map(mapSupabaseRowToProduct);
            liveDatabaseConnected = true;
            notifyListeners();
            return;
          }
        }

        // 2. Fallback to REST API /products endpoint
        const response = await apiClient
          .get<{ success: true; data: Array<Record<string, unknown>> }>('/products?limit=100', {
            timeout: 4000,
          })
          .catch(() => null);

        if (response?.data?.success && Array.isArray(response.data.data)) {
          const visibleRows = response.data.data.filter((row: Record<string, unknown>) => {
            const st = String(row.status || '').toUpperCase();
            return !['MISSING', 'NEED_ATTENTION', 'DRAFT', 'ARCHIVED'].includes(st);
          });
          productCache = visibleRows.map(mapSupabaseRowToProduct);
          liveDatabaseConnected = true;
          notifyListeners();
        }
      } catch {
        // Offline fallback: retains current cache state
      } finally {
        liveSyncPromise = null;
      }
    })();

    liveSyncPromise = run;
    return run;
  },

  async refreshLiveSync(): Promise<void> {
    if (liveSyncPromise) await liveSyncPromise;
    await this.initLiveSync();
  },

  clearCatalog(): void {
    productCache = [];
    liveDatabaseConnected = true;
    notifyListeners();
  },

  getCategories(): CategoryMeta[] {
    return CATEGORIES;
  },

  getCategoryMeta(slug: ProductCategorySlug): CategoryMeta | undefined {
    return CATEGORY_MAP[slug];
  },

  getAllProducts(): Product[] {
    return productCache.filter(isPublicStorefrontProduct);
  },

  getCuratedProducts(): Product[] {
    return this.getAllProducts().filter((product) => !activeDropIds.has(product.id));
  },

  getProductBySlug(slug: string): Product | undefined {
    const slugLower = slug.toLowerCase();
    return productCache.find(
      (item) =>
        isPublicStorefrontProduct(item) &&
        (item.slug.toLowerCase() === slugLower ||
          item.serialNumber?.toLowerCase() === slugLower ||
          item.id.toLowerCase() === slugLower),
    );
  },

  getProductById(id: string): Product | undefined {
    return productCache.find(
      (item) =>
        isPublicStorefrontProduct(item) &&
        (item.id === id || item.serialNumber?.toUpperCase() === id.toUpperCase()),
    );
  },

  getRelatedProducts(product: Product, limit = 4): Product[] {
    const visible = this.getCuratedProducts();
    const productCats = new Set([product.category, ...(product.categories || [])]);
    const sharesCategory = (item: Product) => {
      const itemCats = [item.category, ...(item.categories || [])];
      return itemCats.some((c) => productCats.has(c));
    };
    const sameCategory = visible.filter(
      (item) => item.id !== product.id && sharesCategory(item),
    );
    if (sameCategory.length >= limit) {
      return sameCategory.slice(0, limit);
    }
    const others = visible.filter(
      (item) => item.id !== product.id && !sharesCategory(item),
    );
    return [...sameCategory, ...others].slice(0, limit);
  },

  queryProducts(params: ProductQueryParams = {}): Product[] {
    const {
      category = 'all',
      subcategory = 'all',
      size = 'all',
      condition = 'all',
      gender = 'all',
      maxPrice,
      inStockOnly = false,
      newArrivalsOnly = false,
      brandNewOnly = false,
      thriftedOnly = false,
      curatedOnly = false,
      search = '',
      sort = 'newest',
    } = params;

    const searchLower = search.trim().toLowerCase();
    const subToken = subcategory !== 'all' ? normalizeToken(subcategory) : '';

    const products = newArrivalsOnly ? activeDrop?.products ?? [] : productCache;
    const excludeDrop = !newArrivalsOnly && !searchLower && (category !== 'all' || brandNewOnly || thriftedOnly || curatedOnly);
    const filtered = products.filter((product) => {
      if (!isPublicStorefrontProduct(product)) {
        return false;
      }
      if (
        category !== 'all' &&
        !productMatchesCategorySlug(product, category)
      ) {
        return false;
      }
      if (excludeDrop && activeDropIds.has(product.id)) {
        return false;
      }
      if ((brandNewOnly || thriftedOnly) && product.productType === 'Rental') {
        return false;
      }
      if (brandNewOnly) {
        if (!isBrandNewProduct(product)) {
          return false;
        }
      }
      if (thriftedOnly) {
        if (!isThriftedProduct(product)) {
          return false;
        }
      }
      if (subToken) {
        const matchesSub = normalizeToken(product.subcategory) === subToken;
        const matchesTag = product.tags.some((t) => normalizeToken(t) === subToken);
        if (!matchesSub && !matchesTag) {
          return false;
        }
      }
      if (size !== 'all' && !product.sizes.includes(size)) {
        return false;
      }
      if (condition !== 'all' && product.condition !== condition) {
        return false;
      }
      if (gender !== 'all') {
        if (product.gender !== gender && product.gender !== 'Unisex') {
          return false;
        }
      }
      if (typeof maxPrice === 'number' && maxPrice > 0 && product.price > maxPrice) {
        return false;
      }
      if (inStockOnly && product.stock <= 0) {
        return false;
      }
      if (searchLower) {
        const haystack = [
          product.serialNumber,
          product.name,
          product.categoryLabel,
          product.subcategory,
          product.description,
          ...product.tags,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(searchLower)) {
          return false;
        }
      }
      return true;
    });

    if (newArrivalsOnly) return filtered;
    return filtered.sort((a, b) => {
      if (sort === 'price-asc') return a.price - b.price;
      if (sort === 'price-desc') return b.price - a.price;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  },

  getBrandNewProducts(params: Omit<ProductQueryParams, 'brandNewOnly' | 'thriftedOnly'> = {}): Product[] {
    return this.queryProducts({ ...params, brandNewOnly: true });
  },

  getFreshFindProducts(params: Omit<ProductQueryParams, 'brandNewOnly' | 'thriftedOnly'> = {}): Product[] {
    return this.queryProducts({ ...params, curatedOnly: true }).filter((product) => product.productType === 'Fresh Find');
  },

  getThriftedProducts(params: Omit<ProductQueryParams, 'brandNewOnly' | 'thriftedOnly'> = {}): Product[] {
    return this.queryProducts({ ...params, thriftedOnly: true });
  },

  async addProduct(newProduct: Partial<Product>): Promise<Product> {
    const response = await apiClient.post<{ success: true; data: Product }>('/products', newProduct);
    const saved = response.data.data;
    productCache = [saved, ...productCache];
    notifyListeners();
    return saved;
  },

  async updateProduct(id: string, updates: Partial<Product>): Promise<Product> {
    const response = await apiClient.put<{ success: true; data: Product }>(`/products/${id}`, updates);
    const updated = response.data.data;
    productCache = productCache.map((p) => (p.id === id ? updated : p));
    notifyListeners();
    return updated;
  },
};

if (typeof window !== 'undefined') {
  (window as unknown as { productService: typeof productService }).productService = productService;
}

// Initial live sync deferred after client hydration/idle (skipped during unit tests and inside /admin CRM)
let lastVisibilitySyncAt = 0;
if (typeof window !== 'undefined' && import.meta.env.MODE !== 'test') {
  const refreshWhenVisible = () => {
    if (document.visibilityState !== 'visible') return;
    if (window.location.pathname.startsWith('/admin')) return;
    const now = Date.now();
    if (now - lastVisibilitySyncAt < 60_000) return;
    lastVisibilitySyncAt = now;
    clearStorefrontCache();
    void productService.refreshLiveSync();
    void productService.refreshActiveDrop();
  };
  window.addEventListener('focus', refreshWhenVisible);
  document.addEventListener('visibilitychange', refreshWhenVisible);
  window.addEventListener('storage', (event) => {
    if (event.key === dropPublicationKey && !window.location.pathname.startsWith('/admin')) {
      void productService.refreshAfterDropPublication(false);
    }
  });
  window.setInterval(() => {
    if (document.visibilityState === 'visible' && !window.location.pathname.startsWith('/admin')) {
      void productService.refreshActiveDrop();
    }
  }, 30_000);

  const initialize = async () => {
    if (window.location.pathname.startsWith('/admin')) return;
    lastVisibilitySyncAt = Date.now();
    const catalog = productService.initLiveSync();
    void productService.refreshActiveDrop();
    await catalog;
  };

  if ('requestIdleCallback' in window) {
    (window as unknown as { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => void }).requestIdleCallback(
      () => void initialize(),
      { timeout: 1000 },
    );
  } else {
    setTimeout(() => void initialize(), 150);
  }
}
