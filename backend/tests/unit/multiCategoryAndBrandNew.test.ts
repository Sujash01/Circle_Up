import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  normalizeProductCategories,
  productConditionSchema,
  productSchema,
  requiresNewProductMinStock,
} from '@circleup/shared';
import {
  mapSupabaseRowToProductItem,
  supabaseCatalogService,
} from '../../src/services/supabaseCatalog.service.js';

describe('Multi-category products & Brand New condition (shared & backend)', () => {
  it('normalizes single-category and multi-category products without duplicating inventory', () => {
    expect(normalizeProductCategories('mens-upperwear')).toEqual({
      category: 'mens-upperwear',
      categories: ['mens-upperwear'],
    });

    expect(
      normalizeProductCategories('mens-upperwear', [
        'mens-upperwear',
        'womens-upperwear',
        'mens-upperwear',
      ]),
    ).toEqual({
      category: 'mens-upperwear',
      categories: ['mens-upperwear', 'womens-upperwear'],
    });
  });

  it('accepts Brand New condition while keeping existing condition stock rules intact', () => {
    expect(productConditionSchema.safeParse('Brand New').success).toBe(true);
    expect(productConditionSchema.safeParse('New With Tags').success).toBe(true);
    expect(productConditionSchema.safeParse('Mint').success).toBe(true);

    const parsed = productSchema.parse({
      serialNumber: 'MS-901',
      name: 'Unisex Linen Overshirt',
      slug: 'unisex-linen-overshirt',
      price: 199900,
      stock: 2,
      images: ['https://example.com/overshirt.jpg'],
      category: 'mens-upperwear',
      categories: ['mens-upperwear', 'womens-upperwear'],
      condition: 'Brand New',
      productType: 'Pre-Loved',
    });

    expect(parsed.categories).toEqual(['mens-upperwear', 'womens-upperwear']);
    expect(parsed.condition).toBe('Brand New');
    expect(requiresNewProductMinStock(parsed)).toBe(false);
    expect(
      requiresNewProductMinStock({
        category: 'womens-upperwear',
        condition: 'New With Tags',
        productType: 'Pre-Loved',
      }),
    ).toBe(true);
  });

  it('round-trips multi-category rows via createProduct and falls back safely for legacy single-category rows', async () => {
    let insertedRow: Record<string, unknown> | null = null;
    const mockClient = {
      from: () => ({
        insert: (row: Record<string, unknown>) => {
          insertedRow = row;
          return {
            select: () => ({
              single: async () => ({ data: { id: 'id-1', ...row }, error: null }),
            }),
          };
        },
      }),
    } as unknown as Parameters<typeof supabaseCatalogService.createProduct>[1];

    const created = await supabaseCatalogService.createProduct(
      {
        name: 'Unisex Oxford Shirt',
        serialNumber: 'MS-100',
        price: 150000,
        category: 'mens-upperwear',
        categories: ['mens-upperwear', 'womens-upperwear'],
        condition: 'Brand New',
        images: ['https://example.com/shirt.jpg'],
      },
      mockClient,
    );

    expect(insertedRow?.category).toBe('mens-upperwear');
    expect(insertedRow?.categories).toEqual(['mens-upperwear', 'womens-upperwear']);
    expect(created.categories).toEqual(['mens-upperwear', 'womens-upperwear']);
    expect(created.condition).toBe('Brand New');

    const mappedLegacy = mapSupabaseRowToProductItem({
      id: 'id-2',
      serial_number: 'WD-001',
      name: 'Legacy Dress',
      slug: 'legacy-dress',
      price: 120000,
      stock: 1,
      category: 'womens-one-piece',
      condition: 'Mint',
    });
    expect(mappedLegacy.category).toBe('womens-one-piece');
    expect(mappedLegacy.categories).toEqual(['womens-one-piece']);
  });

  it('counts multi-category products under each assigned category in getCategoryCounts', async () => {
    const mockClient = {
      from: () => ({
        select: () => ({
          in: () => ({
            range: async () => ({
              data: [
                {
                  category: 'mens-upperwear',
                  categories: ['mens-upperwear', 'womens-upperwear'],
                },
                {
                  category: 'footwear',
                  categories: [],
                },
              ],
              error: null,
            }),
          }),
        }),
      }),
    } as unknown as Parameters<typeof supabaseCatalogService.getCategoryCounts>[0];

    const counts = await supabaseCatalogService.getCategoryCounts(mockClient);
    expect(counts.get('mens-upperwear')).toBe(1);
    expect(counts.get('womens-upperwear')).toBe(1);
    expect(counts.get('footwear')).toBe(1);
  });

  it('includes non-destructive multi-category migration SQL', () => {
    const sql = readFileSync(
      resolve(process.cwd(), '..', 'supabase', 'migrations', '20261217000000_products_multi_categories.sql'),
      'utf8',
    );
    expect(sql).toContain('add column if not exists categories text[]');
    expect(sql).toContain('create index if not exists idx_products_categories_gin');
  });
});
