import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import {
  CATEGORY_MEASUREMENT_CONFIGS,
  INVENTORY_CATEGORIES,
  buildMeasurementDisplaySections,
  extractCategoryCodeFromSerial,
  getCustomerStockIndicator,
  getCustomerVisibleProductTags,
  isDropRetailProduct,
  normalizeCategorySlug,
  parseMeasurementsText,
  productSchema,
  resolveMeasurementConfig,
} from '@circleup/shared';

const state = vi.hoisted(() => {
  const adminUser = {
    id: '00000000-0000-4000-8000-000000000099',
    email: 'owner@circleup.in',
    name: 'CircleUp Owner',
    role: 'owner' as const,
    permissions: ['*'],
    csrfToken: 'csrf-regression-token',
    expiresAt: Date.now() + 3600_000,
    sessionId: '00000000-0000-4000-8000-000000000199',
  };

  let products: Array<Record<string, unknown>> = [];

  return {
    adminUser,
    reset(seedRows: Array<Record<string, unknown>> = []) {
      products = seedRows.map((row) => ({ ...row }));
    },
    getProducts() {
      return products;
    },
    findRow(identifier: string) {
      const trimmed = identifier.trim();
      return products.find(
        (p) =>
          p.id === trimmed ||
          String(p.serial_number || '').toUpperCase() === trimmed.toUpperCase() ||
          String(p.slug || '').toLowerCase() === trimmed.toLowerCase(),
      );
    },
  };
});

vi.mock('../../src/services/adminAuth.service.js', () => ({
  adminAuthService: {
    verifySessionToken: vi.fn().mockReturnValue(state.adminUser),
    validateSession: vi.fn().mockResolvedValue(state.adminUser),
  },
  refreshSessionTokenIfNeeded: vi.fn().mockReturnValue(null),
  SESSION_TTL_MS: 8 * 3600_000,
  IDLE_TIMEOUT_MS: 2 * 3600_000,
}));

vi.mock('../../src/services/audit.service.js', () => ({
  auditService: {
    record: vi.fn().mockResolvedValue(undefined),
    listLogs: vi.fn().mockResolvedValue({ logs: [], total: 0 }),
  },
}));

vi.mock('../../src/repositories/settings.repository.js', () => ({
  settingsRepository: {
    bumpVersion: vi.fn().mockResolvedValue(undefined),
    getSettings: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../../src/services/homepage.service.js', () => ({
  homepageService: { getHomepageData: vi.fn().mockResolvedValue({}) },
  invalidateHomepageCache: vi.fn(),
}));

vi.mock('../../src/services/supabase.service.js', () => ({
  isSupabaseConfigured: () => true,
  getSupabaseAdminClient: () => {
    const createBuilder = (table: string) => {
      const filters: Array<(row: Record<string, unknown>) => boolean> = [];
      let updateValues: Record<string, unknown> | null = null;
      let insertValues: Array<Record<string, unknown>> | null = null;
      let rangeStart = 0;
      let rangeEnd = 1000;
      let sortCol = 'created_at';
      let sortAsc = false;

      const applyFilters = () =>
        state.getProducts().filter((row) => filters.every((fn) => fn(row)));

      const builder: Record<string, any> = {
        select: () => builder,
        eq: (col: string, val: unknown) => {
          filters.push((row) => row[col] === val);
          return builder;
        },
        neq: (col: string, val: unknown) => {
          filters.push((row) => row[col] !== val);
          return builder;
        },
        in: (col: string, vals: unknown[]) => {
          filters.push((row) => vals.includes(row[col]));
          return builder;
        },
        ilike: () => builder,
        or: () => builder,
        limit: () => Promise.resolve({ data: applyFilters(), error: null }),
        order: (col: string, opts?: { ascending?: boolean }) => {
          sortCol = col;
          sortAsc = opts?.ascending !== false;
          return builder;
        },
        range: (start: number, end: number) => {
          rangeStart = start;
          rangeEnd = end;
          const matching = applyFilters().sort((a, b) => {
            const av = String(a[sortCol] ?? '');
            const bv = String(b[sortCol] ?? '');
            return sortAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
          return Promise.resolve({
            data: matching.slice(rangeStart, rangeEnd + 1),
            error: null,
            count: matching.length,
          });
        },
        update: (values: Record<string, unknown>) => {
          updateValues = values;
          return builder;
        },
        insert: (values: Record<string, unknown> | Array<Record<string, unknown>>) => {
          const list = Array.isArray(values) ? values : [values];
          insertValues = list.map((row, idx) => ({
            id: `00000000-0000-4000-8000-${String(state.getProducts().length + idx + 1).padStart(12, '0')}`,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...row,
          }));
          state.getProducts().push(...insertValues);
          return builder;
        },
        single: async () => ({
          data: insertValues?.[0] ?? null,
          error: null,
        }),
        maybeSingle: async () => {
          if (table !== 'products') return { data: null, error: null };
          const matching = applyFilters();
          const row = matching[0] ?? null;
          if (!row) return { data: null, error: null };
          if (updateValues) {
            Object.assign(row, updateValues);
          }
          return { data: { ...row }, error: null };
        },
      };
      return builder;
    };

    return {
      from: (table: string) => createBuilder(table),
    };
  },
}));

import { createApp } from '../../src/app.js';

const LEGACY_SERIAL_FIXTURES: Array<Record<string, unknown>> = [
  {
    id: '11111111-1111-4111-8111-000000005987',
    serial_number: '5987',
    slug: 'denim-mini-skirt-5987',
    name: 'Denim Mini Skirt',
    category: 'Women bottom',
    categories: ['Women bottom'],
    category_code: 'SS',
    subcategory: null,
    badge: null,
    sizes: [''],
    variants: [],
    price: 95000,
    original_price: null,
    compare_at_price: null,
    stock: 1,
    images: ['https://example.com/5987.jpg'],
    measurements: "(waist-26', hip-34', length-13')",
    measurements_data: {},
    product_type: 'Pre-Loved',
    condition: 'Gently Used',
    gender: 'Women',
    tags: ['thrift'],
    status: 'AVAILABLE',
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
  },
  {
    id: '11111111-1111-4111-8111-000000000182',
    serial_number: '182',
    slug: 'legacy-kurti-182',
    name: 'Cotton Handloom Kurti',
    category: 'Ethnic Wear',
    categories: ['Ethnic Wear'],
    category_code: 'KU',
    subcategory: 'Short Kurti',
    badge: null,
    sizes: [],
    variants: [],
    price: 125000,
    stock: 2,
    images: ['https://example.com/182.jpg'],
    measurements: 'Bust: 36 | Length: 31',
    measurements_data: { Bust: '36', Length: '31' },
    product_type: 'Fresh Find',
    condition: 'Brand New',
    gender: 'Women',
    tags: ['kurti', 'festival'],
    status: 'AVAILABLE',
    created_at: '2026-12-02T10:00:00.000Z',
    updated_at: '2026-12-02T10:00:00.000Z',
  },
  {
    id: '11111111-1111-4111-8111-000000006021',
    serial_number: '6021',
    slug: 'wool-blazer-6021',
    name: 'Tailored Wool Blazer',
    category: 'Mens upper',
    categories: ['Mens upper'],
    category_code: 'B',
    subcategory: '',
    badge: '',
    sizes: ['L'],
    variants: [{ id: 'v-6021', label: 'Size L', size: 'L', stock: 1, priceOverride: null }],
    price: 249900,
    stock: 1,
    images: ['https://example.com/6021.jpg'],
    measurements: "L (chest-50', waist-48', shoulder-20', sleeve-27', length-30')",
    measurements_data: {},
    size_category: 'mens-blazer',
    product_type: 'Pre-Loved',
    condition: 'Mint',
    gender: 'Men',
    tags: [],
    status: 'AVAILABLE',
    created_at: '2026-12-03T10:00:00.000Z',
    updated_at: '2026-12-03T10:00:00.000Z',
  },
  {
    id: '11111111-1111-4111-8111-000000002153',
    serial_number: '2153',
    slug: 'corduroy-shirt-2153',
    name: 'Corduroy Oversized Shirt',
    category: 'Women wear upperwear',
    categories: ['Women wear upperwear'],
    category_code: 'FS',
    subcategory: null,
    badge: null,
    sizes: ['', 'M'],
    variants: [],
    price: 110000,
    stock: 3,
    images: ['https://example.com/2153.jpg'],
    measurements: null,
    measurements_data: null,
    size_category: null,
    product_type: 'Pre-Loved',
    condition: 'Gently Used',
    gender: 'Unisex',
    tags: ['vintage'],
    status: 'AVAILABLE',
    created_at: '2026-12-04T10:00:00.000Z',
    updated_at: '2026-12-04T10:00:00.000Z',
  },
  {
    id: '11111111-1111-4111-8111-000000002389',
    serial_number: '2389',
    slug: 'relaxed-chinos-2389',
    name: 'Relaxed Cotton Chinos',
    category: 'Mens bottom',
    categories: ['Mens bottom'],
    category_code: 'MB-O',
    subcategory: '',
    badge: '',
    sizes: ['S'],
    variants: [],
    price: 145000,
    stock: 1,
    images: ['https://example.com/2389.jpg'],
    measurements: "S (waist-28', hip-40', inseam-23')",
    measurements_data: {},
    size_category: 'mens-pants',
    product_type: 'Pre-Loved',
    condition: 'Gently Used',
    gender: 'Men',
    tags: [],
    status: 'AVAILABLE',
    created_at: '2026-12-05T10:00:00.000Z',
    updated_at: '2026-12-05T10:00:00.000Z',
  },
  {
    id: '11111111-1111-4111-8111-000000005610',
    serial_number: '5610',
    slug: 'handmade-crochet-bag-5610',
    name: 'Handmade Crochet Bag',
    category: 'Accessories',
    categories: ['Accessories'],
    category_code: 'TCE',
    subcategory: '',
    badge: 'Handmade',
    sizes: ['Free Size'],
    variants: [],
    price: 89900,
    stock: 1,
    images: ['https://example.com/5610.jpg'],
    measurements: '-',
    measurements_data: {},
    size_category: 'none',
    product_type: 'Handcrafted',
    condition: 'Artisan Made',
    gender: 'Unisex',
    tags: ['crochet'],
    status: 'AVAILABLE',
    created_at: '2026-12-06T10:00:00.000Z',
    updated_at: '2026-12-06T10:00:00.000Z',
  },
  {
    id: '11111111-1111-4111-8111-000000005072',
    serial_number: '5072',
    slug: 'leather-loafers-5072',
    name: 'Vintage Leather Loafers',
    category: 'Footwear',
    categories: ['Footwear'],
    category_code: 'FW',
    subcategory: '',
    badge: '',
    sizes: ['UK4'],
    variants: [],
    price: 220000,
    stock: 1,
    images: ['https://example.com/5072.jpg'],
    measurements: 'UK4',
    measurements_data: {},
    size_category: 'footwear',
    product_type: 'Pre-Loved',
    condition: 'Mint',
    gender: 'Unisex',
    tags: [],
    status: 'AVAILABLE',
    created_at: '2026-12-07T10:00:00.000Z',
    updated_at: '2026-12-07T10:00:00.000Z',
  },
];

describe('CircleUp Production Corrections Regression (Backend + Shared)', () => {
  const app = createApp();
  const authHeaders = {
    Cookie: 'admin_session=valid-test-cookie',
    'X-CSRF-Token': state.adminUser.csrfToken,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    state.reset(LEGACY_SERIAL_FIXTURES);
  });

  it('Issue 1: PATCH /api/admin/products/:id/status and PATCH /api/admin/products/:id update status cleanly and persist across reads', async () => {
    const statusRes = await request(app)
      .patch(`/api/admin/products/${LEGACY_SERIAL_FIXTURES[0]!.id}/status`)
      .set(authHeaders)
      .send({ status: 'BOOKED' });

    expect(statusRes.status).toBe(200);
    expect(statusRes.body.data.status).toBe('BOOKED');
    expect(statusRes.headers['cache-control']).toContain('no-store');

    const reopenRes = await request(app)
      .get(`/api/admin/products/${LEGACY_SERIAL_FIXTURES[0]!.id}`)
      .set(authHeaders);

    expect(reopenRes.status).toBe(200);
    expect(reopenRes.body.data.status).toBe('BOOKED');

    const patchRes = await request(app)
      .patch(`/api/admin/products/${LEGACY_SERIAL_FIXTURES[2]!.serial_number}`)
      .set(authHeaders)
      .send({ status: 'SOLD' });

    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.status).toBe('SOLD');
  });

  it.each(['5987', '182', '6021', '2153', '2389', '5610', '5072'])(
    'Issue 2: edits legacy serial fixture %s without invalid payload errors and persists updates cleanly',
    async (serial) => {
      const targetRow = state.findRow(serial)!;
      expect(targetRow).toBeDefined();

      const updateRes = await request(app)
        .put(`/api/admin/products/${targetRow.id}`)
        .set(authHeaders)
        .send({
          category: targetRow.category,
          categories: targetRow.categories,
          sizes: targetRow.sizes,
          badge: targetRow.badge,
          subcategory: targetRow.subcategory,
          sizeCategory: targetRow.size_category,
          measurements: targetRow.measurements,
          measurementsData: targetRow.measurements_data,
          stock: targetRow.stock,
        });

      expect(updateRes.status).toBe(200);
      expect(updateRes.body.success).toBe(true);
      expect(updateRes.body.data.sizes).not.toContain('');
      if (serial === '5987') {
        expect(updateRes.body.data.category).toBe('womens-bottomwear');
        expect(updateRes.body.data.sizes).toEqual([]);
        expect(updateRes.body.data.variants).toEqual([]);
      }
    },
  );

  it('rejects staged publication and zero-stock availability without changing inventory', async () => {
    const row = state.getProducts()[0]!;
    Object.assign(row, { status: 'DRAFT', drop_staged: true });
    const publish = () => request(app).patch('/api/admin/products/' + row.id + '/status')
      .set(authHeaders).send({ status: 'AVAILABLE' });
    expect((await publish()).body.error.code).toBe('DROP_PRODUCT_STAGED');
    expect(row.stock).toBe(1);
    Object.assign(row, { drop_staged: false, stock: 0 });
    expect((await publish()).body.error.code).toBe('INVENTORY_CONFLICT');
    expect(row).toMatchObject({ status: 'DRAFT', stock: 0 });
  });

  it('retains total stock when clearing the last size or distributing legacy size totals', async () => {
    const row = state.getProducts()[0]!;
    Object.assign(row, { sizes: ['One Size'], variants: [{ size: 'One Size', stock: 5 }], stock: 5 });
    const res = await request(app).put('/api/admin/products/' + row.id)
      .set(authHeaders).send({ sizes: [], variants: [] });
    expect(res.body.data).toMatchObject({ stock: 5, variants: [], sizes: [] });
    row.sizes = ['S', 'M', 'L'];
    const detail = await request(app).get('/api/admin/products/' + row.id).set(authHeaders);
    expect(detail.body.data.variants.map((v: { stock: number }) => v.stock)).toEqual([2, 2, 1]);
  });

  it('resolves conflicting legacy guide fields without overriding explicit opt-outs or sets', () => {
    const tops = { sizeCategory: 'top-bralette', categoryCode: 'SET' };
    expect(resolveMeasurementConfig({ ...tops, categorySlug: 'Footwear' })?.id).toBe('footwear');
    expect(resolveMeasurementConfig({ ...tops, subcategory: 'Short Kurti' })?.id).toBe('kurti');
    expect(resolveMeasurementConfig({ ...tops, categoryCode: 'TCE', categorySlug: 'Accessories' })?.id).toBe('item-dimensions');
    expect(resolveMeasurementConfig({ sizeCategory: 'skirt', categoryCode: 'WB-J' })?.id).toBe('womens-bottomwear');
    expect(resolveMeasurementConfig({ sizeCategory: 'skirt', categoryCode: 'SS' })?.id).toBe('skirt');
    expect(resolveMeasurementConfig({ sizeCategory: 'co-ord-set', subcategory: 'Long Kurti' })?.id).toBe('co-ord-set');
    expect(resolveMeasurementConfig({ sizeCategory: 'none', categorySlug: 'Footwear' })).toBeUndefined();
  });

  it('Issue 2: returns field-specific validation details instead of opaque generic message on bad input', async () => {
    const res = await request(app)
      .post('/api/admin/products')
      .set(authHeaders)
      .send({
        name: '',
        price: -50,
        category: 'unsupported-weird-cat',
        images: ['https://example.com/a.jpg'],
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.message).toContain('name');
    expect(res.body.error.details.length).toBeGreaterThanOrEqual(2);
  });

  it('Issue 3 & 4: admin product listing uses server-side pagination, sorting, and no-store cache headers', async () => {
    const res = await request(app)
      .get('/api/admin/products?page=2&limit=3&sort=price-desc')
      .set(authHeaders);

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body.meta).toMatchObject({
      total: 7,
      page: 2,
      limit: 3,
      totalPages: 3,
      hasNext: true,
    });
    expect(res.body.data).toHaveLength(3);
  });

  it('Issue 6: preserves unselected/empty sizes and never injects phantom One Size', async () => {
    const createRes = await request(app)
      .post('/api/admin/products')
      .set(authHeaders)
      .send({
        name: 'Tote Without Size',
        price: 150000,
        stock: 2,
        category: 'accessories',
        categories: ['accessories'],
        sizes: [],
        variants: [],
        images: ['https://example.com/tote.jpg'],
        sizeCategory: 'none',
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.data.sizes).toEqual([]);
    expect(createRes.body.data.variants).toEqual([]);

    const unselectRes = await request(app)
      .put(`/api/admin/products/${createRes.body.data.id}`)
      .set(authHeaders)
      .send({ sizes: [], variants: [], stock: 2 });

    expect(unselectRes.status).toBe(200);
    expect(unselectRes.body.data.sizes).toEqual([]);
    expect(unselectRes.body.data.variants).toEqual([]);
  });

  it('Issue 8, 9, 10: shared measurement parser, category configs, stock indicators, and visible tag filters work accurately', () => {
    const parsed5987 = parseMeasurementsText("(waist-26', hip-34', length-13')");
    expect(parsed5987).toEqual({ Waist: '26', Hip: '34', Length: '13' });

    const parsedCoord = parseMeasurementsText(
      "L {Kurti (bust-46', waist-46', length-30') Pants (waist-36', hip-50', inseam-24')}",
    );
    expect(parsedCoord).toMatchObject({
      'Top Bust': '46',
      'Top Waist': '46',
      'Top Length': '30',
      'Bottom Waist': '36',
      'Bottom Hip': '50',
      'Bottom Inseam': '24',
    });

    const coordCfg = resolveMeasurementConfig({ categoryCode: 'SET' });
    expect(coordCfg?.id).toBe('co-ord-set');
    const coordSections = buildMeasurementDisplaySections(parsedCoord, coordCfg);
    expect(coordSections.map((s) => s.title)).toEqual(['Top Measurements', 'Bottomwear Measurements']);

    expect(CATEGORY_MEASUREMENT_CONFIGS.kurti?.dimensions).toEqual(
      expect.arrayContaining(['Bust', 'Waist', 'Hip', 'Shoulder', 'Armhole', 'Sleeve Length', 'Length']),
    );
    expect(CATEGORY_MEASUREMENT_CONFIGS['womens-bottomwear']?.dimensions).toEqual(
      expect.arrayContaining(['Waist', 'Hip', 'Rise', 'Inseam', 'Outseam', 'Leg Opening', 'Length']),
    );
    expect(CATEGORY_MEASUREMENT_CONFIGS.saree?.dimensions).toEqual(['Saree Length', 'Saree Width']);
    expect(CATEGORY_MEASUREMENT_CONFIGS.blouse?.dimensions).toEqual(
      expect.arrayContaining(['Bust', 'Underbust', 'Waist', 'Shoulder', 'Armhole', 'Sleeve Length', 'Length']),
    );

    expect(
      getCustomerVisibleProductTags({
        tags: ['thrift', 'Pre-loved', 'Handloom Silk', 'Festival Edit', '5987', 'SS'],
        serialNumber: '5987',
        categoryCode: 'SS',
      }),
    ).toEqual(['Handloom Silk', 'Festival Edit']);

    expect(getCustomerStockIndicator({ stock: 4, status: 'AVAILABLE', productType: 'Fresh Find' })).toMatchObject({
      tone: 'green',
      label: 'In stock',
    });
    expect(getCustomerStockIndicator({ stock: 2, status: 'AVAILABLE', productType: 'Fresh Find' })).toMatchObject({
      tone: 'amber',
      label: 'Limited stock — only 2 left',
    });
    expect(getCustomerStockIndicator({ stock: 1, status: 'AVAILABLE', productType: 'Fresh Find' })).toMatchObject({
      tone: 'red',
      label: 'Only 1 left',
    });
    expect(getCustomerStockIndicator({ stock: 1, status: 'AVAILABLE', productType: 'Pre-Loved' })).toMatchObject({
      tone: 'red',
      label: 'Only one available',
    });
    expect(getCustomerStockIndicator({ stock: 0, status: 'SOLD_OUT', productType: 'Pre-Loved' })).toMatchObject({
      tone: 'neutral',
      label: 'Sold out',
    });
  });

  it('Issue 11: Kurti and Womens Bottomwear integrate across codes, normalization, schema validation, and Drop Management', async () => {
    expect(normalizeCategorySlug('Women bottom')).toBe('womens-bottomwear');
    expect(normalizeCategorySlug('Short Kurti')).toBe('kurti');
    expect(extractCategoryCodeFromSerial('KU-104')).toBe('KU');
    expect(extractCategoryCodeFromSerial('WB-205')).toBe('WB');
    expect(INVENTORY_CATEGORIES.KU?.defaultCategorySlug).toBe('kurti');
    expect(INVENTORY_CATEGORIES.WB?.defaultCategorySlug).toBe('womens-bottomwear');

    const kurtiRes = await request(app)
      .post('/api/admin/products')
      .set(authHeaders)
      .send({
        name: 'Chikankari Cotton Kurti',
        price: 165000,
        stock: 3,
        category: 'kurti',
        categories: ['kurti'],
        categoryCode: 'KU',
        sizeCategory: 'kurti',
        measurementsData: { Bust: '38.5', Length: '42', 'Sleeve Length': '17.5' },
        images: ['https://example.com/kurti.jpg'],
        sizes: ['M', 'L'],
      });

    expect(kurtiRes.status).toBe(201);
    expect(kurtiRes.body.data.category).toBe('kurti');
    expect(kurtiRes.body.data.measurementsData).toEqual({ Bust: '38.5', Length: '42', 'Sleeve Length': '17.5' });
    expect(isDropRetailProduct(kurtiRes.body.data)).toBe(true);
    expect(productSchema.safeParse(kurtiRes.body.data).success).toBe(true);
  });
});
