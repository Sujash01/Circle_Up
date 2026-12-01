import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { productService } from '../src/services/productService';
import type { Product } from '../src/types/storefront';

const formMocks = vi.hoisted(() => ({
  createProduct: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock('../src/admin/services/adminApi', () => ({
  adminApi: {
    createProduct: formMocks.createProduct,
    getProduct: vi.fn(),
    getProducts: vi.fn().mockResolvedValue({ data: [], meta: { hasNext: false } }),
    uploadImage: vi.fn(),
  },
}));

vi.mock('../src/admin/context/AdminToastContext', () => ({
  useAdminToast: () => ({
    showToast: formMocks.showToast,
  }),
}));

vi.mock('../src/context/StoreContext', () => ({
  useStore: () => ({
    isWishlisted: () => false,
    toggleWishlist: vi.fn(),
  }),
}));

import { ProductFormPage } from '../src/admin/pages/ProductFormPage';
import { ProductCard } from '../src/components/storefront/ProductCard';

const makeProduct = (overrides: Partial<Product> = {}): Product => ({
  id: 'p-1',
  serialNumber: 'MS-001',
  name: 'Unisex Full-Sleeve Shirt',
  slug: 'unisex-full-sleeve-shirt',
  description: 'Relaxed unisex shirt',
  price: 165000,
  stock: 1,
  images: ['https://example.com/shirt.jpg'],
  sizes: ['M'],
  variants: [],
  category: 'mens-upperwear',
  categoryLabel: "Men's Upperwear (Unisex)",
  subcategory: 'Shirts',
  productType: 'Pre-Loved',
  condition: 'Brand New',
  gender: 'Unisex',
  tags: ['shirt'],
  featured: false,
  isNewArrival: false,
  status: 'AVAILABLE',
  availability: 'In Stock',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('Multi-category storefront & CRM + Brand New condition', () => {
  beforeEach(() => {
    formMocks.createProduct.mockReset();
    formMocks.showToast.mockReset();
    localStorage.clear();
  });

  it('discovers a multi-category product in every assigned category without duplicating inventory', () => {
    const unisexShirt = makeProduct({
      id: 'unisex-1',
      category: 'mens-upperwear',
      categories: ['mens-upperwear', 'womens-upperwear'],
      productType: 'Fresh Find',
      condition: 'Brand New',
    });
    const legacySingle = makeProduct({
      id: 'legacy-1',
      serialNumber: 'WD-001',
      name: 'Legacy Midi Dress',
      slug: 'legacy-midi-dress',
      category: 'womens-one-piece',
      categories: undefined,
      condition: 'Mint',
    });

    productService.setProducts([unisexShirt, legacySingle]);

    const mensList = productService.queryProducts({ category: 'mens-upperwear' });
    const womensList = productService.queryProducts({ category: 'womens-upperwear' });
    const allList = productService.queryProducts({ category: 'all' });

    expect(mensList.map((p) => p.id)).toEqual(['unisex-1']);
    expect(womensList.map((p) => p.id)).toEqual(['unisex-1']);
    expect(allList.map((p) => p.id)).toHaveLength(2);

    const byCondition = productService.queryProducts({ condition: 'Brand New' });
    expect(byCondition.map((p) => p.id)).toEqual(['unisex-1']);

    const brandNewCollection = productService.queryProducts({ brandNewOnly: true });
    expect(brandNewCollection.map((p) => p.id)).toContain('unisex-1');

    const legacyList = productService.queryProducts({ category: 'womens-one-piece' });
    expect(legacyList.map((p) => p.id)).toEqual(['legacy-1']);
  });

  it('allows selecting multiple categories and Brand New condition in ProductFormPage', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin/products/new']}>
          <Routes>
            <Route path="/admin/products/new" element={<ProductFormPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    const categoryGroup = host.querySelector('[aria-label="Product categories"]');
    expect(categoryGroup).not.toBeNull();

    const checkboxes = Array.from(
      categoryGroup?.querySelectorAll('input[type="checkbox"]') || [],
    ) as HTMLInputElement[];
    expect(checkboxes.length).toBeGreaterThanOrEqual(11);

    // Toggle Men's Upperwear on in addition to default Women's One Piece
    const mensCheckbox = checkboxes.find((cb) =>
      cb.parentElement?.textContent?.includes("Men's Upperwear"),
    );
    expect(mensCheckbox).toBeDefined();

    await act(async () => {
      mensCheckbox?.click();
    });

    const selectedSummary = host.querySelector('[aria-label="Selected categories"]');
    expect(selectedSummary?.textContent).toContain("Women's One Piece");
    expect(selectedSummary?.textContent).toContain("Men's Upperwear (Unisex)");

    const brandNewOption = host.querySelector('option[value="Brand New"]');
    expect(brandNewOption).not.toBeNull();

    root.unmount();
  });

  it('keeps freshly created Brand New and Thrifted classifications in their own storefront sections', () => {
    productService.setProducts([
      makeProduct({ id: 'new', productType: 'Fresh Find', condition: 'Brand New' }),
      makeProduct({ id: 'thrift', productType: 'Pre-Loved', condition: 'Mint', isNewArrival: true }),
      makeProduct({ id: 'pre-loved-with-tags', productType: 'Pre-Loved', condition: 'Brand New' }),
      makeProduct({ id: 'handcrafted', productType: 'Handcrafted', condition: 'Mint' }),
      makeProduct({ id: 'rental', productType: 'Rental', condition: 'Brand New' }),
    ]);
    expect(productService.getBrandNewProducts().map(({ id }) => id).sort()).toEqual(['handcrafted', 'new']);
    expect(productService.getThriftedProducts().map(({ id }) => id).sort()).toEqual(['pre-loved-with-tags', 'thrift']);
  });

  it('renders the Brand New card badge only for persisted Fresh Find classification', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ProductCard product={makeProduct({ productType: 'Fresh Find', condition: 'Mint' })} />
        </MemoryRouter>,
      );
    });
    expect(host.querySelector('[aria-label="Brand New product"]')?.textContent).toBe('Brand New');

    await act(async () => {
      root.render(
        <MemoryRouter>
          <ProductCard product={makeProduct({ productType: 'Pre-Loved', condition: 'Brand New' })} />
        </MemoryRouter>,
      );
    });
    expect(host.querySelector('[aria-label="Brand New product"]')).toBeNull();
    act(() => root.unmount());
  });
});
