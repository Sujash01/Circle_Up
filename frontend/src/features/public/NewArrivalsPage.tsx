import { useEffect, useState } from 'react';
import { EmptyState } from '@/components/storefront/EmptyState';
import { ProductCard } from '@/components/storefront/ProductCard';
import { productService, useCatalogVersion } from '@/services/productService';
import type { ProductCategorySlug } from '@/types/storefront';

export function NewArrivalsPage() {
  useCatalogVersion();
  const [selectedCategory, setSelectedCategory] = useState<ProductCategorySlug | 'all'>('all');
  const { drop, error } = productService.getActiveDrop();
  const products = productService.queryProducts({ newArrivalsOnly: true, category: selectedCategory });
  const categories = productService.getCategories().filter((category) =>
    drop?.products.some((product) => product.category === category.slug || product.categories?.includes(category.slug)),
  );

  useEffect(() => {
    void productService.refreshActiveDrop();
  }, []);

  useEffect(() => {
    setSelectedCategory('all');
  }, [drop?.id]);

  return (
    <div className="space-y-10">
      <header className="flex flex-col gap-6 border-b border-foreground/15 pb-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          {drop && <p className="text-xs font-semibold uppercase tracking-widest text-terracotta">New Arrivals</p>}
          <h1 className="mt-2 font-display text-4xl text-cocoa sm:text-5xl">{drop?.name ?? 'New Arrivals'}</h1>
          {drop?.description && <p className="mt-3 max-w-xl whitespace-pre-line text-sm text-foreground/80">{drop.description}</p>}
        </div>
        {drop?.coverImage && <img src={drop.coverImage} alt="" className="aspect-video w-full rounded-xl object-cover sm:w-64" />}
      </header>

      {categories.length > 1 && (
        <nav aria-label="Filter new arrivals by category" className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {[{ slug: 'all' as const, title: 'All Pieces' }, ...categories].map((category) => (
            <button
              key={category.slug}
              type="button"
              aria-pressed={selectedCategory === category.slug}
              className="border-b-2 border-transparent pb-1 text-cocoa aria-pressed:border-primary aria-pressed:font-semibold"
              onClick={() => setSelectedCategory(category.slug)}
            >
              {category.title}
            </button>
          ))}
        </nav>
      )}

      {error ? (
        <EmptyState title="New Arrivals could not be loaded" description="Please try again in a moment."
          actionLabel="Try again" onAction={() => void productService.refreshActiveDrop()} />
      ) : drop === undefined ? (
        <p role="status" className="text-sm text-terracotta">Loading New Arrivals…</p>
      ) : products.length === 0 ? (
        <EmptyState title={drop ? 'No pieces in this selection' : 'The next drop is coming'}
          description={drop ? 'Explore the rest of the drop.' : 'Check back for the next CircleUp release.'}
          actionLabel={selectedCategory === 'all' ? undefined : 'View all pieces'}
          onAction={() => setSelectedCategory('all')} />
      ) : (
        <div className="grid grid-cols-2 gap-x-5 gap-y-10 sm:grid-cols-3 lg:grid-cols-4">
          {products.map((product) => <ProductCard key={product.id} product={product} />)}
        </div>
      )}
    </div>
  );
}
