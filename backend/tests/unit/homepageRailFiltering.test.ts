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
});
