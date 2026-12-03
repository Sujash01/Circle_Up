import { describe, it, expect, vi } from 'vitest';
import {
  mapSupabaseRowToProductItem,
  supabaseCatalogService,
  PUBLIC_STOREFRONT_STATUSES,
  generateUniqueSerialNumber,
  generateUniqueSlug,
} from '../../src/services/supabaseCatalog.service.js';
import { NotFoundError, BadRequestError, ConflictError, ServiceUnavailableError } from '../../src/errors/AppError.js';

describe('Supabase Catalog Service - Unit Tests', () => {
  describe('Drop Management catalogue safeguards', () => {
    const productRow = {
      id: '11111111-2222-4333-8444-555555555555',
      serial_number: 'CU-001',
      name: 'Bag',
      slug: 'bag',
      category: 'accessories',
      status: 'PUBLISHED',
      price: 10000,
      stock: 1,
    };

    it.each([
      { status: 'DRAFT' },
      { status: 'MISSING' },
      { status: 'ARCHIVED' },
      { status: 'NEED_ATTENTION' },
      { drop_staged: true },
      { deleted_at: '2026-12-03T08:00:00Z' },
    ])('rejects private product detail even when the service role can see the row %j', async (privateFields) => {
      const client = {
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({ data: { ...productRow, ...privateFields }, error: null }),
        }),
      } as never;
      await expect(supabaseCatalogService.getProductByIdentifier(productRow.id, client)).rejects.toBeInstanceOf(NotFoundError);
    });

    it('writes the privacy marker along with the initial draft insert', async () => {
      const insert = vi.fn().mockReturnThis();
      const client = {
        from: vi.fn().mockReturnValue({
          insert,
          select: vi.fn().mockReturnThis(),
          single: vi.fn().mockResolvedValue({ data: { ...productRow, status: 'DRAFT' }, error: null }),
        }),
      } as never;
      await supabaseCatalogService.createProduct({
        serialNumber: productRow.serial_number, name: productRow.name, slug: productRow.slug,
        category: productRow.category, price: productRow.price, stock: productRow.stock, status: 'PUBLISHED',
      }, client, { stageForDrop: true });
      expect(insert).toHaveBeenCalledWith(expect.objectContaining({ status: 'DRAFT', drop_staged: true }));
    });

    it('archives a drop-linked product while keeping existing order-based deletion protections', async () => {
      const rpc = vi.fn().mockResolvedValueOnce({
        error: { code: '23503', message: 'violates foreign key constraint "drop_products_product_id_fkey"' },
      }).mockResolvedValueOnce({
        error: { code: '23503', message: 'PRODUCT_IN_ORDERS' },
      });
      const client = {
        rpc,
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({ data: productRow, error: null }),
        }),
      } as never;
      const archive = vi.spyOn(supabaseCatalogService, 'softDeleteProduct').mockResolvedValue({ message: 'Archived' });
      try {
        await expect(supabaseCatalogService.permanentDeleteProduct(productRow.id, client)).resolves.toMatchObject({
          archivedForDrop: true,
        });
        expect(archive).toHaveBeenCalledWith(productRow.id, client);
        await expect(supabaseCatalogService.permanentDeleteProduct(productRow.id, client)).rejects.toMatchObject({
          code: 'PRODUCT_IN_ORDERS',
        });
        expect(archive).toHaveBeenCalledTimes(1);
      } finally {
        archive.mockRestore();
      }
    });

    it('restores archived staged stock as a private draft', async () => {
      const client = {} as never;
      const update = vi.spyOn(supabaseCatalogService, 'updateProduct')
        .mockRejectedValueOnce(new ConflictError('Still staged', 'DROP_PRODUCT_STAGED'))
        .mockResolvedValueOnce(mapSupabaseRowToProductItem({ ...productRow, status: 'DRAFT' }));
      try {
        await expect(supabaseCatalogService.restoreProduct(productRow.id, client)).resolves.toEqual({
          message: 'Product CU-001 restored as a private draft.',
        });
        expect(update).toHaveBeenNthCalledWith(1, productRow.id, { status: 'PUBLISHED' }, client);
        expect(update).toHaveBeenNthCalledWith(2, productRow.id, { status: 'DRAFT' }, client);
      } finally {
        update.mockRestore();
      }
    });
  });

  describe('mapSupabaseRowToProductItem', () => {
    it('correctly maps full snake_case row to camelCase IProductItem without data loss', () => {
      const rawRow = {
        id: '11111111-2222-3333-4444-555555555555',
        serial_number: 'CU-DJ-042',
        name: 'Vintage Denim Jacket',
        slug: 'vintage-denim-jacket-cu-dj-042',
        description: 'Classic 90s vintage washed denim jacket',
        price: 349900, // in paise
        original_price: 499900,
        compare_at_price: 399900,
        stock: 3,
        images: ['https://example.com/img1.jpg', 'https://example.com/img2.jpg'],
        image_details: [{
          url: 'https://example.com/img1.jpg',
          originalUrl: 'https://example.com/img1-original.png',
          focusX: 35,
          focusY: 28,
          zoom: 1.2,
          alt: 'Front view',
          isCover: true,
          order: 0,
        }],
        sizes: ['M', 'L'],
        variants: [{ id: 'v1', label: 'Medium', size: 'M', stock: 1, priceOverride: 349900 }],
        category: 'mens-upperwear',
        category_label: "Men's Upperwear",
        category_code: 'DJ',
        size_category: 'mens-blazer',
        subcategory: 'Denim',
        product_type: 'Pre-Loved',
        condition: 'Gently Used',
        gender: 'Men',
        measurements: 'Chest 42 in, Length 26 in',
        measurements_data: { chest: '42', length: '26' },
        maker_note: 'Hand-inspected vintage denim',
        tags: ['vintage', 'denim', '90s'],
        featured: true,
        is_new_arrival: true,
        chest_pick: true,
        badge: 'Rare Find',
        sku: 'SKU-DJ-042',
        seo_title: 'Rare Vintage Denim Jacket | CircleUp',
        seo_description: 'Authentic 90s washed denim jacket.',
        status: 'AVAILABLE',
        created_at: '2026-11-20T10:00:00.000Z',
        updated_at: '2026-11-20T12:00:00.000Z',
      };

      const mapped = mapSupabaseRowToProductItem(rawRow);

      expect(mapped.id).toBe('11111111-2222-3333-4444-555555555555');
      expect(mapped._id).toBe('11111111-2222-3333-4444-555555555555');
      expect(mapped.serialNumber).toBe('CU-DJ-042');
      expect(mapped.categoryCode).toBe('DJ');
      expect(mapped.sizeCategory).toBe('mens-blazer');
      expect(mapped.measurements).toBe('Chest 42 in, Length 26 in');
      expect(mapped.name).toBe('Vintage Denim Jacket');
      expect(mapped.slug).toBe('vintage-denim-jacket-cu-dj-042');
      expect(mapped.price).toBe(349900);
      expect(mapped.originalPrice).toBe(499900);
      expect(mapped.compareAtPrice).toBe(399900);
      expect(mapped.stock).toBe(3);
      expect(mapped.images).toEqual(['https://example.com/img1.jpg', 'https://example.com/img2.jpg']);
      expect(mapped.imageDetails?.[0]).toMatchObject({
        originalUrl: 'https://example.com/img1-original.png',
        focusX: 35,
        focusY: 28,
        zoom: 1.2,
      });
      expect(mapped.sizes).toEqual(['M', 'L']);
      expect(mapped.category).toBe('mens-upperwear');
      expect(mapped.categoryLabel).toBe("Men's Upperwear");
      expect(mapped.condition).toBe('Gently Used');
      expect(mapped.gender).toBe('Men');
      expect(mapped.badge).toBe('Rare Find');
      expect(mapped.featured).toBe(true);
      expect(mapped.chestPick).toBe(true);
      expect(mapped.isNewArrival).toBe(true);
      expect(mapped.status).toBe('AVAILABLE');
      expect(mapped.createdAt).toBe('2026-11-20T10:00:00.000Z');
      expect(mapped.updatedAt).toBe('2026-11-20T12:00:00.000Z');
    });

    it('extracts categoryCode from serialNumber if category_code column is missing', () => {
      const row = {
        id: '22222222-3333-4444-5555-666666666666',
        serial_number: 'CU-WB-J-009',
        name: 'Wide Leg Jeans',
        price: 250000,
        stock: 1,
      };

      const mapped = mapSupabaseRowToProductItem(row);
      expect(mapped.categoryCode).toBe('WB-J');
      expect(mapped.status).toBe('AVAILABLE');
    });

    it('defaults status to SOLD_OUT when stock is 0 and status is missing', () => {
      const row = {
        id: '33333333-4444-5555-6666-777777777777',
        serial_number: 'CU-SET-001',
        name: 'Co-ord Set',
        price: 150000,
        stock: 0,
      };

      const mapped = mapSupabaseRowToProductItem(row);
      expect(mapped.stock).toBe(0);
      expect(mapped.status).toBe('SOLD_OUT');
    });
  });

  describe('supabaseCatalogService.listProducts', () => {
    it('applies visibility filtering to include public storefront statuses only', async () => {
      const mockSelect = vi.fn().mockReturnThis();
      const mockIn = vi.fn().mockReturnThis();
      const mockOrder = vi.fn().mockReturnThis();
      const mockRange = vi.fn().mockResolvedValue({
        data: [
          {
            id: 'aaa-111',
            serial_number: 'CU-001',
            name: 'Dress 1',
            price: 200000,
            stock: 2,
            status: 'PUBLISHED',
          },
        ],
        error: null,
        count: 1,
      });

      const mockClient = {
        from: vi.fn().mockReturnValue({
          select: mockSelect,
          in: mockIn,
          order: mockOrder,
          range: mockRange,
        }),
      } as any;

      const result = await supabaseCatalogService.listProducts({ page: 1, limit: 10 }, mockClient);

      expect(mockClient.from).toHaveBeenCalledWith('storefront_public_products');
      expect(mockIn).toHaveBeenCalledWith('status', PUBLIC_STOREFRONT_STATUSES);
      expect(result.products).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.page).toBe(1);
      expect(result.limit).toBe(10);
      expect(result.totalPages).toBe(1);
      expect(result.hasNext).toBe(false);
      expect(result.hasPrev).toBe(false);
    });

    it('applies search across name, serial_number, description, and subcategory using or()', async () => {
      const mockSelect = vi.fn().mockReturnThis();
      const mockIn = vi.fn().mockReturnThis();
      const mockOr = vi.fn().mockReturnThis();
      const mockOrder = vi.fn().mockReturnThis();
      const mockRange = vi.fn().mockResolvedValue({
        data: [],
        error: null,
        count: 0,
      });

      const mockClient = {
        from: vi.fn().mockReturnValue({
          select: mockSelect,
          in: mockIn,
          or: mockOr,
          order: mockOrder,
          range: mockRange,
        }),
      } as any;

      await supabaseCatalogService.listProducts({ search: 'vintage velvet' }, mockClient);

      expect(mockOr).toHaveBeenCalledWith(expect.stringContaining('name.ilike.%vintage velvet%'));
      expect(mockOr).toHaveBeenCalledWith(expect.stringContaining('description.ilike.%vintage velvet%'));
      expect(mockOr).toHaveBeenCalledWith(expect.stringContaining('subcategory.ilike.%vintage velvet%'));
      expect(mockOr).toHaveBeenCalledWith(expect.stringContaining('serial_number.ilike.%vintage velvet%'));
    });

    it('surfaces a Supabase query error instead of returning an empty catalogue', async () => {
      const mockQuery = {
        select: vi.fn().mockReturnThis(),
        in: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        range: vi.fn().mockResolvedValue({ data: null, error: { message: 'database unavailable' }, count: null }),
      };
      const mockClient = { from: vi.fn().mockReturnValue(mockQuery) } as any;

      await expect(supabaseCatalogService.listProducts({}, mockClient)).rejects.toBeInstanceOf(ServiceUnavailableError);
      expect(mockClient.from.mock.calls).toEqual([['storefront_public_products']]);
    });
  });

  describe('supabaseCatalogService.getProductByIdentifier', () => {
    it('returns product when found with active status', async () => {
      const mockMaybeSingle = vi.fn().mockResolvedValue({
        data: {
            id: '44444444-5555-6666-7777-888888888888',
            serial_number: 'CU-SET-100',
            name: 'Floral Co-ord',
            slug: 'floral-co-ord-cu-set-100',
            price: 180000,
            stock: 1,
            status: 'ACTIVE',
          },
        error: null,
      });

      const mockEq = vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEq });
      const mockClient = {
        from: vi.fn().mockReturnValue({ select: mockSelect }),
      } as any;

      const product = await supabaseCatalogService.getProductByIdentifier('CU-SET-100', mockClient);

      expect(product.serialNumber).toBe('CU-SET-100');
      expect(product.status).toBe('ACTIVE');
    });

    it('throws NotFoundError when product has an internal hidden status (e.g. DRAFT)', async () => {
      const mockMaybeSingle = vi.fn().mockResolvedValue({
        data: {
            id: '55555555-6666-7777-8888-999999999999',
            serial_number: 'CU-DRAFT-01',
            name: 'Unpublished Item',
            price: 180000,
            stock: 1,
            status: 'DRAFT',
          },
        error: null,
      });

      const mockEq = vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEq });
      const mockClient = {
        from: vi.fn().mockReturnValue({ select: mockSelect }),
      } as any;

      await expect(
        supabaseCatalogService.getProductByIdentifier('CU-DRAFT-01', mockClient)
      ).rejects.toThrow(NotFoundError);
    });

    it('throws NotFoundError when database returns empty array', async () => {
      const mockMaybeSingle = vi.fn().mockResolvedValue({
        data: null,
        error: null,
      });

      const mockEq = vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEq });
      const mockClient = {
        from: vi.fn().mockReturnValue({ select: mockSelect }),
      } as any;

      await expect(
        supabaseCatalogService.getProductByIdentifier('NONEXISTENT', mockClient)
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe('supabaseCatalogService.getRelatedProducts', () => {
    it('queries products in the same category excluding the current product', async () => {
      const mockTarget = {
        id: '66666666-7777-8888-9999-000000000000',
        serialNumber: 'CU-ACC-01',
        category: 'accessories',
        status: 'PUBLISHED',
      };

      vi.spyOn(supabaseCatalogService, 'getProductByIdentifier').mockResolvedValue(mockTarget as any);

      const mockOr = vi.fn().mockResolvedValue({
        data: [
          {
            id: '77777777-8888-9999-0000-111111111111',
            serial_number: 'CU-ACC-02',
            name: 'Leather Bag',
            category: 'accessories',
            price: 250000,
            stock: 1,
            status: 'PUBLISHED',
          },
        ],
        error: null,
      });

      const mockFallbackLimit = vi.fn().mockResolvedValue({ data: [] });
      const mockFallbackOrder = vi.fn().mockReturnValue({ limit: mockFallbackLimit });
      const mockFallbackIn = vi.fn().mockReturnValue({ order: mockFallbackOrder });
      const mockNot = vi.fn().mockReturnValue({ in: mockFallbackIn });

      const mockLimit = vi.fn().mockReturnValue({ or: mockOr });
      const mockOrder = vi.fn().mockReturnValue({ limit: mockLimit });
      const mockIn = vi.fn().mockReturnValue({ order: mockOrder });
      const mockNeq = vi.fn().mockReturnValue({ in: mockIn });
      const mockSelect = vi.fn().mockReturnValue({ neq: mockNeq, not: mockNot });

      const mockClient = {
        from: vi.fn().mockReturnValue({ select: mockSelect }),
      } as any;

      const related = await supabaseCatalogService.getRelatedProducts('CU-ACC-01', 4, mockClient);

      expect(mockNeq).toHaveBeenCalledWith('id', '66666666-7777-8888-9999-000000000000');
      expect(mockOr).toHaveBeenCalledWith('category.eq.accessories,categories.cs.{accessories}');
      expect(related).toHaveLength(1);
      expect(related[0].serialNumber).toBe('CU-ACC-02');
    });
  });

  describe('Admin Operations', () => {
    it('createProduct validates price and inserts product', async () => {
      const mockSingle = vi.fn().mockResolvedValue({
        data: {
          id: '88888888-9999-0000-1111-222222222222',
          serial_number: 'CU-099',
          name: 'New Product',
          slug: 'new-product-cu-099',
          price: 199900,
          stock: 5,
          status: 'PUBLISHED',
        },
        error: null,
      });

      const mockInsert = vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({ single: mockSingle }),
      });

      const mockClient = {
        from: vi.fn().mockReturnValue({
          insert: mockInsert,
          select: vi.fn().mockReturnValue({ count: 10 }),
        }),
      } as any;

      const result = await supabaseCatalogService.createProduct(
        {
          name: 'New Product',
          price: 199900,
          serialNumber: 'CU-099',
          stock: 5,
          images: ['https://example.com/product-800.webp'],
          imageDetails: [{
            url: 'https://example.com/product-800.webp',
            originalUrl: 'https://example.com/product-original.png',
            alt: 'Front view',
            isCover: true,
            order: 0,
            focusX: 65,
            focusY: 25,
            zoom: 1.5,
          }],
        },
        mockClient
      );

      expect(result.serialNumber).toBe('CU-099');
      expect(result.price).toBe(199900);
      expect(result.stock).toBe(5);
      expect(mockInsert.mock.calls[0]?.[0]).toMatchObject({
        image_details: [{
          originalUrl: 'https://example.com/product-original.png',
          focusX: 65,
          focusY: 25,
          zoom: 1.5,
        }],
      });
    });

    it('writes model-only measurement and maker fields to their existing SQL columns', async () => {
      const mockSingle = vi.fn().mockResolvedValue({
        data: { id: '88888888-9999-0000-1111-222222222222', serial_number: 'CU-099', name: 'Measured', slug: 'measured', price: 1, stock: 1 },
        error: null,
      });
      const mockInsert = vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ single: mockSingle }) });
      const mockClient = { from: vi.fn().mockReturnValue({ insert: mockInsert }) } as any;
      await supabaseCatalogService.createProduct({
        name: 'Measured', price: 1, serialNumber: 'CU-099', measurements: 'Chest 40', makerNote: 'Hand checked',
      }, mockClient);
      expect(mockInsert.mock.calls[0]?.[0]).toMatchObject({
        measurements: 'Chest 40', maker_note: 'Hand checked', measurements_data: {},
      });
    });

    it('auto-generates unique prefixed serial numbers when given a bare prefix like EX- or FW-', async () => {
      const insertedSerials: string[] = [];
      const mockClient = {
        from: vi.fn().mockReturnValue({
          select: vi.fn((cols: string) => {
            if (cols === 'serial_number') {
              return {
                ilike: vi.fn().mockReturnValue({
                  limit: vi.fn().mockResolvedValue({
                    data: [{ serial_number: 'EX-001' }],
                    error: null,
                  }),
                }),
              };
            }
            return {};
          }),
          insert: vi.fn((row: Record<string, unknown>) => {
            insertedSerials.push(String(row.serial_number));
            return {
              select: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: {
                    ...row,
                    id: '99999999-1111-2222-3333-444444444444',
                  },
                  error: null,
                }),
              }),
            };
          }),
        }),
      } as any;

      const created = await supabaseCatalogService.createProduct(
        {
          name: 'Vintage Book',
          price: 45000,
          serialNumber: 'EX-',
          category: 'thrifted-treasure',
        },
        mockClient,
      );

      expect(insertedSerials).toEqual(['EX-002']);
      expect(created.serialNumber).toBe('EX-002');
    });

    it('rejects non-integer monetary values before writing', async () => {
      await expect(supabaseCatalogService.createProduct({ name: 'Fractional', price: 1.5 }, {} as any)).rejects.toThrow(BadRequestError);
    });

    it('rejects negative or missing prices on creation', async () => {
      const mockClient = {} as any;

      await expect(
        supabaseCatalogService.createProduct({ name: 'Invalid', price: -50 }, mockClient)
      ).rejects.toThrow(BadRequestError);

      await expect(
        supabaseCatalogService.createProduct({ name: '', price: 1000 }, mockClient)
      ).rejects.toThrow(BadRequestError);
    });

    it('permanentDeleteProduct blocks deletion if product is in order_items', async () => {
      const mockMaybeSingle = vi.fn().mockResolvedValue({ data: { id: 'product-uuid', serial_number: 'CU-ORDERED-01', name: 'Ordered', slug: 'ordered', price: 100, stock: 1, status: 'ARCHIVED' }, error: null });
      const mockEq = vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
      const mockRpc = vi.fn().mockResolvedValue({ data: null, error: { code: '23503', message: 'PRODUCT_IN_ORDERS' } });
      const mockClient = {
        from: vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq: mockEq }) }),
        rpc: mockRpc,
      } as any;

      await expect(
        supabaseCatalogService.permanentDeleteProduct('CU-ORDERED-01', mockClient)
      ).rejects.toThrow(BadRequestError);
      expect(mockRpc).toHaveBeenCalledWith('delete_product_if_unordered', { p_product_id: 'product-uuid' });
    });

    it('getAdminProduct retrieves product with internal hidden status (e.g. DRAFT/ARCHIVED)', async () => {
      const draftRow = {
        id: '22222222-3333-4444-5555-666666666666',
        serial_number: 'CU-DRAFT-01',
        name: 'Draft Piece',
        slug: 'draft-piece-cu-draft-01',
        price: 150000,
        stock: 1,
        status: 'DRAFT',
      };
      const mockMaybeSingle = vi.fn().mockResolvedValue({ data: draftRow, error: null });
      const mockEq = vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
      const mockClient = {
        from: vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq: mockEq }) }),
      } as any;

      const result = await supabaseCatalogService.getAdminProduct('CU-DRAFT-01', mockClient);
      expect(result.serialNumber).toBe('CU-DRAFT-01');
      expect(result.status).toBe('DRAFT');
    });

    it('updateProduct resolves target product by slug and updates its attributes and serialNumber', async () => {
      const existingRow = {
        id: '33333333-4444-5555-6666-777777777777',
        serial_number: 'CU-010',
        name: 'Silk Top',
        slug: 'silk-top-cu-010',
        price: 200000,
        stock: 2,
        status: 'AVAILABLE',
      };
      const updatedRow = {
        ...existingRow,
        serial_number: 'CU-010-MOD',
        price: 250000,
        images: ['https://circleup.supabase.co/storage/v1/object/public/product-images/products/hash/uuid/800w.webp'],
      };

      const mockMaybeSingle = vi.fn().mockResolvedValueOnce({ data: existingRow, error: null })
        .mockResolvedValueOnce({ data: updatedRow, error: null });
      const mockEq = vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle, select: vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle }) });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
      const mockClient = {
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({ eq: mockEq }),
          update: mockUpdate,
        }),
      } as any;

      const result = await supabaseCatalogService.updateProduct(
        'silk-top-cu-010',
        {
          serialNumber: 'CU-010-MOD',
          price: 250000,
          images: ['https://circleup.supabase.co/storage/v1/object/public/product-images/products/hash/uuid/800w.webp'],
        },
        mockClient
      );

      expect(result.serialNumber).toBe('CU-010-MOD');
      expect(result.price).toBe(250000);
      expect(result.images).toEqual(['https://circleup.supabase.co/storage/v1/object/public/product-images/products/hash/uuid/800w.webp']);
      expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({
        serial_number: 'CU-010-MOD',
        price: 250000,
        images: ['https://circleup.supabase.co/storage/v1/object/public/product-images/products/hash/uuid/800w.webp'],
      }));
    });

    it('persists framing, keeps it with the image on reorder, and removes metadata on replacement', async () => {
      const first = '/first.webp';
      const second = '/second.webp';
      const replacement = '/replacement.webp';
      const firstDetail = { url: first, alt: 'First', isCover: true, order: 0, width: 800 };
      const secondDetail = {
        url: second, alt: 'Second', isCover: false, order: 1,
        originalUrl: 'https://example.com/second.png', focusX: 30, focusY: 60, zoom: 1.5,
      };
      let row = {
        id: '33333333-4444-5555-6666-777777777777',
        serial_number: 'CU-010',
        name: 'Silk Top',
        price: 250000,
        stock: 2,
        status: 'AVAILABLE',
        product_type: 'Handcrafted',
        images: [first, second],
        image_details: [firstDetail],
      };
      const read = () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) });
      const update = vi.fn((data: Partial<typeof row>) => {
        const query = {
          eq: () => query,
          select: () => ({
            maybeSingle: async () => {
              row = { ...row, ...data };
              return { data: row, error: null };
            },
          }),
        };
        return query;
      });
      const client = { from: () => ({ select: read, update }) } as never;

      await supabaseCatalogService.updateProduct('CU-010', {
        imageDetails: [secondDetail], condition: 'Brand New',
      }, client);
      const reopened = await supabaseCatalogService.getAdminProduct('CU-010', client);
      expect(reopened.imageDetails).toEqual([firstDetail, secondDetail]);
      expect(reopened.productType).toBe('Handcrafted');
      expect(update.mock.calls[0]?.[0]).not.toHaveProperty('product_type');

      await supabaseCatalogService.updateProduct('CU-010', { images: [second, first] }, client);
      expect(row.image_details).toEqual([
        { ...secondDetail, isCover: true, order: 0 },
        { ...firstDetail, isCover: false, order: 1 },
      ]);

      const replaced = await supabaseCatalogService.updateProduct('CU-010', { images: [replacement, first] }, client);
      expect(replaced.images).toEqual([replacement, first]);
      expect(replaced.imageDetails).toEqual([{ ...firstDetail, isCover: false, order: 1 }]);
      expect(row.image_details).toEqual(replaced.imageDetails);
    });

    it('writes a measurement clear to existing columns without altering stock or classification', async () => {
      const row = {
        id: '33333333-4444-5555-6666-777777777777', serial_number: 'FW-010',
        name: 'Measured Boot', price: 200000, stock: 2, product_type: 'Handcrafted',
        measurements: 'Insole Length: 9"', measurements_data: { 'Insole Length': '9"' },
        variants: [{ id: 'boot-7', size: 'UK 7', label: 'UK 7', stock: 2, measurements: { 'Insole Length': '9"' } }],
      };
      const read = () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) });
      const update = vi.fn((patch: Record<string, unknown>) => ({
        eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: { ...row, ...patch }, error: null }) }) }),
      }));
      const client = { from: () => ({ select: read, update }) } as never;
      const edited = await supabaseCatalogService.updateProduct('FW-010', { name: 'Renamed Boot' }, client);
      expect(edited.measurements).toBe(row.measurements);
      expect(update.mock.calls[0]?.[0]).not.toHaveProperty('measurements_data');

      const cleared = await supabaseCatalogService.updateProduct('FW-010', {
        sizeCategory: 'none', measurements: null, measurementsData: {},
      }, client);
      expect(update.mock.calls[1]?.[0]).toMatchObject({ size_category: 'none', measurements: null, measurements_data: {} });
      expect(update.mock.calls[1]?.[0]).not.toHaveProperty('stock');
      expect(update.mock.calls[1]?.[0]?.variants).toEqual([{ id: 'boot-7', size: 'UK 7', label: 'UK 7', stock: 2 }]);
      expect(cleared).toMatchObject({ sizeCategory: 'none', measurementsData: {}, stock: 2, productType: 'Handcrafted' });
      expect(cleared.measurements).toBeUndefined();
    });

    describe('permanentDeleteProduct', () => {
      const mockProduct = {
        id: '44444444-5555-6666-7777-888888888888',
        serial_number: 'CU-DEL-01',
        name: 'Delete Me Product',
      };

      it('calls delete_product_if_unordered RPC and returns success when RPC is available', async () => {
        const mockRpc = vi.fn().mockResolvedValue({
          data: [{ deleted_id: mockProduct.id, serial_number: mockProduct.serial_number }],
          error: null,
        });
        const mockMaybeSingle = vi.fn().mockResolvedValue({ data: mockProduct, error: null });
        const mockEq = vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
        const mockClient = {
          rpc: mockRpc,
          from: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({ eq: mockEq }),
          }),
        } as any;

        const res = await supabaseCatalogService.permanentDeleteProduct('CU-DEL-01', mockClient);
        expect(res).toEqual({
          message: 'Product CU-DEL-01 permanently removed.',
        });
        expect(mockRpc).toHaveBeenCalledWith('delete_product_if_unordered', {
          p_product_id: mockProduct.id,
        });
      });

      it('safely falls back when RPC is missing from schema cache (PGRST202) and verifies orders before deletion', async () => {
        const mockRpc = vi.fn().mockResolvedValue({
          data: null,
          error: {
            code: 'PGRST202',
            message: 'Could not find the function public.delete_product_if_unordered(p_product_id) in the schema cache',
          },
        });
        const mockProductMaybeSingle = vi.fn().mockResolvedValue({ data: mockProduct, error: null });

        // Order items check: returns empty (clean)
        const mockOrderItemsLimit = vi.fn().mockResolvedValue({ data: [], error: null });
        const mockOrderItemsOr = vi.fn().mockReturnValue({ limit: mockOrderItemsLimit });

        // Reservations check: returns empty (clean)
        const mockReservationsLimit = vi.fn().mockResolvedValue({ data: [], error: null });
        const mockReservationsEq = vi.fn().mockReturnValue({ limit: mockReservationsLimit });

        // Product delete
        const mockDeleteSelect = vi.fn().mockResolvedValue({
          data: [{ id: mockProduct.id, serial_number: mockProduct.serial_number }],
          error: null,
        });
        const mockDeleteEq = vi.fn().mockReturnValue({ select: mockDeleteSelect });
        const mockDelete = vi.fn().mockReturnValue({ eq: mockDeleteEq });

        const mockClient = {
          rpc: mockRpc,
          from: vi.fn((table: string) => {
            if (table === 'products') {
              return {
                select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ maybeSingle: mockProductMaybeSingle }) }),
                delete: mockDelete,
              };
            }
            if (table === 'order_items') {
              return {
                select: vi.fn().mockReturnValue({ or: mockOrderItemsOr }),
              };
            }
            if (table === 'stock_reservations') {
              return {
                select: vi.fn().mockReturnValue({ eq: mockReservationsEq }),
              };
            }
            return {};
          }),
        } as any;

        const res = await supabaseCatalogService.permanentDeleteProduct('CU-DEL-01', mockClient);
        expect(res).toEqual({
          message: 'Product CU-DEL-01 permanently removed.',
        });
        expect(mockDelete).toHaveBeenCalled();
      });

      it('rejects deletion via fallback with PRODUCT_IN_ORDERS when product is referenced in order_items', async () => {
        const mockRpc = vi.fn().mockResolvedValue({
          data: null,
          error: {
            code: 'PGRST202',
            message: 'Could not find the function public.delete_product_if_unordered(p_product_id) in the schema cache',
          },
        });
        const mockProductMaybeSingle = vi.fn().mockResolvedValue({ data: mockProduct, error: null });

        // Order items check: returns an existing order item reference!
        const mockOrderItemsLimit = vi.fn().mockResolvedValue({
          data: [{ id: 'order-item-uuid-1', order_id: 'order-uuid-1' }],
          error: null,
        });
        const mockOrderItemsOr = vi.fn().mockReturnValue({ limit: mockOrderItemsLimit });

        const mockClient = {
          rpc: mockRpc,
          from: vi.fn((table: string) => {
            if (table === 'products') {
              return {
                select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ maybeSingle: mockProductMaybeSingle }) }),
              };
            }
            if (table === 'order_items') {
              return {
                select: vi.fn().mockReturnValue({ or: mockOrderItemsOr }),
              };
            }
            return {};
          }),
        } as any;

        await expect(
          supabaseCatalogService.permanentDeleteProduct('CU-DEL-01', mockClient)
        ).rejects.toThrow('Cannot permanently delete product CU-DEL-01 because it exists in existing orders');
      });
    });

    describe('generateUniqueSerialNumber & generateUniqueSlug & duplicateProduct', () => {
      it('generates CU-001 when products table is empty', async () => {
        const mockClient = {
          from: vi.fn(() => ({
            select: vi.fn().mockResolvedValue({ data: [], error: null }),
          })),
        } as any;

        const serial = await generateUniqueSerialNumber(mockClient);
        expect(serial).toBe('CU-001');
      });

      it('generates next non-colliding serial number even when intermediate items were deleted', async () => {
        // 3 items in table: CU-001, CU-048, CU-049 (deleted items caused gap)
        const mockClient = {
          from: vi.fn(() => ({
            select: vi.fn().mockResolvedValue({
              data: [
                { serial_number: 'CU-001' },
                { serial_number: 'CU-048' },
                { serial_number: 'CU-049' },
              ],
              error: null,
            }),
          })),
        } as any;

        const serial = await generateUniqueSerialNumber(mockClient);
        expect(serial).toBe('CU-050');
      });

      it('preserves prefix like MB-J- and increments numeric portion', async () => {
        const mockClient = {
          from: vi.fn(() => ({
            select: vi.fn().mockResolvedValue({
              data: [
                { serial_number: 'MB-J-001' },
                { serial_number: 'MB-J-002' },
              ],
              error: null,
            }),
          })),
        } as any;

        const serial = await generateUniqueSerialNumber(mockClient, 'MB-J-');
        expect(serial).toBe('MB-J-003');
      });

      it('generates unique slug without colliding with existing slugs', async () => {
        const mockClient = {
          from: vi.fn(() => ({
            select: vi.fn().mockResolvedValue({
              data: [
                { slug: 'vintage-jacket' },
                { slug: 'vintage-jacket-1' },
              ],
              error: null,
            }),
          })),
        } as any;

        const slug = await generateUniqueSlug(mockClient, 'Vintage Jacket');
        expect(slug).toBe('vintage-jacket-2');
      });

      it('duplicates a product as DRAFT with unique serial, unique slug, and reset stock', async () => {
        const sourceProduct = {
          id: '11111111-2222-3333-4444-555555555555',
          serial_number: 'CU-048',
          name: 'Silk Embroidered Shirt',
          slug: 'silk-embroidered-shirt-cu-048',
          price: 280000,
          original_price: 350000,
          stock: 3,
          status: 'PUBLISHED',
          images: ['https://example.com/shirt.jpg'],
          sizes: ['M'],
          variants: [{ id: 'var-1', size: 'M', stock: 3 }],
          category: 'womens-upperwear',
          condition: 'Mint',
          gender: 'Women',
        };

        let insertedRow: any = null;

        const mockClient = {
          from: vi.fn((table: string) => {
            if (table === 'products') {
              return {
                select: vi.fn((cols: string) => {
                  if (cols === 'serial_number') {
                    return Promise.resolve({
                      data: [{ serial_number: 'CU-048' }],
                      error: null,
                    });
                  }
                  if (cols === 'slug') {
                    return Promise.resolve({
                      data: [{ slug: 'silk-embroidered-shirt-cu-048' }],
                      error: null,
                    });
                  }
                  return {
                    eq: vi.fn(() => ({
                      maybeSingle: vi.fn().mockResolvedValue({
                        data: sourceProduct,
                        error: null,
                      }),
                    })),
                  };
                }),
                insert: vi.fn((row: any) => {
                  insertedRow = row;
                  return {
                    select: vi.fn(() => ({
                      single: vi.fn().mockResolvedValue({
                        data: {
                          ...row,
                          id: '22222222-3333-4444-5555-666666666666',
                          created_at: new Date().toISOString(),
                        },
                        error: null,
                      }),
                    })),
                  };
                }),
              };
            }
            return {};
          }),
        } as any;

        const duplicated = await supabaseCatalogService.duplicateProduct('CU-048', mockClient);

        expect(duplicated.name).toBe('Silk Embroidered Shirt (Copy)');
        expect(duplicated.serialNumber).toBe('CU-049');
        expect(duplicated.slug).toBe('silk-embroidered-shirt-copy-cu-049');
        expect(duplicated.status).toBe('DRAFT');
        expect(duplicated.stock).toBe(1);
        expect(duplicated.images).toEqual(['https://example.com/shirt.jpg']);
        expect(insertedRow.status).toBe('DRAFT');
        expect(insertedRow.stock).toBe(1);
        expect(insertedRow.serial_number).toBe('CU-049');
      });
    });
  });
});
