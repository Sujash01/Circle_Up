import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';

const { mockCreate, mockUpdate } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockUpdate: vi.fn(),
}));

vi.mock('../../src/services/adminProduct.service.js', () => ({
  adminProductService: {
    create: mockCreate,
    update: mockUpdate,
  },
}));

vi.mock('../../src/services/audit.service.js', () => ({
  auditService: { record: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('../../src/services/homepage.service.js', () => ({
  invalidateHomepageCache: vi.fn(),
}));

import { adminProductController } from '../../src/controllers/admin/adminProduct.controller.js';
import { adminAuthController } from '../../src/controllers/admin/adminAuth.controller.js';

function createMockRes() {
  const res: Partial<Response> = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  return res as Response;
}

describe('Flexible product stock & Admin Session Metadata', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreate.mockResolvedValue({ id: 'prod-1', serialNumber: 'CU-WT-100' });
    mockUpdate.mockResolvedValue({ id: 'prod-1', serialNumber: 'CU-WT-100', stock: 0 });
  });

  it('allows creating a Brand New product with one unit of stock', async () => {
    const req = {
      body: {
        name: 'Studio Cotton Shirt',
        price: 150000,
        stock: 1,
        category: 'womens-upperwear',
        condition: 'New With Tags',
      },
    } as Request;
    const res = createMockRes();
    const next = vi.fn() as unknown as NextFunction;

    await adminProductController.create(req, res, next);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ stock: 1, productType: 'Fresh Find' }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('allows one-unit stock in a single variant', async () => {
    const req = {
      body: {
        name: 'Studio Tee',
        price: 90000,
        stock: 1,
        category: 'womens-upperwear',
        productType: 'Fresh Find',
        variants: [
          { id: 'v1', label: 'S', size: 'S', stock: 1 },
        ],
      },
    } as Request;
    const next = vi.fn() as unknown as NextFunction;
    await adminProductController.create(req, createMockRes(), next);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ stock: 1, variants: expect.any(Array) }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('allows stock 1 for pre-loved and thrifted-treasure items and allows 0 on update', async () => {
    const thriftReq = {
      body: {
        name: 'Vintage Pocket Radio',
        price: 180000,
        stock: 1,
        category: 'thrifted-treasure',
        condition: 'Vintage Wear',
      },
    } as Request;
    await adminProductController.create(thriftReq, createMockRes(), vi.fn() as unknown as NextFunction);

    const preLovedReq = {
      body: {
        name: 'Pre-Loved Blazer',
        price: 220000,
        stock: 1,
        category: 'womens-upperwear',
        condition: 'Mint',
      },
    } as Request;
    await adminProductController.create(preLovedReq, createMockRes(), vi.fn() as unknown as NextFunction);

    expect(mockCreate).toHaveBeenCalledTimes(2);

    const updateReq = {
      params: { id: 'CU-WT-100' },
      body: { stock: 0 },
    } as unknown as Request;
    await adminProductController.update(updateReq, createMockRes(), vi.fn() as unknown as NextFunction);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('returns session expiry and idle metadata from GET /api/admin/auth/me', async () => {
    const req = {
      adminUser: {
        userId: 'u1',
        email: 'owner@circleup.in',
        name: 'Owner',
        role: 'owner',
        permissions: [],
        csrfToken: 'csrf-1',
        expiresAt: Date.now() + 8 * 60 * 60 * 1000,
        lastActiveAt: Date.now(),
        sessionId: 'sess-1',
      },
    } as unknown as Request;
    const res = createMockRes();
    await adminAuthController.me(req, res, vi.fn() as unknown as NextFunction);

    const payload = (res.json as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(payload.data.session.idleTimeoutMs).toBe(2 * 60 * 60 * 1000);
    expect(payload.data.session.expiresAt).toBeGreaterThan(Date.now());
    expect(payload.data.session.idleExpiresAt).toBeGreaterThan(Date.now());
  });
});
