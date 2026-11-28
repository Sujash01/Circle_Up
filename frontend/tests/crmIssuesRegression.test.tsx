import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { mockAdminApi } = vi.hoisted(() => ({
  mockAdminApi: {
    getMe: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    getProduct: vi.fn(),
    createProduct: vi.fn(),
    updateProduct: vi.fn(),
    getNextSerial: vi.fn().mockResolvedValue('CU-999'),
    deleteMedia: vi.fn(),
  },
}));

vi.mock('../src/admin/services/adminApi', () => ({
  adminApi: mockAdminApi,
}));

vi.mock('../src/admin/context/AdminToastContext', () => ({
  useAdminToast: () => ({ showToast: vi.fn() }),
}));

import { AdminAuthProvider, useAdminAuth } from '../src/admin/context/AdminAuthContext';
import { StoreProvider } from '../src/context/StoreContext';
import { ProductFormPage } from '../src/admin/pages/ProductFormPage';
import { ThriftedTreasurePage } from '../src/features/public/ThriftedTreasurePage';
import { mapRawProductToStorefront, productService } from '../src/services/productService';

describe('CRM Issues Regression (Stock, Session, Thrifted Treasure)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    productService.clearCatalog();
  });

  it('Issue A: ProductFormPage allows submitting stock quantities 5, 6, 10, 100, and 1000 without any cap at 5', async () => {
    mockAdminApi.createProduct.mockImplementation(async (payload: Record<string, unknown>) => ({
      id: 'new-prod',
      ...payload,
    }));

    for (const qty of [5, 6, 10, 100, 1000]) {
      mockAdminApi.createProduct.mockClear();
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/admin/products/new']}>
            <Routes>
              <Route path="/admin/products/new" element={<ProductFormPage />} />
            </Routes>
          </MemoryRouter>,
        );
        await Promise.resolve();
      });

      const nameInput = container.querySelector('input[placeholder*="Tailored Charcoal"], input[placeholder*="Vintage"]') as HTMLInputElement;
      const priceInput = container.querySelector('input[placeholder="2550"]') as HTMLInputElement;
      const stockInput = Array.from(container.querySelectorAll('input[type="number"]')).find(
        (el) => (el as HTMLInputElement).min === '0' && !(el as HTMLInputElement).placeholder,
      ) as HTMLInputElement;

      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => {
        if (nameInput) {
          setter.call(nameInput, `Stock Test ${qty}`);
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        setter.call(priceInput, '1200');
        priceInput.dispatchEvent(new Event('input', { bubbles: true }));
        setter.call(stockInput, String(qty));
        stockInput.dispatchEvent(new Event('input', { bubbles: true }));
      });

      expect(stockInput.max).toBe('');
      expect(stockInput.value).toBe(String(qty));
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('Issue B: AdminAuthContext deduplicates concurrent renewSession calls and syncs activity across tabs', async () => {
    const now = Date.now();
    let resolveMe!: (val: unknown) => void;
    mockAdminApi.getMe
      .mockResolvedValueOnce({
        user: { id: 'u1', email: 'owner@circleup.in', name: 'Owner', role: 'owner', permissions: [] },
        session: {
          expiresAt: now + 8 * 3600_000,
          idleTimeoutMs: 2 * 3600_000,
          idleExpiresAt: now + 3 * 60_000, // inside 5m warning window
        },
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveMe = resolve;
          }),
      );

    let authApi!: ReturnType<typeof useAdminAuth>;
    function Probe() {
      authApi = useAdminAuth();
      return (
        <div>
          <span data-testid="warn">{String(authApi.sessionWarningRemainingMs)}</span>
          <span data-testid="expired">{String(authApi.sessionExpired)}</span>
        </div>
      );
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <AdminAuthProvider>
          <Probe />
        </AdminAuthProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // Trigger two concurrent renewSession calls
    let p1!: Promise<boolean>;
    let p2!: Promise<boolean>;
    await act(async () => {
      p1 = authApi.renewSession();
      p2 = authApi.renewSession();
    });

    // Should only have called getMe twice total (1 initial checkSession + 1 deduplicated renewSession)
    expect(mockAdminApi.getMe).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveMe({
        user: { id: 'u1', email: 'owner@circleup.in', name: 'Owner', role: 'owner', permissions: [] },
        session: {
          expiresAt: Date.now() + 8 * 3600_000,
          idleTimeoutMs: 2 * 3600_000,
          idleExpiresAt: Date.now() + 2 * 3600_000,
        },
      });
      await Promise.all([p1, p2]);
    });

    expect(authApi.sessionExpired).toBe(false);

    // Cross-tab activity sync: simulate another tab updating idleExpiresAt via storage event
    const extendedIdle = Date.now() + 2 * 3600_000;
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'circleup:admin-session-sync',
          newValue: JSON.stringify({ type: 'activity', idleExpiresAt: extendedIdle, at: Date.now() }),
        }),
      );
    });

    expect(authApi.sessionWarningRemainingMs).toBeNull();

    // Network error during renewSession does NOT log out
    mockAdminApi.getMe.mockRejectedValueOnce(new Error('Network Error'));
    await act(async () => {
      const ok = await authApi.renewSession();
      expect(ok).toBe(false);
    });
    expect(authApi.sessionExpired).toBe(false);

    // 5 concurrent 401s (circleup:admin-session-expired) trigger only 1 refresh; 401 failure sets sessionExpired once without looping
    mockAdminApi.getMe.mockClear();
    let rejectRefresh!: (err: unknown) => void;
    mockAdminApi.getMe.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectRefresh = reject;
        }),
    );

    await act(async () => {
      for (let i = 0; i < 5; i++) {
        window.dispatchEvent(new Event('circleup:admin-session-expired'));
      }
    });
    expect(mockAdminApi.getMe).toHaveBeenCalledTimes(1);

    await act(async () => {
      rejectRefresh({ response: { status: 401 } });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(authApi.sessionExpired).toBe(true);
    expect(mockAdminApi.getMe).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
    container.remove();
  });

  it('Issue C: ProductFormPage offers Books, Toys & Games, Electronics & Gadgets, Home & Decor, Collectibles, Miscellaneous and ThriftedTreasurePage displays them', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/admin/products/new']}>
          <Routes>
            <Route path="/admin/products/new" element={<ProductFormPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    const catGroup = container.querySelector('[aria-label="Product categories"]')!;
    const treasureLabel = Array.from(catGroup.querySelectorAll('label')).find((l) =>
      l.textContent?.includes('Thrifted Treasure'),
    );
    expect(treasureLabel).toBeTruthy();
    const treasureCheckbox = treasureLabel!.querySelector('input[type="checkbox"]') as HTMLInputElement;

    act(() => {
      treasureCheckbox.click();
    });

    for (const label of [
      'Books',
      'Toys & Games',
      'Electronics & Gadgets',
      'Home & Decor',
      'Collectibles',
      'Miscellaneous',
      'Toys',
      'Electronics & Radio',
      'Home & Living',
      'One-Off Finds',
      'Other',
    ]) {
      expect(container.textContent).toContain(label);
    }

    act(() => root.unmount());
    container.remove();

    // Persisted round-trip with legacy subcategory + case-insensitive duplicate tab prevention
    const legacyRaw = {
      id: 'tt-legacy-1',
      serial_number: 'EX-109',
      name: 'Vintage Philips Radio',
      slug: 'vintage-philips-radio',
      description: 'Retro radio',
      price: 145000,
      images: ['/assets/bag-2.webp'],
      category: 'thrifted-treasure',
      categories: ['thrifted-treasure'],
      subcategory: 'Electronics & Radio',
      product_type: 'Pre-Loved',
      condition: 'Gently Used',
      gender: 'Unisex',
      sizes: ['One Size'],
      stock: 1,
      tags: [],
      status: 'AVAILABLE',
      created_at: '2026-11-20T00:00:00Z',
    };
    const lowercaseDupRaw = {
      ...legacyRaw,
      id: 'tt-book-dup',
      serial_number: 'EX-110',
      name: 'Classic Novel',
      slug: 'classic-novel',
      subcategory: 'books',
    };
    const roundTripped = mapRawProductToStorefront(legacyRaw);
    expect(roundTripped.subcategory).toBe('Electronics & Radio');

    productService.setProducts([
      roundTripped,
      mapRawProductToStorefront(lowercaseDupRaw),
      {
        ...roundTripped,
        id: 'tt-g1',
        serialNumber: 'EX-101',
        name: 'Vintage Chess Set',
        slug: 'vintage-chess-set',
        subcategory: 'Toys & Games',
      },
    ]);

    const ttContainer = document.createElement('div');
    document.body.appendChild(ttContainer);
    const ttRoot = createRoot(ttContainer);
    act(() => {
      ttRoot.render(
        <MemoryRouter>
          <StoreProvider>
            <ThriftedTreasurePage />
          </StoreProvider>
        </MemoryRouter>,
      );
    });

    expect(ttContainer.textContent).toContain('Vintage Chess Set');
    expect(ttContainer.textContent).toContain('Vintage Philips Radio');
    expect(ttContainer.textContent).toContain('Toys & Games');
    expect(ttContainer.textContent).toContain('Electronics & Radio');

    const filterGroup = ttContainer.querySelector('[aria-label="Filter Thrifted Treasure by type"]')!;
    const filterButtons = Array.from(filterGroup.querySelectorAll('button')).map((b) =>
      b.textContent?.trim().toLowerCase(),
    );
    expect(new Set(filterButtons).size).toBe(filterButtons.length);

    act(() => ttRoot.unmount());
    ttContainer.remove();
  });
});
