import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Product } from '../src/types/storefront';

vi.mock('../src/context/StoreContext', () => ({
  useStore: () => ({
    isWishlisted: () => false,
    toggleWishlist: vi.fn(),
    addToCart: vi.fn(),
  }),
}));

import { productService } from '../src/services/productService';
import { ProductCard } from '../src/components/storefront/ProductCard';
import { ProductDetailPage } from '../src/features/public/ProductDetailPage';

const sampleProduct = (overrides: Partial<Product> = {}): Product => ({
  id: 'prod-arch-test',
  serialNumber: 'CU-001',
  name: 'Classic Linen Shirt',
  slug: 'classic-linen-shirt',
  description: 'Linen shirt',
  price: 150000,
  stock: 1,
  images: ['https://example.com/shirt.jpg'],
  sizes: ['M'],
  variants: [],
  category: 'womens-upperwear',
  categoryLabel: "Women's Upperwear",
  subcategory: 'Shirts',
  productType: 'Pre-Loved',
  condition: 'Mint',
  gender: 'Women',
  tags: [],
  featured: false,
  isNewArrival: false,
  status: 'AVAILABLE',
  availability: 'In Stock',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('Global Product Image Shape Architecture', () => {
  it('defaults ProductCard to rectangular framing without arch/Blob clipping', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ProductCard product={sampleProduct()} />
      </MemoryRouter>,
    );
    expect(html).toContain('product-image-frame--rect');
    expect(html).toContain('rounded-xl');
    expect(html).toContain('object-cover');
    expect(html).not.toContain('shape-arch');
    expect(html).not.toContain('blob-frame');
  });

  it('propagates aspect-square to both outer frame and inner img without dome clipping', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ProductCard
          product={sampleProduct({ category: 'footwear', categoryLabel: 'Footwear' })}
          aspectClass="aspect-square"
        />
      </MemoryRouter>,
    );
    expect(html).toContain('product-image-frame--rect w-full aspect-square');
    expect(html).toContain('object-cover');
    expect(html).toContain('object-center');
    expect(html).not.toContain('shape-arch');
    expect(html).not.toContain('blob-frame');
  });

  it('preserves explicit decorative arch mode when imageShape="arch" is passed', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ProductCard product={sampleProduct()} imageShape="arch" />
      </MemoryRouter>,
    );
    expect(html).toContain('blob-frame');
    expect(html).toContain('shape-arch');
  });

  it('uses rectangular frames for HomePage product rails, CartPage, and WishlistPage while keeping decorative Blobs', () => {
    const srcDir = path.resolve(__dirname, '../src/features/public');
    const homeSrc = fs.readFileSync(path.join(srcDir, 'HomePage.tsx'), 'utf8');
    const cartSrc = fs.readFileSync(path.join(srcDir, 'CartPage.tsx'), 'utf8');
    const wishlistSrc = fs.readFileSync(path.join(srcDir, 'WishlistPage.tsx'), 'utf8');

    // HomePage Ready-to-Wear / Bags product cards use shared ProductImageFrame instead of Blob shape="arch"
    expect(homeSrc).toContain('<ProductImageFrame');
    expect(homeSrc).toContain('home-product-media');
    // Decorative editorial Blobs remain intact on HomePage
    expect(homeSrc).toContain('<Blob');
    // Cart & Wishlist product thumbnails use rectangular rounded-xl frames
    expect(cartSrc).not.toContain('shape="arch"');
    expect(wishlistSrc).not.toContain('shape="arch"');
  });

  it('renders Jewellery ProductDetailPage and You Might Also Like cards without dome/arch clipping', async () => {
    const mainJewellery = sampleProduct({
      id: 'jw-main-1',
      serialNumber: 'JW-001',
      name: 'Brass Statement Ring',
      slug: 'brass-statement-ring',
      category: 'jewellery',
      categoryLabel: 'Jewellery',
      images: ['https://example.com/ring-1.jpg', 'https://example.com/ring-2.jpg'],
    });
    const relatedJewellery = sampleProduct({
      id: 'jw-rel-1',
      serialNumber: 'JW-002',
      name: 'Silver Hoop Earrings',
      slug: 'silver-hoop-earrings',
      category: 'jewellery',
      categoryLabel: 'Jewellery',
      images: ['https://example.com/hoops.jpg'],
    });

    productService.setProducts([mainJewellery, relatedJewellery]);

    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/product/brass-statement-ring']}>
          <Routes>
            <Route path="/product/:slug" element={<ProductDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    const relatedImg = host.querySelector('img[alt="Silver Hoop Earrings"]') as HTMLImageElement | null;
    expect(relatedImg).not.toBeNull();
    expect(relatedImg?.closest('.product-image-frame--rect')).not.toBeNull();
    expect(host.innerHTML).not.toContain('shape-arch');
    expect(host.innerHTML).not.toContain('blob-frame');

    root.unmount();
  });
});
