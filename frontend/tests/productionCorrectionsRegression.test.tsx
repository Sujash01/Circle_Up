import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../src/types/storefront';

const { mockAdminApi, mockShowToast, mockAuth } = vi.hoisted(() => ({
  mockAdminApi: {
    getProducts: vi.fn(),
    getProduct: vi.fn(),
    createProduct: vi.fn(),
    updateProduct: vi.fn(),
    updateProductStatus: vi.fn(),
    duplicateProduct: vi.fn(),
    softDeleteProduct: vi.fn(),
    restoreProduct: vi.fn(),
    permanentDeleteProduct: vi.fn(),
    bulkAction: vi.fn(),
    deleteMedia: vi.fn(),
  },
  mockShowToast: vi.fn(),
  mockAuth: {
    user: { id: 'u1', email: 'owner@circleup.in', name: 'Owner', role: 'owner', permissions: ['*'] },
    hasPermission: () => true,
  },
}));

vi.mock('../src/admin/services/adminApi', () => ({
  adminApi: mockAdminApi,
}));

vi.mock('../src/admin/context/AdminToastContext', () => ({
  useAdminToast: () => ({ showToast: mockShowToast }),
}));

vi.mock('../src/admin/context/AdminAuthContext', () => ({
  useAdminAuth: () => mockAuth,
}));

vi.mock('../src/context/StoreContext', () => ({
  useStore: () => ({
    isWishlisted: () => false,
    toggleWishlist: vi.fn(),
    addToCart: vi.fn(() => ({ ok: true })),
    cartCount: 0,
  }),
}));

vi.mock('../src/services/storefrontSettingsService', () => ({
  useStorefrontSettings: () => ({
    whatsappNumber: '919999999999',
  }),
}));

vi.mock('../src/admin/services/dropApi', () => ({
  dropApi: { releaseProduct: vi.fn() },
}));

import { ProductsPage } from '../src/admin/pages/ProductsPage';
import { ProductFormPage } from '../src/admin/pages/ProductFormPage';
import { WheelSafeNumberInput } from '../src/admin/components/WheelSafeNumberInput';
import { ProductCard } from '../src/components/storefront/ProductCard';
import { ProductDetailPage } from '../src/features/public/ProductDetailPage';
import { productService } from '../src/services/productService';

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

describe('CircleUp Production Corrections Regression (Frontend Storefront + CRM)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    document.body.innerHTML = '';
    productService.clearCatalog();
  });

  it('Issue 5: WheelSafeNumberInput ignores mouse-wheel and ArrowUp/Down stepping while allowing typing', async () => {
    const onChange = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <WheelSafeNumberInput
          aria-label="Selling price"
          min="0"
          step="0.01"
          value="1250"
          onChange={onChange}
        />,
      );
    });

    const input = container.querySelector('input[type="number"]') as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    await act(async () => {
      input.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
    });
    expect(document.activeElement).not.toBe(input);
    expect(input.value).toBe('1250');

    const arrowDown = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    await act(async () => {
      input.dispatchEvent(arrowDown);
    });
    expect(arrowDown.defaultPrevented).toBe(true);
    expect(input.value).toBe('1250');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Issue 1 & 4: ProductsPage updates status via inline control, navigates directly to pages, and ProductFormPage restores listing query on save', async () => {
    mockAdminApi.getProducts.mockResolvedValue({
      data: [
        {
          id: 'id-5987',
          serialNumber: '5987',
          name: 'Denim Mini Skirt',
          slug: 'denim-mini-skirt',
          price: 95000,
          stock: 1,
          category: 'womens-bottomwear',
          categoryLabel: "Women's Bottomwear",
          subcategory: 'Shorts & Skirts',
          productType: 'Pre-Loved',
          condition: 'Gently Used',
          gender: 'Women',
          sizes: [],
          variants: [],
          tags: ['thrift'],
          images: ['https://example.com/5987.jpg'],
          status: 'AVAILABLE',
          featured: false,
          isNewArrival: false,
        },
      ],
      meta: { total: 75, page: 3, limit: 25, totalPages: 3, hasNext: false },
    });
    mockAdminApi.updateProductStatus.mockResolvedValue({ id: 'id-5987', status: 'BOOKED' });
    mockAdminApi.getProduct.mockResolvedValue({
      id: 'id-5987',
      serialNumber: '5987',
      name: 'Denim Mini Skirt',
      slug: 'denim-mini-skirt',
      description: 'Legacy skirt',
      price: 95000,
      stock: 1,
      category: 'womens-bottomwear',
      categories: ['womens-bottomwear'],
      categoryCode: 'SS',
      subcategory: '',
      productType: 'Pre-Loved',
      condition: 'Gently Used',
      gender: 'Women',
      sizes: [],
      variants: [],
      tags: ['thrift'],
      images: ['https://example.com/5987.jpg'],
      measurements: "(waist-26', hip-34', length-13')",
      measurementsData: {},
      status: 'AVAILABLE',
      featured: false,
      isNewArrival: false,
    });
    mockAdminApi.updateProduct.mockResolvedValue({ id: 'id-5987' });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin/products?page=3&limit=25&category=womens-bottomwear&sort=price-asc']}>
          <Routes>
            <Route
              path="/admin/products"
              element={
                <>
                  <LocationEcho />
                  <ProductsPage />
                </>
              }
            />
            <Route path="/admin/products/:id/edit" element={<ProductFormPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockAdminApi.getProducts).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 3,
        limit: 25,
        category: 'womens-bottomwear',
        sort: 'price-asc',
      }),
    );

    const statusSelect = container.querySelector('select[aria-label="Inventory status for Denim Mini Skirt"]') as HTMLSelectElement;
    expect(statusSelect).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(statusSelect, 'BOOKED');
      statusSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    expect(mockAdminApi.updateProductStatus).toHaveBeenCalledWith('id-5987', 'BOOKED');

    // Direct page jump to page 2
    const pageJumpInput = container.querySelector('#admin-products-page-jump') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(pageJumpInput, '2');
      pageJumpInput.dispatchEvent(new Event('input', { bubbles: true }));
      pageJumpInput.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="loc"]')?.textContent).toContain('page=2');

    // Open Edit and save -> restores exact listing URL parameters
    const editButton = container.querySelector('button[title="Edit product"]') as HTMLButtonElement;
    await act(async () => {
      editButton.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Legacy 5987 measurements parsed cleanly without phantom One Size
    expect(container.querySelector('button[aria-label]')?.textContent ?? container.textContent).not.toContain('One Size ✓');
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="loc"]')?.textContent).toBe(
      '/admin/products?page=2&limit=25&category=womens-bottomwear&sort=price-asc',
    );

    await act(async () => root.unmount());
    container.remove();
  });

  it('Issue 6, 7, 8, 9, 10: ProductCard and ProductDetailPage hide internal codes/serials, omit fake One Size, render badges/tags/stock states, and show exact Co-ord measurements', async () => {
    const coordProduct: Product = {
      id: 'prod-coord-1',
      serialNumber: 'SET-441',
      categoryCode: 'SET',
      sizeCategory: 'co-ord-set',
      name: 'Linen Summer Co-ord Set',
      slug: 'linen-summer-co-ord-set',
      description: 'Two-piece handloom co-ord.',
      price: 289000,
      stock: 2,
      images: ['https://example.com/coord.jpg'],
      category: 'womens-one-piece',
      categories: ['womens-one-piece'],
      categoryLabel: "Women's One Piece",
      subcategory: 'Co-Ords',
      productType: 'Handcrafted',
      condition: 'Artisan Made',
      gender: 'Women',
      sizes: [],
      variants: [],
      tags: ['thrift', 'pre-loved', 'Handloom Edit', 'SET-441', 'SET'],
      badge: 'Artisan Capsule',
      measurementsData: {
        'Top Bust': '36.5',
        'Top Length': '21',
        'Bottom Waist': '29',
        'Bottom Hip': '39',
        'Bottom Inseam': '27.5',
      },
      featured: true,
      isNewArrival: false,
      availability: 'In Stock',
      status: 'AVAILABLE',
      createdAt: '2026-12-01T00:00:00.000Z',
    };

    const cardHost = document.createElement('div');
    document.body.appendChild(cardHost);
    const cardRoot = createRoot(cardHost);
    await act(async () => {
      cardRoot.render(
        <MemoryRouter>
          <ProductCard product={coordProduct} />
        </MemoryRouter>,
      );
    });
    expect(cardHost.textContent).not.toContain('SET-441');
    expect(cardHost.textContent).not.toContain('SERIAL');
    expect(cardHost.textContent).toContain('Limited stock — only 2 left');
    await act(async () => cardRoot.unmount());
    cardHost.remove();

    productService.setProducts([coordProduct]);
    const detailHost = document.createElement('div');
    document.body.appendChild(detailHost);
    const detailRoot = createRoot(detailHost);
    await act(async () => {
      detailRoot.render(
        <MemoryRouter initialEntries={['/product/linen-summer-co-ord-set']}>
          <Routes>
            <Route path="/product/:slug" element={<ProductDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    const text = detailHost.textContent || '';
    expect(text).not.toContain('CODE:');
    expect(text).not.toContain('SERIAL:');
    expect(text).not.toContain('Item Serial No.');
    expect(text).not.toContain('Category Code');
    expect(text).not.toContain('Select Size / Option');
    expect(text).not.toContain('One Size');
    expect(text).toContain('Limited stock — only 2 left');
    expect(text).toContain('Artisan Capsule');
    expect(text).toContain('#Handloom Edit');
    expect(text).not.toContain('#thrift');
    expect(text).not.toContain('#SET-441');
    expect(text).toContain('Top Measurements');
    expect(text).toContain('Bottomwear Measurements');
    expect(text).toContain('36.5 in');
    expect(text).toContain('27.5 in');

    await act(async () => detailRoot.unmount());
    detailHost.remove();
  });
});
