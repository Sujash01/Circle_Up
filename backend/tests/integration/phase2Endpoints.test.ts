import request from 'supertest';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { env } from '../../src/config/env.js';

const couponQuote = vi.hoisted(() => vi.fn());

const settingsState = vi.hoisted(() => ({
  data: {
    announcementText: 'Welcome', announcementLink: '/new-arrivals', isAnnouncementActive: true,
    marqueePhrases: ['Shop pre-loved'], categoryTiles: [
      { title: 'Clothing', imageUrl: '/clothing.jpg', linkUrl: '/category/clothing' },
      { title: 'Bags', imageUrl: '/bags.jpg', linkUrl: '/category/bags' },
      { title: 'Shoes', imageUrl: '/shoes.jpg', linkUrl: '/category/shoes' },
      { title: 'Accessories', imageUrl: '/accessories.jpg', linkUrl: '/category/accessories' },
    ], customDrop: { enabled: false, title: '', imageUrl: '', linkUrl: '' },
    storeAddress: '', contactEmail: '', contactPhone: '', whatsappNumber: '', isWhatsappVerified: false,
    contentVersion: 1, updatedAt: new Date().toISOString(),
  },
}));
const eventState = vi.hoisted(() => ({
  registration: { id: 'registration-1', eventId: 'event-uuid-1', eventTitle: 'CircleUp Courtyard', name: 'Aanya', email: 'aanya@example.com', phone: '+919800112233', notes: 'Bring a jacket', createdAt: new Date().toISOString() },
  register: vi.fn(async (_id: string, input: Record<string, string>) => ({ id: 'registration-1', eventId: 'event-uuid-1', eventTitle: 'CircleUp Courtyard', ...input, createdAt: new Date().toISOString() })),
}));
const catalogState = vi.hoisted(() => {
  const row = (id: string, name: string, category = 'womens-one-piece', productType = 'Pre-Loved') => ({ id, serialNumber: id, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, description: `${name} in denim`, category, categoryLabel: category, productType, price: 125000, images: ['/product.webp'], sizes: ['M'], tags: ['denim'], stock: 2, badge: 'Vintage find' });
  const cover = '/product.webp';
  const secondary = '/product-secondary.webp';
  const framing = { focusX: 12, focusY: 30, zoom: 1.4 };
  const detail = { url: secondary, alt: 'Secondary image', order: 1, isCover: false, ...framing };
  const products = [
    { ...row('CU-001', 'Denim Co-Ord Set'), images: [cover, secondary], imageDetails: [detail] },
    { ...row('CU-002', 'Denim Shirt'), images: [secondary, cover], imageDetails: [detail] },
    row('CU-003', 'Denim Skirt'),
    row('CU-004', 'Denim Jacket'),
  ];
  const classifiedProducts = (productType: string) => productType === 'Fresh Find'
    ? [row('CU-NEW', 'Brand New Shirt', 'thrifted-treasure', productType)]
    : [row('CU-THRIFT', 'Pre-Loved Shirt', 'womens-one-piece', productType)];
  return {
    products,
    categoryCounts: async () => new Map([['womens-one-piece', 4], ['accessories', 2]]),
    searchItems: async () => products.map((p) => ({ ...p, subcategory: 'denim' })),
    chestPicks: async () => products,
    collection: async (category: string) => products
      .filter((p) => p.category === category || category === 'accessories' || category === 'readyToWear')
      .slice(0, 4),
    classifiedProducts: async (productType: string) => classifiedProducts(productType),
    related: async () => [],
  };
});
vi.mock('../../src/services/supabaseCatalog.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/supabaseCatalog.service.js')>();
  return { ...actual, supabaseCatalogService: {
    ...actual.supabaseCatalogService,
    getCategoryCounts: catalogState.categoryCounts,
    searchCatalogItems: catalogState.searchItems,
    findChestPicks: catalogState.chestPicks,
    findCollectionRow: catalogState.collection,
    findHomepageProductsByType: catalogState.classifiedProducts,
    getRelatedProducts: catalogState.related,
  } };
});
vi.mock('../../src/repositories/rental.repository.js', () => ({
  rentalRepository: {
    list: async () => [{ id: 'rental-uuid-1', name: 'Courtyard Co-Ord Set', slug: 'courtyard-co-ord-set', category: 'rentals', image: '/rental.webp', rentalPrice3Days: 120000, rentalPrice7Days: 200000, rentalPrice14Days: 320000, securityDeposit: 300000, condition: 'Mint', size: 'Size M', isAvailable: true, description: 'A rental item.' }],
    get: async (identifier: string) => identifier === 'missing' ? Promise.reject(new (await import('../../src/errors/AppError.js')).NotFoundError('Rental item not found.', 'RENTAL_NOT_FOUND')) : ({ id: 'rental-uuid-1', name: 'Courtyard Co-Ord Set', slug: 'courtyard-co-ord-set', category: 'rentals', image: '/rental.webp', rentalPrice3Days: 120000, rentalPrice7Days: 200000, rentalPrice14Days: 320000, securityDeposit: 300000, condition: 'Mint', size: 'Size M', isAvailable: true, description: 'A rental item.' }),
  },
}));
vi.mock('../../src/repositories/settings.repository.js', () => ({
  getConfiguredWhatsappNumber: (value?: string) => value && value.replace(/\D/g, '').length >= 10 ? value : '',
  settingsRepository: { getSettings: async () => ({ ...settingsState.data }) },
}));
vi.mock('../../src/repositories/coupon.repository.js', () => ({
  couponRepository: {
    listPromotions: async () => {
      const publicCoupon = {
        code: 'PUBLIC10', discountType: 'PERCENTAGE', value: 10,
        isActive: true, targetTier: 'ALL', appliesTo: 'ALL', usageCount: 0, usageLimit: 30,
        headerBannerText: 'Weekend offer', headerCtaLabel: 'Copy PUBLIC10', showInHeader: true,
        showInExitIntent: true, autoApply: true, popupHeadline: 'Save this weekend',
        targetPages: ['cart'], cooldownHours: 12, perCustomerLimit: 1,
      };
      return [
        { ...publicCoupon, code: 'PRIVATEVIP', targetTier: 'VIP' },
        { ...publicCoupon, code: 'PRIVATEPRODUCT', appliesTo: 'SPECIFIC_PRODUCTS' },
        { ...publicCoupon, code: 'EXPIRED', expiresAt: '2000-01-01T00:00:00Z' },
        { ...publicCoupon, code: 'FUTURE', startsAt: '2999-01-01T00:00:00Z' },
        { ...publicCoupon, code: 'EXHAUSTED', usageCount: 30 },
        publicCoupon,
      ];
    },
    quote: couponQuote,
  },
}));
vi.mock('../../src/repositories/event.repository.js', () => ({
  eventRepository: {
    list: async () => [{ id: 'event-uuid-1', title: 'CircleUp Courtyard', date: 'Saturday, November 28, 2026 · 11:00 AM - 6:00 PM', location: 'Chandigarh', description: '', image: '/event.webp', type: 'POP_UP', registeredCount: 0, isRegistrationOpen: true }],
    get: async (id: string) => { if (id === 'missing') { const { NotFoundError } = await import('../../src/errors/AppError.js'); throw new NotFoundError('Event not found.', 'EVENT_NOT_FOUND'); } return { id: 'event-uuid-1', title: 'CircleUp Courtyard', date: 'Saturday, November 28, 2026 · 11:00 AM - 6:00 PM', location: 'Chandigarh', description: '', image: '/event.webp', type: 'POP_UP', registeredCount: 0, isRegistrationOpen: true }; },
    register: eventState.register,
  },
}));
import { createApp } from '../../src/app.js';

const app = createApp();

describe('Phase 2 API Endpoints', () => {
  it('serves only eligible public promotion fields and a verified non-placeholder WhatsApp contact', async () => {
    const previous = { ...settingsState.data };
    try {
      settingsState.data.whatsappNumber = '919111222333';
      const unverified = await request(app).get('/api/coupons/promotions').expect(200);
      expect(unverified.body.data.whatsappNumber).toBe('');
      settingsState.data.isWhatsappVerified = true;
      const response = await request(app).get('/api/v1/coupons/promotions').expect(200);
      expect(response.headers['cache-control']).toContain('no-store');
      expect(response.body.data).toEqual({
        header: { text: 'Weekend offer', link: '/new-arrivals', code: 'PUBLIC10', ctaLabel: 'Copy PUBLIC10', isActive: true },
        exitOffer: { code: 'PUBLIC10', headline: 'Save this weekend', subtext: 'Take a small thank-you toward something one of a kind.', badgeText: '10% off', targetPages: ['cart'], cooldownHours: 12 },
        automaticCodes: ['PUBLIC10'],
        whatsappNumber: '919111222333',
      });
    } finally {
      Object.assign(settingsState.data, previous);
    }
  });
  describe('GET /api/homepage & /api/v1/homepage', () => {
    it('returns unified homepage payload without caching live catalog data', async () => {
      const res = await request(app).get('/api/homepage');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.headers['cache-control']).toContain('no-store');

      const data = res.body.data;
      expect(data).toHaveProperty('chestPicks');
      expect(Array.isArray(data.chestPicks)).toBe(true);
      expect(data.chestPicks.length).toBeGreaterThanOrEqual(4);

      expect(data).toHaveProperty('rows');
      expect(data.rows).toHaveProperty('readyToWear');
      expect(data.rows).toHaveProperty('handbags');
      expect(data.rows.freshFinds[0]).toMatchObject({ name: 'Brand New Shirt', productType: 'Fresh Find' });
      expect(data.rows.curatedThrifted[0]).toMatchObject({ name: 'Pre-Loved Shirt', productType: 'Pre-Loved' });
      expect(data.rows).toHaveProperty('winter');

      expect(data).toHaveProperty('categoryTiles');
      expect(Array.isArray(data.categoryTiles)).toBe(true);
      expect(data.categoryTiles.length).toBe(4);

      expect(data).toHaveProperty('announcementText');
      expect(typeof data.announcementText).toBe('string');

      expect(data).toHaveProperty('marqueePhrases');
      expect(Array.isArray(data.marqueePhrases)).toBe(true);
    });

    it('works on /api/v1/homepage as well', async () => {
      const res = await request(app).get('/api/v1/homepage');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveProperty('chestPicks');
    });

    it('applies framing only when the cover URL matches the saved image metadata', async () => {
      const response = await request(app).get('/api/v1/homepage').expect(200);
      const { chestPicks, rows } = response.body.data;
      for (const cards of [chestPicks, rows.readyToWear]) {
        const unframed = cards.find((card: { id: string }) => card.id === 'CU-001');
        const reordered = cards.find((card: { id: string }) => card.id === 'CU-002');
        expect(unframed.img).toBe('/product.webp');
        expect(unframed).not.toHaveProperty('framing');
        expect(reordered).toMatchObject({
          img: '/product-secondary.webp', framing: { focusX: 12, focusY: 30, zoom: 1.4 },
        });
      }
    });
  });

  describe('Categories & Collections API', () => {
    it('GET /api/categories returns category directory with item counts', async () => {
      const res = await request(app).get('/api/categories');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThan(0);
      expect(res.body.data[0]).toHaveProperty('slug');
      expect(res.body.data[0]).toHaveProperty('name');
      expect(res.body.data[0]).toHaveProperty('itemCount');
    });

    it('GET /api/collections returns curated collections', async () => {
      const res = await request(app).get('/api/collections');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.some((c: { slug: string }) => c.slug === 'ready-to-wear')).toBe(true);
    });
  });

  describe('Rentals & Events API', () => {
    it('GET /api/rentals returns available rental items with integer paise rates', async () => {
      const res = await request(app).get('/api/rentals');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThan(0);
      const first = res.body.data[0];
      expect(first).toHaveProperty('rentalPrice3Days');
      expect(Number.isInteger(first.rentalPrice3Days)).toBe(true);
      expect(first).toHaveProperty('securityDeposit');
      expect(Number.isInteger(first.securityDeposit)).toBe(true);
      expect(first.image).toBe('/rental.webp');
    });

    it('GET /api/rentals/:identifier returns detail and a missing rental returns 404', async () => {
      const found = await request(app).get('/api/rentals/courtyard-co-ord-set');
      expect(found.status).toBe(200);
      expect(found.body.data.rentalPrice14Days).toBe(320000);
      const missing = await request(app).get('/api/rentals/missing');
      expect(missing.status).toBe(404);
    });

    it('returns only the fields from the rental catalogue contract', async () => {
      const res = await request(app).get('/api/rentals');
      expect(res.status).toBe(200);
      expect(res.body.data[0]).toMatchObject({ rentalPrice3Days: 120000, rentalPrice7Days: 200000, rentalPrice14Days: 320000, securityDeposit: 300000, isAvailable: true, image: '/rental.webp' });
    });

    it('GET /api/events returns persisted events using the public event contract', async () => {
      const res = await request(app).get('/api/events');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThan(0);
      expect(res.body.data[0]).toHaveProperty('title');
      expect(res.body.data[0]).toHaveProperty('location');
    });

    it('GET /api/events/:id returns event detail and a missing event returns 404', async () => {
      const found = await request(app).get('/api/events/event-uuid-1');
      expect(found.status).toBe(200);
      expect(found.body.data.image).toBe('/event.webp');
      const missing = await request(app).get('/api/events/missing');
      expect(missing.status).toBe(404);
    });

    it('persists valid registration input and rejects invalid email', async () => {
      const valid = await request(app).post('/api/events/event-uuid-1/registrations').send({ name: 'Aanya', email: 'aanya@example.com', phone: '+919800112233', notes: 'Bring a jacket' });
      expect(valid.status).toBe(201);
      expect(valid.body.data.id).toBe('registration-1');
      const invalid = await request(app).post('/api/events/event-uuid-1/registrations').send({ name: 'Aanya', email: 'bad', phone: '+919800112233' });
      expect(invalid.status).toBe(400);
      expect(eventState.register).toHaveBeenCalledTimes(1);
    });
  });

  describe('Coupons API', () => {
    const quoteItems = [{ serialNumber: 'CU-001', quantity: 2 }];

    it('returns the authoritative discount for a catalog quote', async () => {
      couponQuote.mockResolvedValueOnce({ valid: true, code: 'THRIFT10', discountInPaise: 25000, message: 'Applied' });
      const payload = { code: 'THRIFT10', items: quoteItems };
      const res = await request(app).post('/api/coupons/validate').send(payload);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ valid: true, discountInPaise: 25000, code: 'THRIFT10' });
      expect(couponQuote).toHaveBeenLastCalledWith(payload, undefined);
    });

    it('uses the verified account from the bearer token', async () => {
      const customerId = '10000000-0000-0000-0000-000000000011';
      const secret = env.SUPABASE_JWT_SECRET || 'circleup-test-customer-jwt-secret-at-least-32-chars';
      const token = jwt.sign({ sub: customerId, aud: 'authenticated', email: 'verified@example.test' }, secret);
      couponQuote.mockResolvedValueOnce({ valid: true, code: 'CARE', discountInPaise: 1000, message: 'Applied' });
      const payload = { code: 'CARE', items: quoteItems };
      const res = await request(app).post('/api/coupons/validate').set('Authorization', 'Bearer ' + token).send(payload);
      expect(res.status).toBe(200);
      expect(couponQuote).toHaveBeenLastCalledWith(payload, customerId);
    });

    it('rejects forged customer IDs, client prices, and client subtotals', async () => {
      couponQuote.mockClear();
      const response = await request(app).post('/api/coupons/validate').send({
        code: 'CARE', customerId: '10000000-0000-0000-0000-000000000011',
        items: [{ serialNumber: 'CU-001', quantity: 2, price: 1 }], subtotalInPaise: 1,
      });
      expect(response.status).toBe(400);
      expect(couponQuote).not.toHaveBeenCalled();
    });

    it('returns the minimum-order rejection without consuming a coupon', async () => {
      couponQuote.mockResolvedValueOnce({ valid: false, code: 'CIRCLE20', discountInPaise: 0, message: 'Minimum order value' });
      const res = await request(app).post('/api/coupons/validate').send({ code: 'CIRCLE20', items: quoteItems });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ valid: false, discountInPaise: 0, message: 'Minimum order value' });
    });

    it('returns an invalid result for an unknown coupon', async () => {
      couponQuote.mockResolvedValueOnce({ valid: false, code: 'UNKNOWN_PROMO', discountInPaise: 0, message: 'Invalid promotional code.' });
      const res = await request(app).post('/api/coupons/validate').send({ code: 'UNKNOWN_PROMO', items: quoteItems });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ valid: false, discountInPaise: 0 });
    });
  });

  describe('Search API', () => {
    it('enforces min 2 chars query', async () => {
      const res = await request(app).get('/api/search?q=a');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('QUERY_TOO_SHORT');
    });

    it('finds and ranks matching products by name prefix > name contains', async () => {
      const res = await request(app).get('/api/search?q=denim');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThan(0);
      expect(res.body.meta).toHaveProperty('total');
      expect(res.body.meta).toHaveProperty('page', 1);
    });

    it('returns suggestions mode with max 6 concise results', async () => {
      const res = await request(app).get('/api/search?q=top&mode=suggestions');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeLessThanOrEqual(6);
      if (res.body.data.length > 0) {
        const item = res.body.data[0];
        expect(item).toHaveProperty('id');
        expect(item).toHaveProperty('name');
        expect(item).toHaveProperty('price');
        expect(item).toHaveProperty('thumbnail');
      }
    });
  });

  describe('Checkout shipping quote', () => {
    const path = '/api/shipping-tax/calculate-fee';

    it('keeps the checkout RPC in sync with the approved API policy', () => {
      const migration = readFileSync(new URL(
        '../../../supabase/migrations/20261212000000_approved_checkout_shipping_policy.sql',
        import.meta.url,
      ), 'utf8');
      expect(migration).toMatch(/when p_item_count = 0 or p_discounted_subtotal_paise >= 100000 then 0\s+else 9000/);
      expect(migration).toMatch(/v_delivery_fee := public.calculate_storefront_delivery_fee\(\s*v_discounted_subtotal,\s*pg_catalog.jsonb_array_length\(p_items\)/);
    });

    it.each([
      ['empty', 0, 0, 0],
      ['fully discounted', 0, 1, 9000],
      ['₹998', 99800, 1, 9000],
      ['₹999', 99900, 1, 9000],
      ['₹999.99', 99999, 1, 9000],
      ['₹1,000', 100000, 1, 0],
      ['above ₹1,000', 100001, 1, 0],
    ])('quotes %s using the discounted subtotal', async (_label, subtotalInPaise, itemCount, deliveryFeePaise) => {
      const response = await request(app).get(path).query({ pincode: '400050', subtotalInPaise, itemCount });
      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({ deliveryFeePaise, freeShippingThresholdPaise: 100000 });
    });

    it('retains subtotal-only quotes and rejects invalid inputs', async () => {
      expect((await request(app).get(path)).body.data.deliveryFeePaise).toBe(0);
      expect((await request(app).get(path).query({ subtotalInPaise: 99999 })).body.data.deliveryFeePaise).toBe(9000);
      expect((await request(app).get(path).query({ subtotalInPaise: '80000oops' })).status).toBe(400);
      expect((await request(app).get(path).query({ itemCount: '-1' })).status).toBe(400);
    });
  });

  describe('Related Products API', () => {
    it('GET /api/v1/products/:identifier/related returns products in same category excluding self', async () => {
      const res = await request(app).get('/api/v1/products/CU-001/related');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      for (const item of res.body.data) {
        expect(item.serialNumber).not.toBe('CU-001');
      }
    });
  });
});
