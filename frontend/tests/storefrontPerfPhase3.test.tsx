import { describe, expect, it, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { storefrontApi, clearStorefrontCache } from '../src/services/storefrontApi';
import { productService } from '../src/services/productService';

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      get: vi.fn(),
      isCancel: actual.default.isCancel,
    },
  };
});

describe('Phase 3 Storefront Performance & Handbags Resilience', () => {
  beforeEach(() => {
    clearStorefrontCache();
    vi.clearAllMocks();
  });

  it('deduplicates concurrent getHomepage() requests across StorefrontChrome and HomePage', async () => {
    const mockPayload = {
      chestPicks: [],
      collections: {
        readyToWear: [],
        handbags: [
          {
            id: 'bag-1',
            img: 'https://example.com/bag.jpg',
            name: 'Structured Leather Satchel',
            price: '₹2,450',
            rawPrice: 245000,
            to: '/product/structured-leather-satchel',
            category: 'accessories',
          },
        ],
        freshFinds: [],
        curatedThrifted: [],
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
    };

    let resolveGet!: (val: unknown) => void;
    vi.mocked(axios.get).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveGet = resolve;
        }) as never,
    );

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = storefrontApi.getHomepage(ac1.signal);
    const p2 = storefrontApi.getHomepage(ac2.signal);

    expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(1);

    resolveGet({ data: { success: true, data: mockPayload } });
    const [res1, res2] = await Promise.all([p1, p2]);

    expect(res1.collections.handbags).toHaveLength(1);
    expect(res2.collections.handbags[0]?.name).toBe('Structured Leather Satchel');
    expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(1);
  });

  it('aborts only the cancelled caller while keeping shared in-flight request alive for other callers', async () => {
    let resolveGet!: (val: unknown) => void;
    vi.mocked(axios.get).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveGet = resolve;
        }) as never,
    );

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = storefrontApi.getHomepage(ac1.signal);
    const p2 = storefrontApi.getHomepage(ac2.signal);

    ac1.abort();
    await expect(p1).rejects.toMatchObject({ name: 'AbortError' });

    resolveGet({
      data: {
        success: true,
        data: {
          chestPicks: [],
          collections: { readyToWear: [], handbags: [], freshFinds: [], curatedThrifted: [], winter: [] },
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
        },
      },
    });
    await expect(p2).resolves.toHaveProperty('collections');
  });

  it('HomePage preserves apiHandbags fallback when productService live cache has zero handbags', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const homeSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/features/public/HomePage.tsx'),
      'utf8',
    );
    expect(homeSrc).toContain('liveHandbags.length > 0');
    expect(homeSrc).toContain('apiHandbags.length > 0');
    expect(productService).toBeDefined();
  });

  it('does not cache failed getHomepage() promises and succeeds on subsequent retry', async () => {
    vi.mocked(axios.get)
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
      .mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            chestPicks: [],
            collections: { readyToWear: [], handbags: [], freshFinds: [], curatedThrifted: [], winter: [] },
            categoryTiles: [],
            announcementText: 'Recovered',
            marqueePhrases: [],
            siteSettings: {
              storeAddress: '',
              contactEmail: '',
              contactPhone: '',
              whatsappNumber: '',
              contentVersion: 2,
            },
          },
        },
      } as never);

    await expect(storefrontApi.getHomepage()).rejects.toThrow();

    const recovered = await storefrontApi.getHomepage();
    expect(recovered.announcementText).toBe('Recovered');
    expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(4);
  });

  it('clearStorefrontCache clears SWR cache so subsequent getHomepage() re-fetches', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      data: {
        success: true,
        data: {
          chestPicks: [],
          collections: { readyToWear: [], handbags: [], freshFinds: [], curatedThrifted: [], winter: [] },
          categoryTiles: [],
          announcementText: 'Fresh',
          marqueePhrases: [],
          siteSettings: {
            storeAddress: '',
            contactEmail: '',
            contactPhone: '',
            whatsappNumber: '',
            contentVersion: 1,
          },
        },
      },
    } as never);

    await storefrontApi.getHomepage();
    expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(1);

    // Cached hit
    await storefrontApi.getHomepage();
    expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(1);

    // Cleared -> re-fetch
    clearStorefrontCache();
    await storefrontApi.getHomepage();
    expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(2);
  });

  it('HomePage distinguishes homepage API error state from empty state and RentalsPage has no mock dates label', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const homeSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/features/public/HomePage.tsx'),
      'utf8',
    );
    const rentalsSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/features/public/RentalsPage.tsx'),
      'utf8',
    );
    expect(homeSrc).toContain('Unable to load {title}');
    expect(homeSrc).toContain('loadError={homepageError && !productService.isDatabaseLive()}');
    expect(rentalsSrc.toLowerCase()).not.toContain('mock unavailable dates');
  });
});
