import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { productService } from '../src/services/productService';
import { storefrontApi } from '../src/services/storefrontApi';
import { apiClient } from '../src/services/apiClient';
import { HomePage } from '../src/features/public/HomePage';
import { CategoryListingPage } from '../src/features/public/CategoryListingPage';
import { NewArrivalsPage } from '../src/features/public/NewArrivalsPage';
import { CATEGORIES } from '../src/data/categories';
import { validateHomepageRailConfigs } from '@circleup/shared';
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
    serialNumber: 'CU-001',
    name: 'Test Product',
    slug: 'test-product',
    description: 'Test description',
    price: 150000,
    images: ['/assets/bag-1.webp'],
    category: 'accessories',
    categories: ['accessories'],
    categoryLabel: 'Accessories',
    subcategory: 'Bags & Belts',
    productType: 'Pre-Loved',
    condition: 'Gently Used',
    gender: 'Unisex',
    sizes: ['One Size'],
    variants: [{ id: 'v1', label: 'One Size', size: 'One Size', stock: 1 }],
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

describe('Homepage Rail Filtering & Collection Integrity', () => {
  beforeEach(() => {
    productService.clearCatalog();
    vi.restoreAllMocks();
  });

  it('Handbags rail returns only handbag products and excludes books and ties', async () => {
    vi.spyOn(storefrontApi, 'getHomepage').mockRejectedValue(new Error('offline'));

    productService.setProducts([
      makeProduct({
        id: 'bag-1',
        serialNumber: 'BB-001',
        name: 'Structured Leather Satchel',
        slug: 'structured-leather-satchel',
        category: 'accessories',
        categories: ['accessories'],
        subcategory: 'Bags & Belts',
        tags: ['handbag'],
      }),
      makeProduct({
        id: 'bag-multi',
        serialNumber: 'HC-002',
        name: 'Woven Artisan Tote Bag',
        slug: 'woven-artisan-tote-bag',
        category: 'handcrafted',
        categories: ['handcrafted', 'accessories'],
        subcategory: 'Bags',
        tags: ['tote'],
      }),
      makeProduct({
        id: 'book-1',
        serialNumber: 'EX-010',
        name: 'Peter Pan',
        slug: 'peter-pan',
        price: 10000,
        category: 'thrifted-treasure',
        categories: ['thrifted-treasure'],
        categoryLabel: 'Small Finds',
        subcategory: 'Books',
        tags: ['book'],
      }),
      makeProduct({
        id: 'book-2',
        serialNumber: 'EX-011',
        name: 'Men Are From Mars, Women Are From Venus',
        slug: 'men-are-from-mars-women-are-from-venus',
        price: 15000,
        category: 'thrifted-treasure',
        categories: ['thrifted-treasure'],
        categoryLabel: 'Small Finds',
        subcategory: 'Books',
        tags: ['book'],
      }),
      makeProduct({
        id: 'tie-1',
        serialNumber: 'TCE-020',
        name: 'Blue Printed Tie (Romario Manzini)',
        slug: 'blue-printed-tie-romario-manzini',
        price: 18000,
        category: 'accessories',
        categories: ['accessories'],
        categoryLabel: 'Accessories',
        subcategory: 'Scarves & Ties',
        tags: ['tie'],
      }),
      makeProduct({
        id: 'tie-2',
        serialNumber: 'TCE-021',
        name: 'Purple Tie (Armarichi)',
        slug: 'purple-tie-armarichi',
        price: 18000,
        category: 'accessories',
        categories: ['accessories'],
        categoryLabel: 'Accessories',
        subcategory: 'Scarves & Ties',
        tags: ['tie'],
      }),
      makeProduct({
        id: 'belt-1',
        serialNumber: 'BB-014',
        categoryCode: 'BB',
        name: 'Black Suede Belt',
        slug: 'black-suede-belt',
        price: 18000,
        category: 'accessories',
        categories: ['accessories'],
        categoryLabel: 'Accessories',
        subcategory: 'Bags & Belts',
        tags: [],
      }),
      makeProduct({
        id: 'bag-yellow',
        serialNumber: 'BB-015',
        categoryCode: 'BB',
        name: 'Y2K Yellow shoulder bag (Tango bag)',
        slug: 'y2k-yellow-shoulder-bag',
        price: 50000,
        category: 'accessories',
        categories: ['accessories'],
        categoryLabel: 'Accessories',
        subcategory: 'Bags & Belts',
        tags: [],
      }),
      makeProduct({
        id: 'bag-grey',
        serialNumber: 'BB-016',
        categoryCode: 'BB',
        name: 'Grey Tote Bag (Mighty Atom)',
        slug: 'grey-tote-bag',
        price: 25000,
        category: 'accessories',
        categories: ['accessories'],
        categoryLabel: 'Accessories',
        subcategory: 'Bags & Belts',
        tags: [],
      }),
    ]);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <HomePage />
        </MemoryRouter>,
      );
    });

    const handbagsSection = container.querySelector('#handbags');
    expect(handbagsSection).not.toBeNull();
    const html = handbagsSection!.innerHTML;

    expect(html).toContain('Structured Leather Satchel');
    expect(html).toContain('Woven Artisan Tote Bag');
    expect(html).toContain('Y2K Yellow shoulder bag (Tango bag)');
    expect(html).toContain('Grey Tote Bag (Mighty Atom)');
    expect(html).not.toContain('Black Suede Belt');
    expect(html).not.toContain('Peter Pan');
    expect(html).not.toContain('Men Are From Mars, Women Are From Venus');
    expect(html).not.toContain('Blue Printed Tie (Romario Manzini)');
    expect(html).not.toContain('Purple Tie (Armarichi)');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Multi-category product appears in Ready-To-Wear when secondary category matches', async () => {
    vi.spyOn(storefrontApi, 'getHomepage').mockRejectedValue(new Error('offline'));

    productService.setProducts([
      makeProduct({
        id: 'unisex-shirt',
        serialNumber: 'MS-001',
        name: 'Boxy Poplin Shirt',
        slug: 'boxy-poplin-shirt',
        category: 'mens-upperwear',
        categories: ['mens-upperwear', 'womens-upperwear'],
        subcategory: 'Shirts',
      }),
      makeProduct({
        id: 'mens-pants',
        serialNumber: 'MB-001',
        name: 'Carpenter Trousers',
        slug: 'carpenter-trousers',
        category: 'mens-bottomwear',
        categories: ['mens-bottomwear'],
        subcategory: 'Pants',
      }),
    ]);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <HomePage />
        </MemoryRouter>,
      );
    });

    const rtwSection = container.querySelector('#ready-to-wear');
    expect(rtwSection).not.toBeNull();
    const html = rtwSection!.innerHTML;

    expect(html).toContain('Boxy Poplin Shirt');
    expect(html).not.toContain('Carpenter Trousers');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Shows empty state instead of unrelated products when Handbags has no matching items', async () => {
    vi.spyOn(storefrontApi, 'getHomepage').mockRejectedValue(new Error('offline'));

    productService.setProducts([
      makeProduct({
        id: 'book-only',
        name: 'Peter Pan',
        slug: 'peter-pan',
        category: 'thrifted-treasure',
        categories: ['thrifted-treasure'],
        subcategory: 'Books',
      }),
      makeProduct({
        id: 'tie-only',
        name: 'Purple Tie (Armarichi)',
        slug: 'purple-tie-armarichi',
        category: 'accessories',
        categories: ['accessories'],
        subcategory: 'Scarves & Ties',
      }),
    ]);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <HomePage />
        </MemoryRouter>,
      );
    });

    const handbagsSection = container.querySelector('#handbags');
    expect(handbagsSection).not.toBeNull();
    const html = handbagsSection!.innerHTML;

    expect(html).toContain('Handbags are being restocked');
    expect(html).not.toContain('Curating New Arrivals');
    expect(html).not.toContain('Peter Pan');
    expect(html).not.toContain('Purple Tie (Armarichi)');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Handbags rail matches real-world BB / "Bags and belts" handbags even without exact tag', async () => {
    vi.spyOn(storefrontApi, 'getHomepage').mockRejectedValue(new Error('offline'));

    productService.setProducts([
      makeProduct({
        id: 'bb-bag',
        serialNumber: 'BB-014',
        categoryCode: 'BB',
        name: 'Tan Saddle Bag',
        slug: 'tan-saddle-bag',
        category: 'accessories',
        categories: ['accessories'],
        subcategory: 'Bags and belts',
        tags: [],
      }),
    ]);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <HomePage />
        </MemoryRouter>,
      );
    });

    const handbagsSection = container.querySelector('#handbags');
    expect(handbagsSection).not.toBeNull();
    expect(handbagsSection!.innerHTML).toContain('Tan Saddle Bag');

    await act(async () => root.unmount());
    container.remove();
  });

  it('homepage Fresh Finds and Curated Thrifted use persisted classification and link to their catalogs', async () => {
    vi.spyOn(storefrontApi, 'getHomepage').mockRejectedValue(new Error('offline'));

    productService.setProducts([
      makeProduct({
        id: 'fresh-find',
        name: 'Fresh classified product',
        slug: 'fresh-classified-product',
        productType: 'Fresh Find',
        condition: 'Gently Used',
        category: 'thrifted-treasure',
        categories: ['thrifted-treasure'],
        tags: ['pre-loved'],
      }),
      makeProduct({
        id: 'pre-loved',
        name: 'Pre-loved classified product',
        slug: 'pre-loved-classified-product',
        productType: 'Pre-Loved',
        condition: 'Gently Used',
        category: 'womens-upperwear',
        categories: ['womens-upperwear'],
        tags: ['fresh find'],
      }),
      makeProduct({
        id: 'rental',
        name: 'Brand new rental product',
        slug: 'brand-new-rental-product',
        productType: 'Rental',
        condition: 'Brand New',
      }),
    ]);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <HomePage />
        </MemoryRouter>,
      );
    });

    const freshFinds = container.querySelector('#fresh-finds');
    const curatedThrifted = container.querySelector('#curated-thrifted');
    expect(freshFinds).not.toBeNull();
    expect(curatedThrifted).not.toBeNull();
    expect(freshFinds!.textContent).toContain('Fresh classified product');
    expect(freshFinds!.textContent).toContain('Brand New');
    expect(freshFinds!.textContent).not.toContain('Pre-loved classified product');
    expect(freshFinds!.textContent).not.toContain('Brand new rental product');
    expect(freshFinds!.querySelector('a[href="/brand-new"]')).not.toBeNull();
    expect(curatedThrifted!.textContent).toContain('Pre-loved classified product');
    expect(curatedThrifted!.textContent).not.toContain('Fresh classified product');
    expect(curatedThrifted!.textContent).not.toContain('Brand new rental product');
    expect(curatedThrifted!.querySelector('a[href="/thrifted"]')).not.toBeNull();
    expect(productService.getFreshFindProducts().map((product) => product.id)).toEqual(['fresh-find']);

    await act(async () => root.unmount());
    container.remove();
  });

  it('homepage validates classified API rows before rendering either section', async () => {
    productService.setProducts([]);
    vi.spyOn(storefrontApi, 'getHomepage').mockResolvedValue({
      chestPicks: [],
      collections: {
        readyToWear: [],
        handbags: [],
        freshFinds: [
          { id: 'api-fresh', name: 'API Fresh Find', img: '/fresh.webp', price: '₹1,500', rawPrice: 150000, to: '/product/api-fresh', productType: 'Fresh Find' },
          { id: 'wrong-fresh', name: 'Misclassified thrift', img: '/wrong.webp', price: '₹1,500', rawPrice: 150000, to: '/product/wrong', productType: 'Pre-Loved' },
        ],
        curatedThrifted: [
          { id: 'api-thrift', name: 'API Pre-Loved', img: '/thrift.webp', price: '₹1,500', rawPrice: 150000, to: '/product/api-thrift', productType: 'Pre-Loved' },
          { id: 'wrong-thrift', name: 'Misclassified fresh', img: '/wrong.webp', price: '₹1,500', rawPrice: 150000, to: '/product/wrong', productType: 'Fresh Find' },
        ],
        winter: [],
      },
      categoryTiles: [],
      announcementText: '',
      marqueePhrases: [],
      siteSettings: {
        storeAddress: '',
        contactEmail: '',
        contactPhone: '',
        whatsappNumber: '',
        contentVersion: 1,
      },
    } as never);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <HomePage />
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    const freshFinds = container.querySelector('#fresh-finds')!;
    const curatedThrifted = container.querySelector('#curated-thrifted')!;
    expect(freshFinds.textContent).toContain('API Fresh Find');
    expect(freshFinds.textContent).not.toContain('Misclassified thrift');
    expect(curatedThrifted.textContent).toContain('API Pre-Loved');
    expect(curatedThrifted.textContent).not.toContain('Misclassified fresh');

    await act(async () => root.unmount());
    container.remove();
  });

  it('New Arrivals follows active drop order and releases archived pieces back to their classifications', async () => {
    const fresh = makeProduct({ id: 'fresh', name: 'Fresh classified product', productType: 'Fresh Find' });
    const thrift = makeProduct({ id: 'thrift', name: 'Pre-loved product', productType: 'Pre-Loved' });
    const unrelated = makeProduct({ id: 'unrelated', name: 'Unrelated product', isNewArrival: true });
    const catalog = [fresh, thrift, unrelated];
    productService.setProducts(catalog);
    let activeDrop: { id: string; name: string; description: string; coverImage: null; products: Product[] } | null = null;
    vi.spyOn(apiClient, 'get').mockImplementation(async (url) => ({
      data: { success: true, data: url === '/drops/active' ? activeDrop : catalog },
    }));

    const renderArrivals = () => renderToStaticMarkup(
      <MemoryRouter>
        <NewArrivalsPage />
      </MemoryRouter>,
    );

    await productService.refreshActiveDrop();
    expect(renderArrivals()).toContain('The next drop is coming');
    expect(renderArrivals()).not.toContain('Unrelated product');

    activeDrop = { id: 'first-drop', name: 'First drop', description: '', coverImage: null, products: [thrift, fresh] };
    await productService.refreshActiveDrop();
    const html = renderArrivals();
    expect(html).toContain('Fresh classified product');
    expect(html).toContain('Brand New');
    expect(html.indexOf('Pre-loved product')).toBeLessThan(html.indexOf('Fresh classified product'));
    expect(html).not.toContain('Unrelated product');
    expect(productService.queryProducts({ category: 'accessories' }).map((product) => product.id)).toEqual(['unrelated']);
    expect(productService.queryProducts({ search: 'Pre-loved' }).map((product) => product.id)).toEqual(['thrift']);
    expect(productService.getProductById('thrift')?.name).toBe('Pre-loved product');

    activeDrop = { id: 'second-drop', name: 'Second drop', description: '', coverImage: null, products: [fresh] };
    await productService.refreshAfterDropPublication(false);
    expect(renderArrivals()).not.toContain('Pre-loved product');
    expect(productService.getThriftedProducts().map((product) => product.id)).toContain('thrift');
    expect(productService.getFreshFindProducts()).toEqual([]);
  });

  it('CategoryListingPage renders empty state for an unknown category slug instead of full catalog', () => {
    productService.setProducts([
      makeProduct({
        id: 'p-1',
        name: 'Vintage Blazer',
        slug: 'vintage-blazer',
        category: 'womens-upperwear',
        categories: ['womens-upperwear'],
      }),
    ]);

    const html = renderToStaticMarkup(
      <MemoryRouter>
        <CategoryListingPage categorySlug={'non-existent-category' as never} />
      </MemoryRouter>,
    );

    expect(html).toContain('Category unavailable');
    expect(html).not.toContain('Vintage Blazer');
  });

  it('validates that every configured homepage rail resolves to a real category and throws on unknown category', () => {
    const validSlugs = new Set(CATEGORIES.map((c) => c.slug));
    expect(() => validateHomepageRailConfigs(validSlugs)).not.toThrow();

    const incompleteSlugs = new Set(CATEGORIES.map((c) => c.slug).filter((s) => s !== 'accessories'));
    expect(() => validateHomepageRailConfigs(incompleteSlugs)).toThrow(/unknown category slug/i);
  });
});
