import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  getProducts: vi.fn(),
  showToast: vi.fn(),
  softDeleteProduct: vi.fn(),
}));

vi.mock('../src/admin/services/adminApi', () => ({
  adminApi: {
    getProducts: mocks.getProducts,
    softDeleteProduct: mocks.softDeleteProduct,
  },
}));

vi.mock('../src/admin/context/AdminAuthContext', () => ({
  useAdminAuth: () => ({
    hasPermission: () => true,
  }),
}));

vi.mock('../src/admin/context/AdminToastContext', () => ({
  useAdminToast: () => ({
    showToast: mocks.showToast,
  }),
}));

import { ProductsPage } from '../src/admin/pages/ProductsPage';

const makeProduct = (idx: number, name = `Curated Piece ${idx}`) => ({
  id: `prod-${idx}`,
  serialNumber: `CU-00${idx}`,
  name,
  slug: `curated-piece-${idx}`,
  description: '',
  price: 150000,
  stock: 1,
  images: ['https://example.com/item.jpg'],
  sizes: ['M'],
  variants: [],
  category: 'womens-upperwear',
  categoryLabel: "Women's Upperwear",
  subcategory: 'Tops',
  productType: 'Pre-Loved',
  condition: 'Mint',
  gender: 'Women',
  tags: [],
  featured: false,
  isNewArrival: false,
  status: 'PUBLISHED',
});

describe('Phase 2 CRM Performance: ProductsPage Server-Side Pagination & Filters', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  it('loads a single server-paginated page instead of a 10-page sequential waterfall', async () => {
    mocks.getProducts.mockResolvedValue({
      data: [makeProduct(1), makeProduct(2)],
      meta: { total: 52, page: 1, limit: 25, totalPages: 3, hasNext: true },
    });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <ProductsPage />
        </MemoryRouter>,
      );
    });

    expect(mocks.getProducts).toHaveBeenCalledTimes(1);
    expect(mocks.getProducts).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 1,
        limit: 25,
        includeArchived: false,
        includeDeleted: false,
      }),
    );
    expect(container.textContent).toContain('2 of 52 products displayed');
    expect(container.textContent).toContain('Page 1 of 3');

    // Navigate to page 2
    const nextBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Next',
    );
    expect(nextBtn).toBeTruthy();

    mocks.getProducts.mockResolvedValueOnce({
      data: [makeProduct(26)],
      meta: { total: 52, page: 2, limit: 25, totalPages: 3, hasNext: true },
    });

    await act(async () => {
      nextBtn!.click();
    });

    expect(mocks.getProducts).toHaveBeenLastCalledWith(
      expect.objectContaining({
        page: 2,
        limit: 25,
      }),
    );
    expect(container.textContent).toContain('Curated Piece 26');
  });

  it('only includes archived products when the archived status filter is selected', async () => {
    mocks.getProducts.mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 25, totalPages: 1, hasNext: false },
    });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <ProductsPage />
        </MemoryRouter>,
      );
    });

    const statusFilter = container.querySelector('select');
    expect(statusFilter).toBeTruthy();

    await act(async () => {
      statusFilter!.value = 'ARCHIVED';
      statusFilter!.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(mocks.getProducts).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: 'ARCHIVED',
        includeArchived: true,
        includeDeleted: false,
      }),
    );
  });

  it('debounces search, passes category/status server-side, and discards stale responses', async () => {
    let resolveFirst!: (val: unknown) => void;
    let resolveSecond!: (val: unknown) => void;

    mocks.getProducts
      .mockResolvedValueOnce({
        data: [makeProduct(1, 'Initial Piece')],
        meta: { total: 1, page: 1, limit: 25, totalPages: 1, hasNext: false },
      })
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveFirst = res;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveSecond = res;
          }),
      );

    await act(async () => {
      root.render(
        <MemoryRouter>
          <ProductsPage />
        </MemoryRouter>,
      );
    });

    const searchInput = container.querySelector('input[type="search"]') as HTMLInputElement;
    expect(searchInput).toBeTruthy();

    // Trigger first search ("old")
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(searchInput, 'old');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      vi.advanceTimersByTime(260);
    });

    // Trigger second search ("silk") before first resolves
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(searchInput, 'silk');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      vi.advanceTimersByTime(260);
    });

    expect(mocks.getProducts).toHaveBeenCalledTimes(3);
    expect(mocks.getProducts).toHaveBeenLastCalledWith(
      expect.objectContaining({
        page: 1,
        search: 'silk',
      }),
    );

    // Resolve newer response first, then stale response second
    await act(async () => {
      resolveSecond({
        data: [makeProduct(9, 'Silk Scarf')],
        meta: { total: 1, page: 1, limit: 25, totalPages: 1, hasNext: false },
      });
    });
    expect(container.textContent).toContain('Silk Scarf');

    await act(async () => {
      resolveFirst({
        data: [makeProduct(8, 'Stale Old Item')],
        meta: { total: 1, page: 1, limit: 25, totalPages: 1, hasNext: false },
      });
    });
    expect(container.textContent).toContain('Silk Scarf');
    expect(container.textContent).not.toContain('Stale Old Item');
  });
});
