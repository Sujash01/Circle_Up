export type HomepageRailId = 'readyToWear' | 'handbags';

export interface HomepageRailConfig {
  id: HomepageRailId;
  sectionId: 'ready-to-wear' | 'handbags';
  title: string;
  categories: readonly string[];
  /**
   * Optional subcategory or tag allowlist for rails that curate a specific
   * product type within a broader category (e.g., handbags within accessories).
   */
  subcategories?: readonly string[];
  tags?: readonly string[];
}

export const HOMEPAGE_RAILS: Record<HomepageRailId, HomepageRailConfig> = {
  readyToWear: {
    id: 'readyToWear',
    sectionId: 'ready-to-wear',
    title: 'Ready-To-Wear',
    categories: ['womens-one-piece', 'womens-upperwear'],
  },
  handbags: {
    id: 'handbags',
    sectionId: 'handbags',
    title: 'Handbags Collection',
    categories: ['accessories', 'handcrafted'],
    subcategories: ['Bags & Belts', 'Bags', 'Handbags', 'Slings'],
    tags: ['handbag', 'bag', 'sling', 'tote', 'satchel', 'crossbody'],
  },
};

export interface RailFilterableProduct {
  category?: string | null;
  categories?: readonly string[] | null;
  subcategory?: string | null;
  tags?: readonly string[] | null;
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Determines whether a product belongs to a configured homepage rail.
 * Enforces strict category identity (primary OR any secondary category) and,
 * when configured, requires a matching subcategory or tag so unrelated items
 * (e.g. ties in accessories or books in thrifted-treasure) are never included.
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

  const hasSubFilter = Boolean(rail.subcategories?.length || rail.tags?.length);
  if (!hasSubFilter) {
    return true;
  }

  const sub = product.subcategory ? normalizeToken(product.subcategory) : '';
  const matchesSubcategory = Boolean(
    sub && rail.subcategories?.some((allowed) => normalizeToken(allowed) === sub),
  );

  const productTags = Array.isArray(product.tags) ? product.tags.map(normalizeToken) : [];
  const matchesTag = Boolean(
    rail.tags?.some((allowed) => productTags.includes(normalizeToken(allowed))),
  );

  return matchesSubcategory || matchesTag;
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
