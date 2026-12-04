import axios, { type AxiosRequestConfig } from 'axios';
import { normalizeApiError } from './apiClient';
import { eventEntryLabel, eventTypeSchema, eventTypeLabels, couponValidateResultSchema, storefrontSettingsSchema, type StorefrontSettings } from '@circleup/shared';
import type {
  CouponValidateResult,
  CouponValidatePayload,
  Order,
  Product,
  ProductImageFraming,
} from '@circleup/shared';

export interface HomepagePayload {
  chestPicks: Array<{
    id: string;
    name: string;
    price: string;
    rawPrice: number;
    tag: string;
    productType: 'Pre-Loved';
    bg: [string, string];
    img: string;
    framing?: ProductImageFraming;
    to: string;
  }>;
  collections: {
    readyToWear: Array<{
      id: string;
      img: string;
      framing?: ProductImageFraming;
      name: string;
      price: string;
      rawPrice: number;
      to: string;
      category: string;
    }>;
    handbags: Array<{
      id: string;
      img: string;
      framing?: ProductImageFraming;
      name: string;
      price: string;
      rawPrice: number;
      to: string;
      category: string;
    }>;
    freshFinds: Array<{
      id: string;
      img: string;
      framing?: ProductImageFraming;
      name: string;
      price: string;
      rawPrice: number;
      to: string;
      productType: 'Fresh Find';
    }>;
    curatedThrifted: Array<{
      id: string;
      img: string;
      framing?: ProductImageFraming;
      name: string;
      price: string;
      rawPrice: number;
      to: string;
      productType: 'Pre-Loved';
    }>;
    winter: Array<{
      img: string;
      alt: string;
    }>;
  };
  categoryTiles: Array<{
    to: string;
    title: string;
    note: string;
    img: string;
    alt: string;
  }>;
  announcementText: string;
  marqueePhrases: string[];
  customDrop?: {
    label: string;
    to: string;
    badge?: string;
    description?: string;
    enabled: boolean;
  };
  siteSettings: {
    storeAddress: string;
    contactEmail: string;
    contactPhone: string;
    whatsappNumber: string;
    contentVersion: number;
  };
}

// === TINY STALE-WHILE-REVALIDATE CACHE ===
interface CacheEntry<T> {
  data: T;
  timestamp: number;
  maxAgeMs: number;
  staleWhileRevalidateMs: number;
}

const swrCache = new Map<string, CacheEntry<unknown>>();
const inFlightRequests = new Map<string, Promise<unknown>>();
let cacheGeneration = 0;

export function clearStorefrontCache() {
  cacheGeneration += 1;
  swrCache.clear();
  inFlightRequests.clear();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('circleup:storefront-invalidated'));
  }
}

function withCallerSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Executes an idempotent GET request with a lightweight Stale-While-Revalidate cache
 * and up to 2 retries for transient failures.
 */
async function fetchWithSwr<T>(
  url: string,
  options: {
    params?: Record<string, unknown>;
    signal?: AbortSignal;
    maxAgeMs?: number;
    staleMs?: number;
    retries?: number;
  } = {},
): Promise<T> {
  const {
    params,
    signal,
    maxAgeMs = 30_000, // 30 seconds fresh
    staleMs = 300_000, // 5 minutes stale-while-revalidate
    retries = 2,
  } = options;

  const cacheKey = `${url}?${new URLSearchParams(params as Record<string, string>).toString()}`;
  const now = Date.now();
  const cached = swrCache.get(cacheKey) as CacheEntry<T> | undefined;
  const requestGeneration = cacheGeneration;

  // 1. Return immediate cache if within freshness window
  if (cached && now - cached.timestamp < cached.maxAgeMs) {
    return cached.data;
  }

  // 2. Fetch fresh network data with retry for idempotent GET (deduplicated across concurrent callers)
  const fetchNetwork = async (attemptsLeft: number): Promise<T> => {
    try {
      const config: AxiosRequestConfig = {
        params,
        timeout: 12000,
      };
      const res = await axios.get<{ success: true; data: T }>(url, config);
      if (!res.data || typeof res.data !== 'object' || !('data' in res.data)) {
        throw new Error('Invalid JSON API response shape');
      }
      const data = res.data.data;
      if (requestGeneration === cacheGeneration) {
        swrCache.set(cacheKey, {
          data,
          timestamp: Date.now(),
          maxAgeMs,
          staleWhileRevalidateMs: staleMs,
        });
      }
      return data;
    } catch (err) {
      if (axios.isCancel(err) || (err as { name?: string }).name === 'CanceledError') {
        throw err;
      }
      if (attemptsLeft > 0) {
        await new Promise((resolve) => setTimeout(resolve, 300 * (3 - attemptsLeft)));
        return fetchNetwork(attemptsLeft - 1);
      }
      // If network fails but we have stale cache, gracefully serve stale cache
      if (cached) {
        return cached.data;
      }
      throw normalizeApiError(err);
    }
  };

  const getOrStartInFlight = (): Promise<T> => {
    const existing = inFlightRequests.get(cacheKey) as Promise<T> | undefined;
    if (existing) {
      return existing;
    }
    const requestPromise = fetchNetwork(retries).finally(() => {
      if (inFlightRequests.get(cacheKey) === requestPromise) {
        inFlightRequests.delete(cacheKey);
      }
    });
    inFlightRequests.set(cacheKey, requestPromise);
    return requestPromise;
  };

  // If stale cache exists, revalidate in background and return stale immediately
  if (cached && now - cached.timestamp < cached.staleWhileRevalidateMs) {
    getOrStartInFlight().catch(() => {});
    return cached.data;
  }

  // Otherwise, share single in-flight request across concurrent callers
  return withCallerSignal(getOrStartInFlight(), signal);
}

async function fetchPublicList<T>(url: string, signal?: AbortSignal): Promise<T[]> {
  const { data } = await axios.get<{ success: true; data: T[] }>(url, { signal, timeout: 12000 });
  if (data?.success !== true || !Array.isArray(data.data)) throw new Error('Invalid list response');
  return data.data;
}

// === CENTRAL PUBLIC STOREFRONT API ===
export const storefrontApi = {
  async getStorefrontSettings(): Promise<StorefrontSettings> {
    const response = await axios.get('/api/coupons/promotions', { timeout: 12000 });
    return storefrontSettingsSchema.parse(response.data.data);
  },
  /**
   * Fetches the unified homepage payload in a single round-trip without waterfall.
   */
  async getHomepage(signal?: AbortSignal): Promise<HomepagePayload> {
    return fetchWithSwr<HomepagePayload>('/api/homepage', {
      signal,
      maxAgeMs: 60_000, // 1 minute
      staleMs: 300_000, // 5 minutes SWR
    });
  },

  /**
   * Catalog query with filters, pagination, and sorting.
   */
  async getProducts(
    params?: {
      category?: string;
      search?: string;
      page?: number;
      limit?: number;
      sort?: string;
      minPrice?: number;
      maxPrice?: number;
    },
    signal?: AbortSignal,
  ): Promise<{ products: Product[]; total: number; totalPages: number }> {
    const res = await axios.get<{
      data: Product[];
      meta: { total: number; totalPages: number };
    }>('/api/products', { params, signal, timeout: 12000 });
    return {
      products: res.data.data || [],
      total: res.data.meta?.total || 0,
      totalPages: res.data.meta?.totalPages || 1,
    };
  },

  /**
   * Retrieves single product by slug or serialNumber with SWR cache.
   */
  async getProductBySlug(slug: string, signal?: AbortSignal): Promise<Product> {
    return fetchWithSwr<Product>(`/api/products/${encodeURIComponent(slug)}`, {
      signal,
      maxAgeMs: 60_000,
    });
  },

  /**
   * Prefetches a product ahead of time on card hover/focus.
   */
  prefetchProduct(slug: string): void {
    if (!slug) return;
    this.getProductBySlug(slug).catch(() => {});
  },

  /**
   * Related products for a given product slug.
   */
  async getRelatedProducts(slug: string, signal?: AbortSignal): Promise<Product[]> {
    return fetchWithSwr<Product[]>(`/api/products/${encodeURIComponent(slug)}/related`, {
      signal,
      maxAgeMs: 120_000,
    });
  },

  /**
   * Search suggestions / full search with AbortController cancellation.
   */
  async search(query: string, signal?: AbortSignal): Promise<Product[]> {
    if (!query || query.trim().length < 2) return [];
    const res = await axios.get<{ data: Product[] }>('/api/search', {
      params: { q: query.trim(), limit: 12 },
      signal,
      timeout: 10000,
    });
    return res.data.data || [];
  },

  /**
   * Curated circular rentals rail.
   */
  async getRentals(signal?: AbortSignal): Promise<unknown[]> {
    return fetchPublicList('/api/rentals', signal);
  },

  /**
   * Single rental item by slug or ID.
   */
  async getRentalByIdentifier(identifier: string, signal?: AbortSignal): Promise<unknown> {
    try {
      const res = await axios.get<{ data: unknown }>(`/api/rentals/${encodeURIComponent(identifier)}`, { signal, timeout: 12000 });
      return res.data.data;
    } catch (error) {
      if (axios.isCancel(error)) throw error;
      throw normalizeApiError(error);
    }
  },

  /**
   * Community pop-ups and swap meets events.
   */
  async getEvents(signal?: AbortSignal): Promise<import('@/types/storefront').EventItem[]> {
    const events = await fetchPublicList<Record<string, unknown>>('/api/events', signal);
    return events.map(mapEventForStorefront);
  },

  async getEvent(id: string): Promise<import('@/types/storefront').EventItem> {
    const event = await fetchWithSwr<Record<string, unknown>>(`/api/events/${encodeURIComponent(id)}`, { maxAgeMs: 120_000 });
    return mapEventForStorefront(event);
  },

  async registerForEvent(id: string, body: { name: string; email: string; phone: string; notes?: string }): Promise<import('@/types/storefront').EventRegistration> {
    const response = await axios.post<{ data: import('@/types/storefront').EventRegistration }>(`/api/events/${encodeURIComponent(id)}/registrations`, body);
    return response.data.data;
  },

  /**
   * Real-time coupon discount validation (THRIFT10, CIRCLE20, etc.).
   */
  async validateCoupon(
    code: string,
    items: CouponValidatePayload['items'],
    signal?: AbortSignal,
    context?: { accessToken?: string | null },
  ): Promise<CouponValidateResult> {
    const res = await axios.post<{ data: CouponValidateResult }>('/api/coupons/validate', {
      code,
      items,
    }, {
      signal,
      headers: context?.accessToken ? { Authorization: `Bearer ${context.accessToken}` } : undefined,
    });
    return couponValidateResultSchema.parse(res.data.data);
  },

  /**
   * Orders placement with stock decrement.
   */
  async createOrder(orderPayload: Record<string, unknown>): Promise<Order> {
    const res = await axios.post<{ data: Order }>('/api/orders', orderPayload);
    return res.data.data;
  },

  /**
   * Reviews endpoints backed by Supabase with moderation (Resolves P1-8 & P1-9).
   */
  async getReviews(signal?: AbortSignal): Promise<import('@/types/storefront').ReviewItem[]> {
    return fetchPublicList('/api/reviews', signal);
  },

  async submitReview(body: {
    displayName: string;
    rating: number;
    title: string;
    comment: string;
    productSlug?: string;
    productName?: string;
  }): Promise<import('@/types/storefront').ReviewItem> {
    const res = await axios.post<{ data: import('@/types/storefront').ReviewItem }>('/api/reviews', body);
    return res.data.data;
  },

  /**
   * Community looks / ThriftCrew posts backed by Supabase with moderation (Resolves P1-8).
   */
  async getCommunityPosts(signal?: AbortSignal): Promise<import('@/types/storefront').CommunitySubmission[]> {
    return fetchWithSwr<import('@/types/storefront').CommunitySubmission[]>('/api/community', {
      signal,
      maxAgeMs: 60_000,
    });
  },

  async submitCommunityPost(body: {
    displayName: string;
    handle: string;
    caption: string;
    image: string;
    taggedPiece?: string;
  }): Promise<import('@/types/storefront').CommunitySubmission> {
    const res = await axios.post<{ data: import('@/types/storefront').CommunitySubmission }>('/api/community', body);
    return res.data.data;
  },

  /**
   * Rental Booking Request submission backed by Supabase with moderation (Resolves P1-8).
   */
  async submitRentalRequest(body: Record<string, unknown>): Promise<import('@/types/storefront').SimulatedRentalRequest> {
    try {
      const res = await axios.post<{ data: import('@/types/storefront').SimulatedRentalRequest }>('/api/rentals/requests', body, { timeout: 15000 });
      return res.data.data;
    } catch (error) {
      throw normalizeApiError(error);
    }
  },
};

export function parseEventDateAndTime(rawLabel: string): { date: string; time: string } {
  const label = rawLabel.trim();
  if (!label) return { date: '', time: '' };

  const delimiterParts = label.split(/\s*[·•|]\s*/).filter(Boolean);
  if (delimiterParts.length >= 2) {
    return {
      date: delimiterParts[0]!.trim(),
      time: delimiterParts.slice(1).join(' · ').trim(),
    };
  }

  const timeRangeMatch = label.match(
    /^(.*?)(?:\s*(?:,|at|@|[-–—])\s*|\s+)(\d{1,2}(?::\d{2})?\s*(?:am|pm)(?:\s*(?:[-–—]|to)\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?)$/i,
  );
  if (timeRangeMatch?.[1] && timeRangeMatch?.[2]) {
    return {
      date: timeRangeMatch[1].replace(/[,\-–—\s]+$/, '').trim(),
      time: timeRangeMatch[2].trim(),
    };
  }

  return { date: label, time: '' };
}

export function formatEventDateLabel(date: string, time?: string): string {
  const cleanDate = date.trim();
  const cleanTime = time?.trim() || '';
  if (!cleanTime) return cleanDate;
  if (!cleanDate) return cleanTime;
  return `${cleanDate} · ${cleanTime}`;
}

function mapEventForStorefront(row: Record<string, unknown>): import('@/types/storefront').EventItem {
  const label = String(row.date || '');
  const category = eventTypeSchema.safeParse(row.type);
  const { date, time } = parseEventDateAndTime(label);
  const capacity = typeof row.capacity === 'number' ? row.capacity : undefined;
  const registered = typeof row.registeredCount === 'number' ? row.registeredCount : 0;
  const photoUrls = Array.isArray(row.photoUrls)
    ? row.photoUrls.filter((url): url is string => typeof url === 'string' && url.length > 0)
    : [];
  return {
    id: String(row.id), title: String(row.title), description: String(row.description || ''),
    fullDetails: String(row.description || ''), date, time, location: String(row.location),
    image: String(row.image || photoUrls[0] || ''), photoUrls,
    spotsLabel: [
      category.success && eventTypeLabels[category.data],
      eventEntryLabel(row.isFreeEntry === true, typeof row.entryFeePaise === 'number' ? row.entryFeePaise : null),
      capacity ? `${Math.max(capacity - registered, 0)} Spots` : 'Open registration',
    ].filter(Boolean).join(' · '),
    highlights: [],
  };
}
