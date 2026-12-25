import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockSupabaseClient = vi.fn();

vi.mock('../../src/services/supabase.service.js', () => ({
  isSupabaseConfigured: () => true,
  getSupabaseAdminClient: () => mockSupabaseClient(),
}));

vi.mock('../../src/config/supabase.js', () => ({
  getSupabaseServiceClient: () => mockSupabaseClient(),
}));

import {
  generateUniqueSerialNumber,
  generateUniqueSlug,
  supabaseCatalogService,
} from '../../src/services/supabaseCatalog.service.js';
import { adminOverviewService } from '../../src/services/adminOverview.service.js';
import { adminCustomerService } from '../../src/services/adminCustomer.service.js';

describe('Phase 2 CRM Performance Optimizations (Backend)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('listAdminProducts projects lightweight columns and filters status server-side', async () => {
    let selectedColumns = '';
    const mockRange = vi.fn().mockResolvedValue({ data: [], error: null, count: 0 });
    const queryBuilder: Record<string, unknown> = {};
    const mockOrder = vi.fn().mockReturnValue(queryBuilder);
    const mockOr = vi.fn().mockReturnValue(queryBuilder);
    const mockIn = vi.fn().mockReturnValue(queryBuilder);
    Object.assign(queryBuilder, { in: mockIn, or: mockOr, order: mockOrder, range: mockRange });
    const mockSelect = vi.fn((cols: string) => {
      selectedColumns = cols;
      return queryBuilder;
    });

    const client = {
      from: vi.fn().mockReturnValue({ select: mockSelect }),
    } as never;

    await supabaseCatalogService.listAdminProducts(
      {
        page: 2,
        limit: 25,
        status: 'AVAILABLE',
        category: 'accessories',
        search: 'BB-01',
        includeArchived: true,
        includeDeleted: true,
      },
      client,
    );

    expect(selectedColumns).not.toBe('*');
    expect(selectedColumns).not.toContain('description');
    expect(selectedColumns).not.toContain('measurements_data');
    expect(mockIn).toHaveBeenCalledWith('status', ['AVAILABLE', 'ACTIVE', 'PUBLISHED']);
    expect(mockOr).toHaveBeenCalledWith('category.eq.accessories,categories.cs.{accessories}');
    expect(mockOr).toHaveBeenCalledWith(
      'name.ilike.%BB-01%,serial_number.ilike.%BB-01%,slug.ilike.%BB-01%,category_code.ilike.%BB-01%,subcategory.ilike.%BB-01%',
    );
    expect(mockRange).toHaveBeenCalledWith(25, 49);
  });

  it('generateUniqueSerialNumber and generateUniqueSlug use targeted ilike queries when supported', async () => {
    const mockLimit = vi.fn().mockResolvedValue({
      data: [{ serial_number: 'BB-004' }],
      error: null,
    });
    const mockIlike = vi.fn().mockReturnValue({ limit: mockLimit });
    const client = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({ ilike: mockIlike }),
      }),
    } as never;

    const serial = await generateUniqueSerialNumber(client, 'BB-');
    expect(serial).toBe('BB-005');
    expect(mockIlike).toHaveBeenCalledWith('serial_number', 'BB-%');
    expect(mockLimit).toHaveBeenCalledWith(1000);

    const mockSlugLimit = vi.fn().mockResolvedValue({
      data: [{ slug: 'vintage-bag' }, { slug: 'vintage-bag-1' }],
      error: null,
    });
    const mockSlugIlike = vi.fn().mockReturnValue({ limit: mockSlugLimit });
    const slugClient = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({ ilike: mockSlugIlike }),
      }),
    } as never;

    const slug = await generateUniqueSlug(slugClient, 'Vintage Bag');
    expect(slug).toBe('vintage-bag-2');
    expect(mockSlugIlike).toHaveBeenCalledWith('slug', 'vintage-bag%');
    expect(mockSlugLimit).toHaveBeenCalledWith(1000);
  });

  it('createProduct retries on 23505 collision when auto-generating serial numbers', async () => {
    const insertedRow = {
      id: '99999999-1111-2222-3333-444444444444',
      serial_number: 'CU-002',
      name: 'Archival Jacket',
      slug: 'archival-jacket-cu-002',
      price: 299900,
      stock: 1,
      status: 'PUBLISHED',
    };

    const mockSingle = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { code: '23505', message: 'duplicate key' } })
      .mockResolvedValueOnce({ data: insertedRow, error: null });

    const mockInsert = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({ single: mockSingle }),
    });

    const mockSelect = vi
      .fn()
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: [{ serial_number: 'CU-001' }], error: null });

    const client = {
      from: vi.fn().mockReturnValue({
        select: mockSelect,
        insert: mockInsert,
      }),
    } as never;

    const created = await supabaseCatalogService.createProduct(
      {
        name: 'Archival Jacket',
        price: 299900,
        stock: 1,
        category: 'womens-upperwear',
        images: ['https://example.com/jacket.jpg'],
      },
      client,
    );

    expect(created.serialNumber).toBe('CU-002');
    expect(mockInsert).toHaveBeenCalledTimes(2);
  });

  it('adminOverviewService.getMetrics uses head/count queries in fallback without full-table scans', async () => {
    mockSupabaseClient.mockReturnValue({
      rpc: vi.fn((name: string) => Promise.resolve(name === 'admin_get_financial_overview_metrics'
        ? { data: { totalRevenuePaise: 450000 }, error: null }
        : { data: null, error: { code: 'PGRST202', message: 'rpc missing' } })),
      from: vi.fn((table: string) => ({
        select: vi.fn((_cols: string, opts?: { count?: string; head?: boolean }) => {
          if (table === 'products' && opts?.head) {
            return {
              in: vi.fn().mockResolvedValue({ count: 14, error: null }),
            };
          }
          if (table === 'products') {
            return {
              gt: vi.fn().mockReturnValue({
                lte: vi.fn().mockResolvedValue({
                  data: [{ status: 'ACTIVE', stock: 1, product_type: 'Fresh Find', condition: 'New With Tags' }],
                  error: null,
                }),
              }),
            };
          }
          if (table === 'orders' && opts?.head) {
            return {
              eq: vi.fn().mockReturnThis(),
              in: vi.fn((_field: string, states: string[]) => {
                expect(states).not.toContain('PENDING');
                return Promise.resolve({ count: states.includes('DELIVERED') ? 20 : 4, error: null });
              }),
            };
          }
          return { eq: vi.fn().mockResolvedValue({ data: [], error: null }) };
        }),
      })),
    });

    const metrics = await adminOverviewService.getMetrics();
    expect(metrics).toEqual({
      liveProductsCount: 14,
      lowStockCount: 1,
      activeOrdersCount: 4,
      totalRevenuePaise: 450000,
      totalOrdersCount: 20,
    });
  });

  it('starts financial and overview aggregate RPCs concurrently', async () => {
    const rpcResolvers = new Map<string, (value: { data: unknown; error: unknown }) => void>();
    const rpc = vi.fn((name: string) => new Promise<{ data: unknown; error: unknown }>((resolve) => {
      rpcResolvers.set(name, resolve);
    }));
    mockSupabaseClient.mockReturnValue({ rpc, from: vi.fn() });

    const metricsPromise = adminOverviewService.getMetrics();
    await Promise.resolve();

    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      'admin_get_financial_overview_metrics',
      'admin_get_overview_metrics',
    ]);

    rpcResolvers.get('admin_get_financial_overview_metrics')?.({
      data: { totalRevenuePaise: 450000 },
      error: null,
    });
    rpcResolvers.get('admin_get_overview_metrics')?.({
      data: {
        liveProductsCount: 2,
        lowStockCount: 1,
        activeOrdersCount: 3,
        totalOrdersCount: 4,
      },
      error: null,
    });

    await expect(metricsPromise).resolves.toEqual({
      liveProductsCount: 2,
      lowStockCount: 1,
      activeOrdersCount: 3,
      totalRevenuePaise: 450000,
      totalOrdersCount: 4,
    });
  });

  it('adminCustomerService.listCustomers uses admin_get_crm_customers RPC and fails fast on non-missing RPC errors', async () => {
    const mockFrom = vi.fn();
    mockSupabaseClient.mockReturnValue({
      rpc: vi.fn().mockResolvedValue({
        data: {
          customers: [{ id: 'cust-1', name: 'Asha', email: 'asha@example.com', tier: 'VIP' }],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false },
        },
        error: null,
      }),
      from: mockFrom,
    });

    const ok = await adminCustomerService.listCustomers({ page: 1, limit: 20, search: 'asha', tier: 'VIP' });
    expect(ok.customers).toHaveLength(1);
    expect(mockFrom).not.toHaveBeenCalled();

    mockSupabaseClient.mockReturnValue({
      rpc: vi.fn().mockResolvedValue({
        data: null,
        error: { code: '57014', message: 'statement timeout' },
      }),
      from: mockFrom,
    });

    await expect(adminCustomerService.listCustomers({ page: 1, limit: 20 })).rejects.toMatchObject({
      code: 'DATABASE_UNAVAILABLE',
    });
    expect(mockFrom).not.toHaveBeenCalled();
  });
});
