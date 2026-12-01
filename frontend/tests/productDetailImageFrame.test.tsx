import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductDetailPage } from '../src/features/public/ProductDetailPage';
import { ProductImageFrame } from '../src/components/storefront/ProductImageFrame';
import type { Product } from '../src/types/storefront';

const { mockProduct } = vi.hoisted(() => ({
  mockProduct: {
    id: 'prod-red-gown',
    serialNumber: 'CU-WO-001',
    name: 'Crimson Evening Gown',
    slug: 'crimson-evening-gown',
    description: 'Floor-length evening gown.',
    price: 255000,
    stock: 1,
    category: 'womens-one-piece',
    categoryLabel: 'Women One-Piece',
    subcategory: 'Gowns',
    productType: 'Pre-Loved',
    condition: 'Mint',
    gender: 'Women',
    sizes: ['S'],
    variants: [{ id: 'v-s', label: 'S', size: 'S', stock: 1 }],
    images: [
      'https://cdn.example.com/gown-portrait.webp',
      'https://cdn.example.com/gown-square.webp',
      'https://cdn.example.com/gown-landscape.webp',
    ],
    imageDetails: [
      { url: 'https://cdn.example.com/gown-square.webp', originalUrl: 'https://cdn.example.com/gown-square-original.png', alt: 'Square', isCover: false, order: 1, focusX: 60, focusY: 42, zoom: 1.4 },
      { url: 'https://cdn.example.com/gown-portrait.webp', originalUrl: 'https://cdn.example.com/gown-original.png', alt: 'Portrait', isCover: true, order: 0, focusX: 35, focusY: 28, zoom: 1.2 },
    ],
    tags: ['gown'],
    featured: false,
    isNewArrival: false,
    availability: 'Low Stock',
    status: 'ACTIVE',
    createdAt: '2026-01-01T00:00:00.000Z',
  } as Product,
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
    businessWhatsappNumber: '919999999999',
  }),
}));

vi.mock('../src/services/storefrontApi', () => ({
  storefrontApi: {
    getProductBySlug: vi.fn().mockResolvedValue(mockProduct),
  },
}));

vi.mock('../src/services/productService', () => ({
  useCatalogVersion: () => 1,
  mapRawProductToStorefront: (p: Product) => p,
  productService: {
    getProductBySlug: () => mockProduct,
    queryProducts: () => [],
    getRelatedProducts: () => [],
  },
}));

describe('ProductDetailPage Image Presentation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '';
  });

  it('renders a rectangular aspect-[4/5] object-cover frame without circular masking and switches thumbnails', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/product/crimson-evening-gown']}>
          <Routes>
            <Route path="/product/:slug" element={<ProductDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    const mainImg = container.querySelector('img[alt="Crimson Evening Gown view 1"]') as HTMLImageElement | null;
    expect(mainImg).not.toBeNull();
    expect(mainImg?.className).toContain('object-cover');
    expect(mainImg?.className).not.toContain('object-contain');
    expect(mainImg?.parentElement?.className).toContain('aspect-[4/5]');
    expect(mainImg?.parentElement?.className).toContain('rounded-2xl');
    expect(mainImg?.style.objectPosition).toBe('35% 28%');
    expect(mainImg?.style.transform).toBe('scale(1.2)');
    expect(container.innerHTML).not.toContain('wavy-oval');
    expect(container.innerHTML).not.toContain('shape-arch');
    expect(container.querySelector('[aria-label="Brand New product"]')).toBeNull();

    const thumb2 = container.querySelector('button[aria-label="View image 2"]') as HTMLButtonElement | null;
    expect(thumb2).not.toBeNull();
    expect(thumb2?.querySelector('img')?.className).toContain('object-cover');

    await act(async () => {
      thumb2?.click();
    });

    const switchedImg = container.querySelector('img[alt="Crimson Evening Gown view 2"]') as HTMLImageElement | null;
    expect(switchedImg).not.toBeNull();
    expect(switchedImg?.getAttribute('src')).toBe('https://cdn.example.com/gown-square.webp');
    expect(switchedImg?.style.objectPosition).toBe('60% 42%');

    await act(async () => {
      (container.querySelector('[aria-label="View full-size product image"]') as HTMLButtonElement).click();
    });
    const viewer = document.querySelector('[role="dialog"]');
    const fullSizeImage = viewer?.querySelector('img');
    expect(viewer).not.toBeNull();
    expect(fullSizeImage?.getAttribute('src')).toBe('https://cdn.example.com/gown-square-original.png');
    await act(async () => {
      (viewer?.querySelector('[aria-label="Zoom in on full-size image"]') as HTMLButtonElement).click();
    });
    expect(fullSizeImage?.style.height).toBe('120vh');
    await act(async () => {
      (viewer?.querySelector('[aria-label="Close image viewer"]') as HTMLButtonElement).click();
    });

    await act(async () => {
      (container.querySelector('[aria-label="View image 3"]') as HTMLButtonElement).click();
    });
    const legacy = container.querySelector<HTMLImageElement>('img[alt="Crimson Evening Gown view 3"]');
    expect(legacy?.className).toContain('object-top');
    expect(legacy?.style.objectPosition).toBe('');
    await act(async () => {
      (container.querySelector('[aria-label="View full-size product image"]') as HTMLButtonElement).click();
    });
    expect(document.querySelector('[role="dialog"] img')?.getAttribute('src'))
      .toBe('https://cdn.example.com/gown-landscape.webp');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('lets caller crop styles apply for absent, partial, and invalid framing', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <>
          <ProductImageFrame src="/legacy.webp" alt="Top crop" focus="top" />
          <ProductImageFrame src="/legacy.webp" alt="Garment crop" framing={{ focusX: 40 }} />
          <ProductImageFrame src="/legacy.webp" alt="Custom crop" imageClassName="object-[50%_62%]" framing={{ focusX: -1, focusY: 50, zoom: 1 }} />
        </>,
      );
    });
    const images = [...container.querySelectorAll('img')];
    expect(images.map((img) => img.style.objectPosition)).toEqual(['', '', '']);
    expect(images[0]?.classList.contains('object-top')).toBe(true);
    expect(images[1]?.classList.contains('object-[center_25%]')).toBe(true);
    expect(images[2]?.classList.contains('object-[50%_62%]')).toBe(true);
    act(() => root.unmount());
  });

  it('shows the Brand New badge on details from the persisted Fresh Find classification', async () => {
    mockProduct.productType = 'Fresh Find';
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/product/crimson-evening-gown']}>
          <Routes>
            <Route path="/product/:slug" element={<ProductDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('[aria-label="Brand New product"]')?.textContent).toBe('Brand New');
    act(() => root.unmount());
    container.remove();
    mockProduct.productType = 'Pre-Loved';
  });

  it('escapes script-breaking catalog values in the JSON-LD script block', async () => {
    const originalName = mockProduct.name;
    mockProduct.name = '</script><script>window.circleupInjected=true</script>&';
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/product/crimson-evening-gown']}>
          <Routes>
            <Route path="/product/:slug" element={<ProductDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    const jsonLd = container.querySelector('script[type="application/ld+json"]');
    expect(jsonLd?.textContent).toContain('\\u003c/script\\u003e');
    expect(jsonLd?.textContent).not.toContain('</script><script>');
    expect(container.querySelector('script:not([type="application/ld+json"])')).toBeNull();

    act(() => root.unmount());
    container.remove();
    mockProduct.name = originalName;
  });

  it('does not crash with React Error #31 when product.measurements is an object ({} or key/value map)', async () => {
    const objectMeasProduct: Product = {
      ...mockProduct,
      measurements: {} as unknown as string,
      measurementsData: { Bust: '34"', Waist: '28"' },
    };

    const { productService } = await import('../src/services/productService');
    const spy = vi.spyOn(productService, 'getProductBySlug').mockReturnValue(objectMeasProduct);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/product/crimson-evening-gown']}>
          <Routes>
            <Route path="/product/:slug" element={<ProductDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Bust: 34" · Waist: 28"');

    spy.mockRestore();
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('shows a friendly retryable error state when product fetch fails instead of falsely showing not found', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { productService } = await import('../src/services/productService');
    const { storefrontApi } = await import('../src/services/storefrontApi');
    const spy = vi.spyOn(productService, 'getProductBySlug').mockReturnValue(undefined);
    vi.mocked(storefrontApi.getProductBySlug).mockRejectedValueOnce(new Error('Network error 500'));

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/product/crimson-evening-gown']}>
          <Routes>
            <Route path="/product/:slug" element={<ProductDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    expect(container.textContent).toContain("We couldn't load this piece right now. Please try again.");
    expect(container.textContent).toContain('Try Again');
    expect(container.textContent).toContain('Go Home');
    expect(container.textContent).not.toContain('Network error 500');
    expect(consoleSpy).toHaveBeenCalled();

    spy.mockRestore();
    consoleSpy.mockRestore();
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('opens the uncropped full-image viewer modal on main image click with Prev/Next and Escape close', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/product/crimson-evening-gown']}>
          <Routes>
            <Route path="/product/:slug" element={<ProductDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    const zoomTrigger = container.querySelector('button[aria-label="Open full-size view of Crimson Evening Gown"]') as HTMLButtonElement | null;
    expect(zoomTrigger).not.toBeNull();
    expect(container.querySelector('button[aria-label="View full-size product image"]')).not.toBeNull();

    await act(async () => {
      zoomTrigger!.click();
    });

    const dialog = document.body.querySelector('[role="dialog"][aria-label="Crimson Evening Gown image viewer"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('1 / 3');
    const modalImg = dialog?.querySelector('img') as HTMLImageElement | null;
    expect(modalImg?.style.objectFit).toBe('contain');

    const nextBtn = dialog?.querySelector('button[aria-label="Next image"]') as HTMLButtonElement | null;
    expect(nextBtn).not.toBeNull();
    await act(async () => {
      nextBtn!.click();
    });
    expect(dialog?.textContent).toContain('2 / 3');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    act(() => root.unmount());
    container.remove();
  });

  it('hides the clothing Size Guide modal trigger for non-apparel thrifted treasures', async () => {
    const bookItem: Product = {
      ...mockProduct,
      id: 'prod-ex-book',
      serialNumber: 'EX-001',
      name: 'Collector Design Book',
      slug: 'collector-design-book',
      category: 'thrifted-treasure',
      categories: ['thrifted-treasure'],
      subcategory: 'Books',
      sizeCategory: 'none',
      sizes: ['One Size'],
      variants: [{ id: 'v-os', label: 'One Size', size: 'One Size', stock: 1 }],
    };

    const { productService } = await import('../src/services/productService');
    const spy = vi.spyOn(productService, 'getProductBySlug').mockReturnValue(bookItem);
    const { storefrontApi } = await import('../src/services/storefrontApi');
    vi.mocked(storefrontApi.getProductBySlug).mockResolvedValueOnce(bookItem as never);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/product/collector-design-book']}>
          <Routes>
            <Route path="/product/:slug" element={<ProductDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    expect(container.textContent).not.toContain('View Size Guide & Measurements');

    spy.mockRestore();
    act(() => root.unmount());
    container.remove();
  });
});
