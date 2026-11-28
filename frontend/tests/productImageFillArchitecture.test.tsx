import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { productService } from '../src/services/productService';
import { ProductImageFrame } from '../src/components/storefront/ProductImageFrame';
import { ProductDetailPage } from '../src/features/public/ProductDetailPage';
import { HomePage } from '../src/features/public/HomePage';
import type { Product } from '../src/types/storefront';

vi.mock('../src/context/StoreContext', () => ({
  useStore: () => ({
    isWishlisted: () => false,
    toggleWishlist: vi.fn(),
    addToCart: vi.fn(),
    totals: { itemCount: 0, subtotal: 0 },
    wishlistIds: [],
    openSearch: vi.fn(),
  }),
}));

function makeProduct(overrides: Partial<Product>): Product {
  return {
    id: 'prod-1',
    serialNumber: 'WJ-001',
    name: 'Brown Denim Jacket',
    slug: 'brown-denim-jacket',
    description: 'Structured denim jacket',
    price: 220000,
    images: ['https://example.com/jacket-1.jpg', 'https://example.com/jacket-2.jpg'],
    category: 'womens-upperwear',
    categories: ['womens-upperwear'],
    categoryLabel: "Women's Upperwear",
    subcategory: 'Denim Jackets',
    productType: 'Pre-Loved',
    condition: 'Gently Used',
    gender: 'Women',
    sizes: ['M'],
    variants: [{ id: 'v1', label: 'M', size: 'M', stock: 1 }],
    stock: 1,
    tags: [],
    featured: false,
    isNewArrival: false,
    availability: 'In Stock',
    status: 'AVAILABLE',
    createdAt: '2026-11-10T09:00:00Z',
    ...overrides,
  };
}

describe('Global Product Image Fill Architecture', () => {
  beforeEach(() => {
    productService.clearCatalog();
  });

  it('ProductDetailPage main gallery and thumbnails fill their frames with object-cover and zero padding/object-contain for clothing', async () => {
    productService.setProducts([makeProduct({})]);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/product/brown-denim-jacket']}>
          <Routes>
            <Route path="/product/:slug" element={<ProductDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    const mainImg = container.querySelector('img[alt="Brown Denim Jacket view 1"]') as HTMLImageElement | null;
    expect(mainImg).not.toBeNull();
    expect(mainImg!.className).toContain('object-cover');
    expect(mainImg!.className).not.toContain('object-contain');
    expect(mainImg!.className).toContain('absolute');
    expect(mainImg!.className).toContain('inset-0');

    const mainFrame = mainImg!.parentElement!;
    expect(mainFrame.className).toContain('aspect-[4/5]');
    expect(mainFrame.className).not.toContain('p-2');
    expect(mainFrame.className).not.toContain('p-3');

    const thumbButton = container.querySelector('button[aria-label="View image 2"]') as HTMLButtonElement | null;
    expect(thumbButton).not.toBeNull();
    expect(thumbButton!.className).not.toContain('p-1');
    const thumbImg = thumbButton!.querySelector('img')!;
    expect(thumbImg.className).toContain('object-cover');
    expect(thumbImg.className).not.toContain('object-contain');

    expect(container.querySelector('.shape-arch')).toBeNull();
    expect(container.querySelector('.blob-frame')).toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });

  it('ProductImageFrame renders square and 4/5 edge-to-edge frames and preserves thrifted-treasure zoom + HomePage Blobs', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const squareHtml = renderToStaticMarkup(
      <ProductImageFrame src="https://example.com/item.jpg" alt="Square Item" ratio="square" />,
    );
    expect(squareHtml).toContain('aspect-square');
    expect(squareHtml).toContain('object-cover');
    expect(squareHtml).toContain('object-center');
    expect(squareHtml).toContain('absolute inset-0');

    const portraitHtml = renderToStaticMarkup(
      <ProductImageFrame src="https://example.com/item.jpg" alt="Portrait Item" ratio="4/5" />,
    );
    expect(portraitHtml).toContain('aspect-[4/5]');
    expect(portraitHtml).toContain('object-cover');
    expect(portraitHtml).toContain('object-[center_25%]');

    // HomePage preserves decorative Blob elements
    const homeHtml = renderToStaticMarkup(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );
    expect(homeHtml).toContain('blob-frame');
    expect(homeHtml).toContain('shape-wavy-oval');
    expect(homeHtml).toContain('shape-petal');

    // Thrifted Treasure ProductDetailPage keeps zoom control working
    productService.setProducts([
      makeProduct({
        id: 'tt-1',
        name: 'Vintage Brass Lamp',
        slug: 'vintage-brass-lamp',
        category: 'thrifted-treasure',
        categories: ['thrifted-treasure'],
        categoryLabel: 'Thrifted Treasure',
        subcategory: 'Home & Living',
      }),
    ]);

    const ttContainer = document.createElement('div');
    document.body.appendChild(ttContainer);
    const ttRoot = createRoot(ttContainer);
    await act(async () => {
      ttRoot.render(
        <MemoryRouter initialEntries={['/product/vintage-brass-lamp']}>
          <Routes>
            <Route path="/product/:slug" element={<ProductDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    const zoomBtn = ttContainer.querySelector('button[aria-label="Zoom in on product"]') as HTMLButtonElement | null;
    expect(zoomBtn).not.toBeNull();
    await act(async () => {
      zoomBtn!.click();
    });
    const zoomedImg = ttContainer.querySelector('img[alt="Vintage Brass Lamp view 1"]') as HTMLImageElement;
    expect(zoomedImg.className).toContain('scale-125');

    await act(async () => ttRoot.unmount());
    ttContainer.remove();
  });

  it('Static guard: storefront product image components do not reintroduce object-contain or clip-path', () => {
    const filesToCheck = [
      'src/components/storefront/ProductCard.tsx',
      'src/features/public/ProductDetailPage.tsx',
      'src/features/public/HomePage.tsx',
      'src/features/public/CartPage.tsx',
      'src/features/public/WishlistPage.tsx',
      'src/features/public/RentalsPage.tsx',
      'src/features/public/RentalDetailPage.tsx',
      'src/features/public/NewArrivalsPage.tsx',
      'src/features/public/HandcraftedPage.tsx',
    ];

    for (const relPath of filesToCheck) {
      const fullPath = path.resolve(process.cwd(), relPath);
      const source = fs.readFileSync(fullPath, 'utf8');
      expect(source, `${relPath} must not use object-contain`).not.toContain('object-contain');
      expect(source, `${relPath} must not use clip-path`).not.toContain('clip-path');
    }

    const stylesPath = path.resolve(process.cwd(), 'src/styles.css');
    const stylesSrc = fs.readFileSync(stylesPath, 'utf8');
    expect(stylesSrc, 'styles.css must not apply blur(7px) to product images').not.toContain('filter: blur(7px)');
  });
});
