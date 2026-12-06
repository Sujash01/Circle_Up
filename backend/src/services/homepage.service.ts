import { productRepository } from '../repositories/product.repository.js';
import { settingsRepository } from '../repositories/settings.repository.js';
import { formatPrice, productImageFramingSchema, type IProductItem, type ProductImageFraming } from '@circleup/shared';
import { getConfiguredWhatsappNumber } from '../repositories/settings.repository.js';
import { dropRepository } from '../repositories/drop.repository.js';

function getCoverFraming(product: IProductItem): ProductImageFraming | undefined {
  const coverUrl = product.images[0];
  const detail = product.imageDetails?.find((item) => item.url === coverUrl);
  if (!detail) return undefined;
  const parsed = productImageFramingSchema.safeParse(detail);
  return parsed.success ? parsed.data : undefined;
}

let cachedHomepagePayload: unknown = null;
let homepageCacheExpiresAt = 0;
let cachedActiveDropId: string | null = null;

export function invalidateHomepageCache(): void {
  cachedHomepagePayload = null;
  homepageCacheExpiresAt = 0;
}

export const homepageService = {
  async getHomepagePayload() {
    if (process.env.NODE_ENV === 'test') return this.buildPayload();
    const { data, error } = await dropRepository.activeId();
    if (error && error.code !== 'PGRST205' && error.code !== '42P01') return this.buildPayload();
    const activeDropId = (data?.id as string | undefined) ?? null;
    const now = Date.now();
    if (cachedHomepagePayload && activeDropId === cachedActiveDropId && now < homepageCacheExpiresAt) {
      return cachedHomepagePayload as ReturnType<typeof this.buildPayload>;
    }

    const payload = await this.buildPayload();
    cachedHomepagePayload = payload;
    cachedActiveDropId = activeDropId;
    homepageCacheExpiresAt = now + 60_000; // 60s memory cache
    return payload;
  },

  async buildPayload() {
    const [
      chestProducts,
      readyToWearProducts,
      handbagProducts,
      freshFindProducts,
      curatedThriftedProducts,
      settings,
    ] = await Promise.all([
      productRepository.findChestPicks(),
      productRepository.findCollectionRow('readyToWear', 4),
      productRepository.findCollectionRow('handbags', 4),
      productRepository.findHomepageProductsByType('Fresh Find', 4),
      productRepository.findHomepageProductsByType('Pre-Loved', 4),
      settingsRepository.getSettings(),
    ]);

    // Format 4-6 chest picks for 3D treasure chest
    const chestPicks = chestProducts
      .filter((product) => product.productType === 'Pre-Loved')
      .slice(0, 6)
      .map((p, idx) => {
        const bgs: Array<[string, string]> = [
          ['#c9d3b0', '#9fae80'],
          ['#e7e1ce', '#c8d3b0'],
          ['#bfd0dc', '#8aa6bc'],
          ['#e7e1ce', '#c8d3b0'],
          ['#d9cdb5', '#a89572'],
          ['#d4e2c8', '#a4ba94'],
        ];
        return {
          id: p.id || String((p as unknown as { _id: string })._id),
          name: p.name,
          price: formatPrice(p.price),
          rawPrice: p.price,
          tag: p.badge || (p.sizes?.[0] ? `Size ${p.sizes[0]}` : 'Vintage find'),
          productType: 'Pre-Loved' as const,
          bg: bgs[idx % bgs.length] || ['#c9d3b0', '#9fae80'],
          img: p.images[0] || '',
          framing: getCoverFraming(p),
          to: `/product/${p.slug}`,
        };
      });

    // 4 Category World Tiles
    const defaultCategoryTiles = [
      {
        to: '/rentals',
        title: 'Rentals',
        note: 'Wear for an occasion, then return it',
        img: '/assets/rentals-world.webp',
        alt: 'Model wearing feathered sheer lace top, gold fringed corset, and pinstripe trousers',
      },
      {
        to: '/thrifted-treasure',
        title: 'Small Finds',
        note: 'One-of-one finds',
        img: '/assets/small-finds-world.webp',
        alt: 'Green camo handheld radio resting on an antique folded map over weathered wood',
      },
      {
        to: '/accessories',
        title: 'Accessories',
        note: 'Bags, scarves and small things',
        img: '/assets/accessories-world.webp',
        alt: 'Model wearing sunglasses, gold crescent earrings, snake ring, and layered choker',
      },
      {
        to: '/events',
        title: 'Social Circle',
        note: 'Store sales and community days',
        img: '/assets/social-circle-world.webp',
        alt: 'CircleUp community members gathered together on a rooftop evening',
      },
    ];

    const categoryTiles =
      settings.categoryTiles && settings.categoryTiles.length === 4
        ? settings.categoryTiles
        : defaultCategoryTiles;

    // Winter Collection Lookbook
    const winterLooks = [
      { img: '/assets/winter-look-1.webp', alt: 'Floral quilted coat with black faux-fur trim on a mannequin' },
      { img: '/assets/winter-look-2.webp', alt: 'Tan and black leather moto jacket on a mannequin' },
      { img: '/assets/winter-look-3.webp', alt: 'Plush brown faux-fur collar stole on a mannequin' },
      { img: '/assets/winter-look-4.webp', alt: 'Washed charcoal athletic zip-up hoodie on a mannequin' },
    ];

    const collections = {
      readyToWear: readyToWearProducts.map((p) => ({
        id: p.id || String((p as unknown as { _id: string })._id),
        img: p.images[0] || '',
        framing: getCoverFraming(p),
        name: p.name,
        price: formatPrice(p.price),
        rawPrice: p.price,
        to: `/product/${p.slug}`,
        category: p.category,
      })),
      handbags: handbagProducts.map((p) => ({
        id: p.id || String((p as unknown as { _id: string })._id),
        img: p.images[0] || '',
        framing: getCoverFraming(p),
        name: p.name,
        price: formatPrice(p.price),
        rawPrice: p.price,
        to: `/product/${p.slug}`,
        category: p.category,
      })),
      freshFinds: freshFindProducts
        .filter((product) => product.productType === 'Fresh Find')
        .map((p) => ({
          id: p.id || String((p as unknown as { _id: string })._id),
          img: p.images[0] || '',
          framing: getCoverFraming(p),
          name: p.name,
          price: formatPrice(p.price),
          rawPrice: p.price,
          to: `/product/${p.slug}`,
          productType: p.productType,
        })),
      curatedThrifted: curatedThriftedProducts
        .filter((product) => product.productType === 'Pre-Loved')
        .map((p) => ({
          id: p.id || String((p as unknown as { _id: string })._id),
          img: p.images[0] || '',
          framing: getCoverFraming(p),
          name: p.name,
          price: formatPrice(p.price),
          rawPrice: p.price,
          to: `/product/${p.slug}`,
          productType: p.productType,
        })),
      winter: winterLooks,
    };

    return {
      chestPicks,
      collections,
      rows: collections,
      categoryTiles,
      marqueePhrases: settings.marqueePhrases,
      announcement: settings.announcementText,
      announcementText: settings.announcementText,
      customDrop: settings.customDrop || {
        label: 'Curated Drop',
        to: '/thrifted-treasure',
        badge: 'Featured Drop',
        description: 'Special seasonal curation from our archive',
        enabled: true,
      },
      siteSettings: {
        storeAddress: settings.storeAddress,
        contactEmail: settings.contactEmail,
        contactPhone: settings.contactPhone,
        whatsappNumber: settings.isWhatsappVerified ? getConfiguredWhatsappNumber(settings.whatsappNumber) : '',
        contentVersion: settings.contentVersion,
      },
    };
  },
};
