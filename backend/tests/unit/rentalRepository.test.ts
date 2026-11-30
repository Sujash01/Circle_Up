import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableError } from '../../src/errors/AppError.js';

const supabaseState = vi.hoisted(() => ({ result: { data: null as unknown, error: null as unknown }, from: vi.fn() }));
vi.mock('../../src/services/supabase.service.js', () => ({ getSupabaseServiceClient: () => ({ from: supabaseState.from }) }));

import {
  isQualifyingProductRental,
  mapProductToRental,
  mapRental,
  rentalRepository,
} from '../../src/repositories/rental.repository.js';

describe('rentalRepository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const query = { select: vi.fn(() => query), order: vi.fn(async () => supabaseState.result) };
    supabaseState.from.mockReturnValue(query);
  });

  it('maps every rental catalogue field, including image, rates, deposit and availability', () => {
    expect(mapRental({ id: 'r1', name: 'Co-Ord', slug: 'co-ord', category: 'rentals', image_url: '/r.webp', rental_price_3_days_paise: 120000, rental_price_7_days_paise: 200000, rental_price_14_days_paise: 320000, security_deposit_paise: 300000, condition: 'Mint', size: 'M', is_available: false, description: 'Set', created_at: '2026-11-20T00:00:00Z' })).toMatchObject({ id: 'r1', image: '/r.webp', rentalPrice3Days: 120000, rentalPrice7Days: 200000, rentalPrice14Days: 320000, securityDeposit: 300000, isAvailable: false });
  });

  it('returns Supabase catalogue failures as service-unavailable errors', async () => {
    supabaseState.result = { data: null, error: { message: 'connection refused' } };
    await expect(rentalRepository.list(true)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(supabaseState.from).toHaveBeenCalledWith('rental_catalog_items');
  });

  it('includes published/available rental products from products table and excludes draft/archived/out-of-stock', () => {
    expect(
      isQualifyingProductRental({
        id: 'p1',
        category: 'rentals',
        status: 'PUBLISHED',
        stock: 1,
        deleted_at: null,
      }),
    ).toBe(true);

    expect(
      isQualifyingProductRental({
        id: 'p2',
        category: 'womens-one-piece',
        status: 'RENT',
        stock: 1,
      }),
    ).toBe(true);

    expect(
      isQualifyingProductRental({
        id: 'p3',
        category: 'rentals',
        status: 'DRAFT',
        stock: 1,
      }),
    ).toBe(false);

    expect(
      isQualifyingProductRental({
        id: 'p4',
        category: 'rentals',
        status: 'AVAILABLE',
        stock: 0,
      }),
    ).toBe(false);

    expect(
      isQualifyingProductRental({
        id: 'p5',
        category: 'rentals',
        status: 'PUBLISHED',
        stock: 1,
        deleted_at: '2026-11-20T00:00:00Z',
      }),
    ).toBe(false);

    const mapped = mapProductToRental({
      id: 'p1',
      name: 'Silk Occasion Saree',
      slug: 'silk-occasion-saree',
      price: 150000,
      images: ['/saree.jpg'],
      sizes: ['Free Size'],
      condition: 'Mint',
      status: 'RENT',
      stock: 1,
    });
    expect(mapped).toMatchObject({
      id: 'p1',
      name: 'Silk Occasion Saree',
      slug: 'silk-occasion-saree',
      image: '/saree.jpg',
      rentalPrice3Days: 150000,
      rentalPrice7Days: 270000,
      rentalPrice14Days: 450000,
      securityDeposit: 75000,
      isAvailable: true,
    });
  });

  it('merges rental_catalog_items and qualifying products without duplicates in list(true)', async () => {
    const tableQueries: Record<string, Record<string, unknown>> = {
      rental_catalog_items: {
        data: [
          {
            id: 'rc-1',
            name: 'Catalog Blazer',
            slug: 'catalog-blazer',
            category: 'rentals',
            image_url: '/blazer.jpg',
            rental_price_3_days_paise: 120000,
            rental_price_7_days_paise: 200000,
            rental_price_14_days_paise: 320000,
            security_deposit_paise: 300000,
            condition: 'Mint',
            size: 'M',
            is_available: true,
            description: 'Blazer',
          },
        ],
        error: null,
      },
      products: {
        data: [
          {
            id: 'rc-1',
            name: 'Catalog Blazer',
            slug: 'catalog-blazer',
            category: 'rentals',
            status: 'RENT',
            stock: 1,
            price: 120000,
            images: ['/blazer.jpg'],
          },
          {
            id: 'prod-r-1',
            name: 'Archive Velvet Gown',
            slug: 'archive-velvet-gown',
            category: 'rentals',
            status: 'PUBLISHED',
            stock: 1,
            price: 200000,
            images: ['/gown.jpg'],
          },
        ],
        error: null,
      },
      rental_bookings: { data: [], error: null },
    };

    supabaseState.from.mockImplementation((table: string) => {
      const result = tableQueries[table] || { data: [], error: null };
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        gt: () => chain,
        gte: () => chain,
        lte: () => chain,
        or: () => chain,
        order: () => chain,
        then: (resolve: (val: unknown) => void) => Promise.resolve(result).then(resolve),
      };
      return chain;
    });

    const list = await rentalRepository.list(true);
    expect(list.map((r) => r.slug)).toEqual(['catalog-blazer', 'archive-velvet-gown']);
  });

  it('surfaces product-table failures instead of returning a partial rental catalog', async () => {
    supabaseState.from.mockImplementation((table: string) => {
      if (table === 'rental_catalog_items') {
        return { select: () => ({ order: async () => ({ data: [], error: null }) }) };
      }
      return {
        select: () => ({
          in: () => ({
            gt: () => ({
              or: () => ({
                order: async () => ({ data: null, error: { message: 'connection refused' } }),
              }),
            }),
          }),
        }),
      };
    });

    await expect(rentalRepository.list(true)).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it('F2: normalises mixed-case non-id slug lookups with trim().toLowerCase()', async () => {
    const eqSpy = vi.fn(() => chain);
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: eqSpy,
      maybeSingle: async () => ({
        data: {
          id: 'rc-1',
          name: 'Catalog Blazer',
          slug: 'catalog-blazer',
          category: 'rentals',
          image_url: '/blazer.jpg',
          rental_price_3_days_paise: 120000,
          rental_price_7_days_paise: 200000,
          rental_price_14_days_paise: 320000,
          security_deposit_paise: 300000,
          condition: 'Mint',
          size: 'M',
          is_available: true,
          description: 'Blazer',
        },
        error: null,
      }),
      in: () => chain,
      gte: () => chain,
      lte: () => chain,
    };
    supabaseState.from.mockImplementation((table: string) =>
      table === 'rental_bookings'
        ? { select: () => ({ in: () => ({ gte: async () => ({ data: [], error: null }) }) }) }
        : chain,
    );

    const item = await rentalRepository.get('  Catalog-Blazer  ');
    expect(item.slug).toBe('catalog-blazer');
    expect(eqSpy).toHaveBeenCalledWith('slug', 'catalog-blazer');
  });

  it('populates real unavailableDates from rental_bookings for both rental_catalog_id and product_id rentals', async () => {
    const today = new Date();
    const d1 = new Date(today.getTime() + 86_400_000).toISOString().slice(0, 10);
    const d2 = new Date(today.getTime() + 2 * 86_400_000).toISOString().slice(0, 10);

    supabaseState.from.mockImplementation((table: string) => {
      if (table === 'rental_catalog_items') {
        return {
          select: () => ({
            order: async () => ({
                data: [
                  {
                    id: 'rc-1',
                    name: 'Catalog Gown',
                    slug: 'catalog-gown',
                    category: 'rentals',
                    image_url: '/gown.jpg',
                    rental_price_3_days_paise: 150000,
                    rental_price_7_days_paise: 250000,
                    rental_price_14_days_paise: 400000,
                    security_deposit_paise: 300000,
                    condition: 'Mint',
                    size: 'M',
                    is_available: true,
                    description: 'Gown',
                  },
                ],
                error: null,
            }),
          }),
        };
      }
      if (table === 'products') {
        return {
          select: () => ({
            in: () => ({
              gt: () => ({
                or: () => ({
                  order: async () => ({
                    data: [
                      {
                        id: 'prod-rent-1',
                        name: 'Archive Velvet Coat',
                        slug: 'archive-velvet-coat',
                        category: 'rentals',
                        status: 'RENT',
                        stock: 1,
                        price: 200000,
                        images: ['/coat.jpg'],
                        sizes: ['S'],
                        condition: 'Mint',
                        description: 'Velvet coat',
                      },
                    ],
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          in: () => ({
            gte: async () => ({
                data: [
                  { rental_catalog_id: 'rc-1', product_id: null, start_date: d1, end_date: d2 },
                  { rental_catalog_id: null, product_id: 'prod-rent-1', start_date: d1, end_date: d2 },
                ],
                error: null,
            }),
          }),
        }),
      };
    });

    const list = await rentalRepository.list(true);
    expect(list.find((r) => r.id === 'rc-1')?.unavailableDates).toEqual([d1, d2]);
    expect(list.find((r) => r.id === 'prod-rent-1')?.unavailableDates).toEqual([d1, d2]);
  });
});
