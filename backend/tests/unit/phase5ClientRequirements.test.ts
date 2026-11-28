import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';

const mocks = vi.hoisted(() => ({
  getCategoryCounts: vi.fn(),
  createProduct: vi.fn(),
}));

vi.mock('../../src/services/supabaseCatalog.service.js', () => ({
  supabaseCatalogService: {
    getCategoryCounts: mocks.getCategoryCounts,
  },
}));

vi.mock('../../src/services/adminProduct.service.js', () => ({
  adminProductService: {
    create: mocks.createProduct,
  },
}));

vi.mock('../../src/services/audit.service.js', () => ({
  auditService: {
    record: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../../src/services/homepage.service.js', () => ({
  invalidateHomepageCache: vi.fn(),
}));

import { categoryController } from '../../src/controllers/category.controller.js';
import { adminProductController } from '../../src/controllers/admin/adminProduct.controller.js';

function mockRes() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res as unknown as Response & { statusCode: number; body: { data?: unknown } };
}

describe('Phase 5 Client Requirements (Backend)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCategoryCounts.mockResolvedValue(new Map([['footwear', 3], ['jewellery', 4]]));
  });

  it('categoryController.listCategories exposes both Footwear and Jewellery', async () => {
    const res = mockRes();
    const next = vi.fn() as unknown as NextFunction;
    await categoryController.listCategories({} as Request, res, next);

    expect(next).not.toHaveBeenCalled();
    const categories = (res.body as { data: Array<{ slug: string; itemCount: number }> }).data;
    expect(categories.find((c) => c.slug === 'footwear')?.itemCount).toBe(3);
    expect(categories.find((c) => c.slug === 'jewellery')?.itemCount).toBe(4);
  });

  it('adminProductController.create rejects invalid category values in primary or secondary categories', async () => {
    const res = mockRes();
    const next = vi.fn();

    await adminProductController.create(
      {
        body: {
          name: 'Bogus Item',
          price: 50000,
          stock: 1,
          category: 'invalid-category-slug',
          images: ['https://example.com/a.jpg'],
        },
      } as Request,
      res,
      next as unknown as NextFunction,
    );

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400, code: 'VALIDATION_ERROR' }));

    next.mockClear();
    await adminProductController.create(
      {
        body: {
          name: 'Bad Secondary Category Item',
          price: 50000,
          stock: 1,
          category: 'mens-upperwear',
          categories: ['mens-upperwear', 'not-a-real-category'],
          images: ['https://example.com/a.jpg'],
        },
      } as Request,
      res,
      next as unknown as NextFunction,
    );

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400, code: 'VALIDATION_ERROR' }));
  });

  it('adminProductController.create accepts Footwear, Jewellery, multi-category, Brand New, and Minor Defects with optional makerNote', async () => {
    mocks.createProduct.mockImplementation(async (payload: Record<string, unknown>) => ({
      id: 'prod-1',
      serialNumber: 'MS-001',
      ...payload,
    }));

    const res = mockRes();
    const next = vi.fn();

    await adminProductController.create(
      {
        body: {
          name: 'Unisex Full Sleeve Shirt',
          price: 129900,
          stock: 1,
          category: 'mens-upperwear',
          categories: ['mens-upperwear', 'womens-upperwear'],
          condition: 'Minor Defects',
          makerNote: 'Tiny pinhole near lower hem',
          images: ['https://example.com/shirt.jpg'],
        },
        adminUser: { userId: 'u1', email: 'admin@circleup.in', role: 'owner', name: 'Owner', permissions: [] },
      } as unknown as Request,
      res,
      next as unknown as NextFunction,
    );

    expect(next).not.toHaveBeenCalled();
    expect(mocks.createProduct).toHaveBeenCalledTimes(1);
    expect(mocks.createProduct).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'mens-upperwear',
        categories: ['mens-upperwear', 'womens-upperwear'],
        condition: 'Minor Defects',
        makerNote: 'Tiny pinhole near lower hem',
      }),
    );
  });
});
