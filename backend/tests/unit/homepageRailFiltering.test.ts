import { describe, expect, it } from 'vitest';
import { productMatchesHomepageRail, HOMEPAGE_RAILS } from '@circleup/shared';
import { supabaseCatalogService } from '../../src/services/supabaseCatalog.service.js';

function createMockSupabaseForCollection(rows: Array<Record<string, unknown>>) {
  const chain: Record<string, unknown> = {
    select: () => chain,
    or: () => chain,
    in: () => chain,
    order: () => chain,
    limit: async () => ({ data: rows, error: null }),
  };
  return {
    from: () => chain,
  };
}

function createMockSupabaseForProductType(rows: Array<Record<string, unknown>>) {
  let selectedType = '';
  let includeNewCondition = false;
  let statuses: string[] = [];
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: (column: string, value: string) => {
      if (column === 'product_type') {
        selectedType = value;
        includeNewCondition = false;
      }
      return chain;
    },
    or: () => {
      includeNewCondition = true;
      return chain;
    },
    in: (column: string, values: string[]) => {
      if (column === 'status') statuses = values;
      return chain;
    },
    order: () => chain,
    limit: async (limit: number) => ({
      data: rows
        .filter((row) =>
          (includeNewCondition
            ? row.product_type === 'Fresh Find' ||
              row.product_type === 'Handcrafted' ||
              (row.product_type == null && ['Brand New', 'New With Tags', 'New Without Tags'].includes(String(row.condition)))
            : row.product_type === selectedType) &&
          statuses.includes(String(row.status)),
        )
        .slice(0, limit),
      error: null,
    }),
  };
  return { from: () => chain };
}

describe('Backend Homepage Rail Filtering', () => {
  it('productMatchesHomepageRail excludes books and ties from handbags rail and honors multi-category bags', () => {
    expect(
      productMatchesHomepageRail(
        { category: 'accessories', categories: ['accessories'], subcategory: 'Bags & Belts', tags: ['handbag'] },
        'handbags',
      ),
    ).toBe(true);

    expect(
      productMatchesHomepageRail(
        { category: 'handcrafted', categories: ['handcrafted', 'accessories'], subcategory: 'Bags', tags: ['tote'] },
        'handbags',
      ),
    ).toBe(true);

    expect(
      productMatchesHomepageRail(
        { category: 'thrifted-treasure', categories: ['thrifted-treasure'], subcategory: 'Books', tags: ['book'] },
        'handbags',
      ),
    ).toBe(false);

    expect(
      productMatchesHomepageRail(
        { category: 'accessories', categories: ['accessories'], subcategory: 'Scarves & Ties', tags: ['tie'] },
        'handbags',
      ),
    ).toBe(false);
  });

  it('findCollectionRow("handbags") filters out ties/books even if returned by broad accessories query', async () => {
    const mockClient = createMockSupabaseForCollection([
      {
        id: 'bag-1',
        serial_number: 'BB-001',
        name: 'Textured Handheld Bag',
        slug: 'textured-handheld-bag',
        price: 255000,
        images: ['/assets/bag-1.webp'],
        category: 'accessories',
        categories: ['accessories'],
        subcategory: 'Bags & Belts',
        tags: ['handbag'],
        stock: 1,
        status: 'AVAILABLE',
      },
      {
        id: 'tie-1',
        serial_number: 'TCE-020',
        name: 'Blue Printed Tie (Romario Manzini)',
        slug: 'blue-printed-tie',
        price: 18000,
        images: ['/assets/tie.jpg'],
        category: 'accessories',
        categories: ['accessories'],
        subcategory: 'Scarves & Ties',
        tags: ['tie'],
        stock: 1,
        status: 'AVAILABLE',
      },
    ]);

    const result = await supabaseCatalogService.findCollectionRow('handbags', 4, mockClient as never);
    expect(result.map((p) => p.name)).toEqual(['Textured Handheld Bag']);
    expect(HOMEPAGE_RAILS.handbags.categories).toContain('accessories');
  });

  it('excludes belts and non-handbag BB-coded accessories while keeping legitimate bags', async () => {
    expect(
      productMatchesHomepageRail(
        {
          category: 'accessories',
          categories: ['accessories'],
          categoryCode: 'BB',
          serialNumber: 'BB-014',
          subcategory: 'Bags & Belts',
          name: 'Black Suede Belt',
          tags: [],
        },
        'handbags',
      ),
    ).toBe(false);

    expect(
      productMatchesHomepageRail(
        {
          category: 'accessories',
          categories: ['accessories'],
          categoryCode: 'BB',
          serialNumber: 'BB-021',
          subcategory: 'Bags & Belts',
          name: 'Leather Belt Bag',
          tags: [],
        },
        'handbags',
      ),
    ).toBe(true);

    const mockClient = createMockSupabaseForCollection([
      {
        id: 'belt-1',
        serial_number: 'BB-014',
        category_code: 'BB',
        name: 'Black Suede Belt',
        slug: 'black-suede-belt',
        price: 18000,
        images: ['/assets/belt.webp'],
        category: 'accessories',
        categories: ['accessories'],
        subcategory: 'Bags & Belts',
        tags: [],
        stock: 1,
        status: 'AVAILABLE',
      },
      {
        id: 'bag-yellow',
        serial_number: 'BB-015',
        category_code: 'BB',
        name: 'Y2K Yellow shoulder bag (Tango bag)',
        slug: 'y2k-yellow-shoulder-bag',
        price: 50000,
        images: ['/assets/bag-yellow.webp'],
        category: 'accessories',
        categories: ['accessories'],
        subcategory: 'Bags & Belts',
        tags: [],
        stock: 1,
        status: 'AVAILABLE',
      },
      {
        id: 'bag-grey',
        serial_number: 'BB-016',
        category_code: 'BB',
        name: 'Grey Tote Bag (Mighty Atom)',
        slug: 'grey-tote-bag',
        price: 25000,
        images: ['/assets/bag-grey.webp'],
        category: 'accessories',
        categories: ['accessories'],
        subcategory: 'Bags & Belts',
        tags: [],
        stock: 1,
        status: 'AVAILABLE',
      },
    ]);

    const result = await supabaseCatalogService.findCollectionRow('handbags', 4, mockClient as never);
    expect(result.map((p) => p.name)).toEqual([
      'Y2K Yellow shoulder bag (Tango bag)',
      'Grey Tote Bag (Mighty Atom)',
    ]);
  });

  it('homepage rails prioritize the stored product type over condition', async () => {
    const mockClient = createMockSupabaseForProductType([
      {
        id: 'fresh-1',
        serial_number: 'CU-FRESH-1',
        name: 'Fresh classified item',
        slug: 'fresh-classified-item',
        product_type: 'Fresh Find',
        condition: 'Gently Used',
        category: 'thrifted-treasure',
        price: 250000,
        images: ['/fresh.webp'],
        stock: 3,
        status: 'ACTIVE',
        created_at: '2026-11-20T00:00:00Z',
      },
      {
        id: 'pre-loved-1',
        serial_number: 'CU-THRIFT-1',
        name: 'Pre-loved classified item',
        slug: 'pre-loved-classified-item',
        product_type: 'Pre-Loved',
        condition: 'Brand New',
        category: 'womens-upperwear',
        price: 250000,
        images: ['/pre-loved.webp'],
        stock: 3,
        status: 'ACTIVE',
        created_at: '2026-11-19T00:00:00Z',
      },
      {
        id: 'rental-1',
        serial_number: 'CU-RENTAL-1',
        name: 'Rental item',
        slug: 'rental-item',
        product_type: 'Rental',
        condition: 'Brand New',
        category: 'womens-upperwear',
        price: 250000,
        images: ['/rental.webp'],
        stock: 3,
        status: 'ACTIVE',
        created_at: '2026-11-18T00:00:00Z',
      },
    ]);

    const freshFinds = await supabaseCatalogService.findHomepageProductsByType('Fresh Find', 4, mockClient as never);
    const curatedThrifted = await supabaseCatalogService.findHomepageProductsByType('Pre-Loved', 4, mockClient as never);

    expect(freshFinds.map((product) => product.id)).toEqual(['fresh-1']);
    expect(curatedThrifted.map((product) => product.id)).toEqual(['pre-loved-1']);
  });

  it('curated homepage chest picks only return persisted Pre-Loved products', async () => {
    const rows = [
      {
        id: 'pre-loved',
        serial_number: 'CU-THRIFT-1',
        name: 'Pre-loved chest pick',
        slug: 'pre-loved-chest-pick',
        product_type: 'Pre-Loved',
        condition: 'Brand New',
        category: 'womens-upperwear',
        price: 250000,
        images: ['/pre-loved.webp'],
        stock: 3,
        chest_pick: true,
        status: 'ACTIVE',
      },
      {
        id: 'fresh',
        serial_number: 'CU-FRESH-1',
        name: 'Fresh chest pick',
        slug: 'fresh-chest-pick',
        product_type: 'Fresh Find',
        condition: 'Gently Used',
        category: 'thrifted-treasure',
        price: 250000,
        images: ['/fresh.webp'],
        stock: 3,
        chest_pick: true,
        status: 'ACTIVE',
      },
      {
        id: 'rental',
        serial_number: 'CU-RENTAL-1',
        name: 'Rental chest pick',
        slug: 'rental-chest-pick',
        product_type: 'Rental',
        condition: 'Brand New',
        category: 'womens-upperwear',
        price: 250000,
        images: ['/rental.webp'],
        stock: 3,
        chest_pick: true,
        status: 'ACTIVE',
      },
    ];
    const mockClient = {
      from: () => {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          order: () => chain,
          limit: async () => ({ data: rows, error: null }),
        };
        return chain;
      },
    };

    const result = await supabaseCatalogService.findChestPicks(mockClient as never);

    expect(result.map((product) => product.productType)).toEqual(['Pre-Loved']);
    expect(result.map((product) => product.id)).toEqual(['pre-loved']);
  });

  it('does not allow newer Handcrafted rows to starve Fresh Find homepage rail queries', async () => {
    const mockClient = createMockSupabaseForProductType([
      {
        id: 'hc-1',
        serial_number: 'HC-001',
        name: 'Handcrafted Scarf 1',
        slug: 'hc-1',
        product_type: 'Handcrafted',
        condition: 'Artisan Made',
        category: 'handcrafted',
        price: 120000,
        images: ['/hc1.webp'],
        stock: 2,
        status: 'ACTIVE',
      },
      {
        id: 'hc-2',
        serial_number: 'HC-002',
        name: 'Handcrafted Scarf 2',
        slug: 'hc-2',
        product_type: 'Handcrafted',
        condition: 'Artisan Made',
        category: 'handcrafted',
        price: 120000,
        images: ['/hc2.webp'],
        stock: 2,
        status: 'ACTIVE',
      },
      {
        id: 'hc-3',
        serial_number: 'HC-003',
        name: 'Handcrafted Scarf 3',
        slug: 'hc-3',
        product_type: 'Handcrafted',
        condition: 'Artisan Made',
        category: 'handcrafted',
        price: 120000,
        images: ['/hc3.webp'],
        stock: 2,
        status: 'ACTIVE',
      },
      {
        id: 'hc-4',
        serial_number: 'HC-004',
        name: 'Handcrafted Scarf 4',
        slug: 'hc-4',
        product_type: 'Handcrafted',
        condition: 'Artisan Made',
        category: 'handcrafted',
        price: 120000,
        images: ['/hc4.webp'],
        stock: 2,
        status: 'ACTIVE',
      },
      {
        id: 'fresh-5',
        serial_number: 'CU-FRESH-5',
        name: 'Fresh Find Linen Shirt',
        slug: 'fresh-find-linen-shirt',
        product_type: 'Fresh Find',
        condition: 'Brand New',
        category: 'mens-upperwear',
        price: 220000,
        images: ['/fresh5.webp'],
        stock: 2,
        status: 'ACTIVE',
      },
    ]);

    const freshFinds = await supabaseCatalogService.findHomepageProductsByType('Fresh Find', 4, mockClient as never);
    expect(freshFinds.map((p) => p.id)).toEqual(['fresh-5']);
  });
});
