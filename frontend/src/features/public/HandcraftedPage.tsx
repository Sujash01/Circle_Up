import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ProductImageFrame } from '@/components/storefront/ProductImageFrame';
import { formatPrice } from '@circleup/shared';
import { productService, useCatalogVersion } from '@/services/productService';

export function HandcraftedPage() {
  const catalogVersion = useCatalogVersion();
  const handcraftedProducts = useMemo(
    () => {
      void catalogVersion;
      return productService.queryProducts({ category: 'handcrafted' });
    },
    [catalogVersion],
  );

  return (
    <div className="space-y-14">
      <header className="max-w-2xl space-y-3 border-b border-foreground/15 pb-8">
        <p className="text-[0.72rem] uppercase tracking-[0.22em] text-terracotta">
          Studio Craft &amp; Upcycled Textiles
        </p>
        <h1 className="font-display text-4xl sm:text-5xl text-cocoa">Handcrafted</h1>
        <p className="text-sm leading-relaxed text-foreground/80">
          Small-batch pieces pieced from salvaged denim, slow hand-crocheted cotton, and wooden
          block-printed reclaimed silk.
        </p>
      </header>

      {/* Maker-focused alternating editorial rows */}
      <div className="space-y-16">
        {handcraftedProducts.map((product, index) => {
          const reverse = index % 2 === 1;
          return (
            <article
              key={product.id}
              className="grid gap-8 lg:grid-cols-2 items-center pb-14 border-b border-foreground/10 last:border-b-0"
            >
              <Link
                to={`/product/${product.slug}`}
                className={reverse ? 'lg:order-2 block' : 'block'}
              >
                <ProductImageFrame
                  src={product.images[0]}
                  alt={product.name}
                  framing={product.imageDetails?.find((detail) => detail.url === product.images[0])}
                  ratio="4/4.3"
                  focus="top"
                  rounded="none"
                  imageClassName="hover:scale-[1.02] transition-transform duration-700"
                />
              </Link>

              <div className={reverse ? 'lg:order-1 lg:pr-8 space-y-4' : 'lg:pl-8 space-y-4'}>
                <p className="text-[0.72rem] uppercase tracking-[0.18em] text-terracotta">
                  {product.subcategory} · {product.condition}
                </p>
                <h2 className="font-display text-3xl text-cocoa">{product.name}</h2>
                <p className="text-sm leading-relaxed text-foreground/85">{product.description}</p>

                {product.makerNote && (
                  <blockquote className="border-l-2 border-primary pl-4 text-xs leading-relaxed text-steel italic">
                    Maker note: {product.makerNote}
                  </blockquote>
                )}

                <div className="pt-2 flex flex-wrap items-center gap-6">
                  <span className="text-xl font-bold text-primary tabular-nums">
                    {formatPrice(product.price)}
                  </span>
                  <span className="text-xs text-terracotta">
                    {product.stock > 0 ? `${product.stock} piece(s) ready` : 'Currently sold out'}
                  </span>
                </div>

                <div className="pt-2">
                  <Link
                    to={`/product/${product.slug}`}
                    className="inline-block bg-primary px-6 py-2.5 text-xs font-semibold uppercase tracking-widest text-primary-foreground hover:bg-forest-deep transition-colors"
                  >
                    View Craft Details
                  </Link>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

