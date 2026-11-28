import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ProductCard } from '../src/components/storefront/ProductCard';
import type { Product } from '../src/types/storefront';

vi.mock('../src/context/StoreContext', () => ({
  useStore: () => ({
    isWishlisted: () => false,
    toggleWishlist: vi.fn(),
  }),
}));

const sampleProduct: Product = {
  id: 'prod-focus-1',
  serialNumber: 'WU-001',
  name: 'Vintage Olive Shirt',
  slug: 'vintage-olive-shirt',
  description: 'Soft cotton shirt.',
  price: 85000,
  images: ['/assets/shirt.webp'],
  category: 'womens-upperwear',
  categories: ['womens-upperwear'],
  categoryLabel: 'Womens Upperwear',
  subcategory: 'Shirts',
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
};

describe('ProductCard click focus outline', () => {
  it('uses :has(:focus-visible) instead of :focus-within for .product-tile outline while keeping .home-product-card untouched', () => {
    const cssPath = path.resolve(__dirname, '../src/styles.css');
    const css = fs.readFileSync(cssPath, 'utf8');

    expect(css).toMatch(/\.home-product-card:focus-visible,\s*\.product-tile:has\(:focus-visible\)\s*\{/);
    expect(css).not.toMatch(/\.product-tile:focus-within\s*\{[^}]*outline\s*:/);
  });

  it('ProductCard links use focus-visible outline classes rather than click-triggered focus outline', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ProductCard product={sampleProduct} />
      </MemoryRouter>,
    );

    expect(html).toContain('product-tile');
    expect(html).toContain('focus-visible:outline-2');
    expect(html).not.toContain('focus:outline-');
  });
});
