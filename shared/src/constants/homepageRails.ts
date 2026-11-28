export type HomepageRailId = 'readyToWear' | 'handbags';

export interface HomepageRailConfig {
  id: HomepageRailId;
  sectionId: 'ready-to-wear' | 'handbags';
  title: string;
  categories: readonly string[];
  /**
   * Optional subcategory, tag, or inventory code tokens for rails that curate
   * a specific product type within a broader category (e.g. handbags within accessories).
   */
  subcategories?: readonly string[];
  tags?: readonly string[];
  categoryCodes?: readonly string[];
  emptyTitle: string;
  emptyDescription: string;
}

export const HOMEPAGE_RAILS: Record<HomepageRailId, HomepageRailConfig> = {
  readyToWear: {
    id: 'readyToWear',
    sectionId: 'ready-to-wear',
    title: 'Ready-To-Wear',
    categories: ['womens-one-piece', 'womens-upperwear'],
    emptyTitle: 'Ready-To-Wear is being restocked',
    emptyDescription:
      'Our curators are steaming and measuring new co-ords, dresses and everyday tops. Check back soon or explore our full catalog!',
  },
  handbags: {
    id: 'handbags',
    sectionId: 'handbags',
    title: 'Handbags Collection',
    categories: ['accessories', 'handcrafted'],
    subcategories: ['Bags & Belts', 'Bags and belts', 'Bags', 'Handbags', 'Slings'],
    tags: ['handbag', 'bag', 'sling', 'tote', 'satchel', 'crossbody'],
    categoryCodes: ['BB'],
    emptyTitle: 'Handbags are being restocked',
    emptyDescription:
      'Our curators are sourcing and restoring structured satchels, slings and handhelds. Check back soon or browse our accessories rail!',
  },
};

export interface RailFilterableProduct {
  category?: string | null;
  categories?: readonly string[] | null;
  subcategory?: string | null;
  tags?: readonly string[] | null;
  categoryCode?: string | null;
  serialNumber?: string | null;
  name?: string | null;
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase();
}

const HANDBAG_KEYWORDS = ['handbag', 'bag', 'sling', 'satchel', 'tote', 'clutch', 'purse', 'wristlet'];
const NON_HANDBAG_ACCESSORY_KEYWORDS = [
  'belt',
  'buckle',
  'scarf',
  'scarves',
  'tie',
  'cap',
  'hat',
  'beanie',
  'sock',
  'sunglass',
  'eyewear',
  'watch',
  'glove',
  'umbrella',
  'keychain',
  'wallet',
];

function containsKeyword(value: string, keywords: readonly string[]): boolean {
  const normalized = normalizeToken(value);
  if (!normalized) return false;
  return keywords.some((kw) => new RegExp(`\\b${kw}s?\\b`, 'i').test(normalized));
}

function containsBagKeyword(value: string): boolean {
  return containsKeyword(value, HANDBAG_KEYWORDS);
}

function containsNonHandbagKeyword(value: string): boolean {
  return containsKeyword(value, NON_HANDBAG_ACCESSORY_KEYWORDS);
}

/**
 * Determines whether a product belongs to a configured homepage rail.
 * Enforces strict category identity (primary OR any secondary category) and,
 * when configured, requires a matching subcategory, inventory code, tag, or
 * bag keyword so unrelated items (e.g. ties in accessories or books in
 * thrifted-treasure) are never included.
 */
export function productMatchesHomepageRail(
  product: RailFilterableProduct,
  railId: HomepageRailId,
): boolean {
  const rail = HOMEPAGE_RAILS[railId];
  const productCategories = new Set<string>();
  if (product.category) {
    productCategories.add(normalizeToken(product.category));
  }
  if (Array.isArray(product.categories)) {
    for (const cat of product.categories) {
      if (cat) productCategories.add(normalizeToken(cat));
    }
  }

  const matchesCategory = rail.categories.some((c) => productCategories.has(normalizeToken(c)));
  if (!matchesCategory) {
    return false;
  }

  const hasSubFilter = Boolean(
    rail.subcategories?.length || rail.tags?.length || rail.categoryCodes?.length,
  );
  if (!hasSubFilter) {
    return true;
  }

  const code = product.categoryCode ? product.categoryCode.trim().toUpperCase() : '';
  const serial = product.serialNumber ? product.serialNumber.trim().toUpperCase() : '';
  const matchesCode = Boolean(
    rail.categoryCodes?.some(
      (allowed) => code === allowed || serial.startsWith(`${allowed}-`),
    ),
  );

  const sub = product.subcategory ? normalizeToken(product.subcategory) : '';
  const matchesSubcategory = Boolean(
    sub &&
      (rail.subcategories?.some((allowed) => normalizeToken(allowed) === sub) ||
        (railId === 'handbags' && containsBagKeyword(sub))),
  );

  const productTags = Array.isArray(product.tags) ? product.tags.map(normalizeToken) : [];
  const matchesTag = Boolean(
    rail.tags?.some((allowed) => productTags.includes(normalizeToken(allowed))),
  );

  const matchesNameWhenUncategorizedSub = Boolean(
    railId === 'handbags' &&
      (!sub || sub === 'other') &&
      product.name &&
      containsBagKeyword(product.name),
  );

  if (railId === 'handbags') {
    const hasExplicitBagSignal =
      (product.name ? containsBagKeyword(product.name) : false) ||
      productTags.some((tag) => containsBagKeyword(tag));
    const hasNonHandbagAccessorySignal =
      (product.name ? containsNonHandbagKeyword(product.name) : false) ||
      (sub &&
        sub !== 'bags & belts' &&
        sub !== 'bags and belts' &&
        containsNonHandbagKeyword(sub));

    if (hasNonHandbagAccessorySignal && !hasExplicitBagSignal) {
      return false;
    }
  }

  return matchesCode || matchesSubcategory || matchesTag || matchesNameWhenUncategorizedSub;
}

/**
 * Validates that every configured homepage rail references real category slugs.
 * Fails loudly in development/test if a rail is misconfigured.
 */
export function validateHomepageRailConfigs(validCategorySlugs: ReadonlySet<string>): void {
  for (const rail of Object.values(HOMEPAGE_RAILS)) {
    if (rail.categories.length === 0) {
      throw new Error(`Homepage rail "${rail.id}" must configure at least one category.`);
    }
    for (const slug of rail.categories) {
      if (!validCategorySlugs.has(slug)) {
        throw new Error(`Homepage rail "${rail.id}" references unknown category slug "${slug}".`);
      }
    }
  }
}
