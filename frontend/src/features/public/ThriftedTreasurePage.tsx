import { useEffect, useMemo, useState } from 'react';
import { EmptyState } from '@/components/storefront/EmptyState';
import { ProductCard } from '@/components/storefront/ProductCard';
import { cn } from '@/lib/utils';
import {
  INVENTORY_CATEGORIES,
  THRIFTED_TREASURE_LEGACY_SUBCATEGORIES,
  THRIFTED_TREASURE_SUBCATEGORIES,
  extractCategoryCodeFromSerial,
} from '@circleup/shared';
import { productService, useCatalogVersion, type ProductSortOption } from '@/services/productService';

const NON_CLOTHING_TREASURE_SUBCATEGORIES = new Set(
  [...THRIFTED_TREASURE_SUBCATEGORIES, ...THRIFTED_TREASURE_LEGACY_SUBCATEGORIES].map((s) =>
    s.toLowerCase(),
  ),
);

export function ThriftedTreasurePage() {
  const catalogVersion = useCatalogVersion();
  const meta = productService.getCategoryMeta('thrifted-treasure')!;
  const [sort, setSort] = useState<ProductSortOption>('newest');
  const [selectedSubcategory, setSelectedSubcategory] = useState<string>('all');

  useEffect(() => {
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }, []);

  // Show only non-clothing Thrifted Treasure items (exclude tagged apparel from clothing rails)
  const allTreasures = useMemo(() => {
    void catalogVersion;
    const base = productService.getThriftedProducts({
      category: 'thrifted-treasure',
      sort,
    });
    return base.filter((p) => {
      const subLower = (p.subcategory || '').trim().toLowerCase();
      if (NON_CLOTHING_TREASURE_SUBCATEGORIES.has(subLower)) {
        return true;
      }
      const code = p.categoryCode || extractCategoryCodeFromSerial(p.serialNumber || '');
      const codeMeta = code ? INVENTORY_CATEGORIES[code] : undefined;
      if (codeMeta && codeMeta.department !== 'Special' && codeMeta.defaultCategorySlug !== 'thrifted-treasure') {
        return false;
      }
      return true;
    });
  }, [sort, catalogVersion]);

  const subcategories = useMemo(() => {
    const preset = meta.subcategories || [];
    const seen = new Set<string>();
    const merged: string[] = [];
    const pushUnique = (label: string) => {
      const trimmed = label.trim();
      if (!trimmed) return;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(trimmed);
    };
    for (const p of preset) pushUnique(p);
    for (const item of allTreasures) {
      if (item.category === 'thrifted-treasure' && item.subcategory?.trim()) {
        pushUnique(item.subcategory);
      }
    }
    return merged;
  }, [allTreasures, meta.subcategories]);

  const treasures = useMemo(() => {
    if (selectedSubcategory === 'all') return allTreasures;
    const target = selectedSubcategory.toLowerCase();
    return allTreasures.filter(
      (p) => (p.subcategory || '').trim().toLowerCase() === target,
    );
  }, [allTreasures, selectedSubcategory]);

  return (
    <div className="space-y-8 max-w-7xl mx-auto">
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-foreground/15 pb-6">
        <div>
          <p className="text-[0.72rem] font-semibold uppercase tracking-[0.22em] text-terracotta">
            Small Finds &amp; One-Offs
          </p>
          <h1 className="mt-1 font-display text-3xl sm:text-4xl md:text-5xl text-cocoa tracking-tight">
            {meta.title}
          </h1>
          <p className="mt-2 max-w-2xl text-sm sm:text-base leading-relaxed text-foreground/80">
            {meta.subtitle} Each piece is tucked away from estate trunks, archival rails, and studio curations.
          </p>
        </div>

        <div className="flex items-center gap-3 self-start sm:self-end">
          <span className="text-xs text-terracotta uppercase tracking-wider font-medium">
            {treasures.length} pieces
          </span>
          <select
            aria-label="Sort thrifted treasures"
            value={sort}
            onChange={(e) => setSort(e.target.value as ProductSortOption)}
            className="rounded-full border border-foreground/20 bg-card/60 px-3 py-1 text-xs sm:text-sm font-medium text-cocoa focus:border-primary focus:outline-none cursor-pointer"
          >
            <option value="newest">Newest First</option>
            <option value="price-asc">Price: Low to High</option>
            <option value="price-desc">Price: High to Low</option>
          </select>
        </div>
      </header>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter Thrifted Treasure by type">
        <button
          type="button"
          onClick={() => setSelectedSubcategory('all')}
          className={cn(
            'rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer',
            selectedSubcategory === 'all'
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-foreground/20 bg-card/50 text-cocoa hover:border-primary/50',
          )}
        >
          All Treasures
        </button>
        {subcategories.map((sub) => (
          <button
            key={sub}
            type="button"
            onClick={() => setSelectedSubcategory(sub)}
            className={cn(
              'rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer',
              selectedSubcategory === sub
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-foreground/20 bg-card/50 text-cocoa hover:border-primary/50',
            )}
          >
            {sub}
          </button>
        ))}
      </div>

      {treasures.length === 0 ? (
        <EmptyState
          title="No treasures found"
          description="Check back soon as we archive new unique finds weekly."
          actionLabel="Browse New Arrivals"
          actionTo="/new-arrivals"
        />
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-4 sm:gap-x-6 gap-y-8 sm:gap-y-12">
          {treasures.map((product) => (
            <ProductCard key={product.id} product={product} aspectClass="aspect-square" imageShape="rect" />
          ))}
        </div>
      )}
    </div>
  );
}
