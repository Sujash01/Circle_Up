import { Heart, Minus, Plus, Ruler, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Product, ProductVariant } from '@/types/storefront';
import { Link, useParams } from 'react-router-dom';
import { EmptyState } from '@/components/storefront/EmptyState';
import { FullImageViewerModal } from '@/components/storefront/FullImageViewerModal';
import { ProductCard } from '@/components/storefront/ProductCard';
import { ProductImageFrame } from '@/components/storefront/ProductImageFrame';
import { SizeGuideModal } from '@/components/storefront/SizeGuideModal';
import { useStore } from '@/context/StoreContext';
import { cn } from '@/lib/utils';
import { formatPrice } from '@circleup/shared';
import { cartService } from '@/services/cartService';
import { mapRawProductToStorefront, productService, useCatalogVersion } from '@/services/productService';
import { storefrontApi } from '@/services/storefrontApi';
import { useStorefrontSettings } from '@/services/storefrontSettingsService';
import {
  buildMeasurementDisplaySections,
  cleanOptionalSizeLabel,
  formatDisplaySerial,
  getCustomerStockIndicator,
  getCustomerVisibleProductTags,
  INVENTORY_STATUSES,
  type InventoryStatusCode,
  extractCategoryCodeFromSerial,
  extractMeasurementsFromSizeString,
  isBrandNewProduct,
  normalizeExplicitSizeList,
  resolveMeasurementConfig,
  sanitizeMeasurementsData,
} from '@circleup/shared';

function WhatsAppIcon({ className = 'size-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
    </svg>
  );
}

export function ProductDetailPage() {
  const { whatsappNumber } = useStorefrontSettings();
  const { slug = '' } = useParams();
  const catalogVersion = useCatalogVersion();
  const [asyncProduct, setAsyncProduct] = useState<Product | null>(null);
  const [isFetchingProduct, setIsFetchingProduct] = useState(false);
  const [fetchError, setFetchError] = useState(false);
  const [fetchAttempt, setFetchAttempt] = useState(0);
  const [isImageViewerOpen, setIsImageViewerOpen] = useState(false);

  const memoryProduct = useMemo(() => {
    void catalogVersion;
    return productService.getProductBySlug(slug);
  }, [slug, catalogVersion]);

  const product: Product | undefined = memoryProduct || (asyncProduct ?? undefined);
  const { addToCart, isWishlisted, toggleWishlist } = useStore();

  useEffect(() => {
    if (!slug) return;
    if (memoryProduct) {
      setFetchError(false);
      return;
    }

    let active = true;
    const ac = new AbortController();
    setAsyncProduct(null);
    setIsFetchingProduct(true);
    setFetchError(false);
    storefrontApi
      .getProductBySlug(slug, ac.signal)
      .then((p) => {
        if (active && p) {
          setAsyncProduct(mapRawProductToStorefront(p as unknown as Record<string, unknown>));
        }
      })
      .catch((err: unknown) => {
        if (!active || ac.signal.aborted) return;
        const status = (err as { response?: { status?: number }; status?: number })?.response?.status
          ?? (err as { status?: number })?.status;
        if (status !== 404) {
          console.error('Failed to load product details:', err);
          setFetchError(true);
        }
      })
      .finally(() => {
        if (active) setIsFetchingProduct(false);
      });

    return () => {
      active = false;
      ac.abort();
    };
  }, [slug, memoryProduct, fetchAttempt]);

  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [isGalleryZoomed, setIsGalleryZoomed] = useState(false);
  const [selectedVariantId, setSelectedVariantId] = useState<string>('');
  const [quantity, setQuantity] = useState(1);
  const [validationError, setValidationError] = useState<string>('');
  const [addedFeedback, setAddedFeedback] = useState(false);
  const [isSizeGuideOpen, setIsSizeGuideOpen] = useState(false);

  const catCode =
    product?.categoryCode ||
    (product?.serialNumber ? extractCategoryCodeFromSerial(product.serialNumber) : undefined);

  const rawStatus = (product?.status || '').toUpperCase() as InventoryStatusCode;
  const invStatus =
    INVENTORY_STATUSES[rawStatus] ||
    ((product?.stock ?? 0) <= 0 ? INVENTORY_STATUSES.SOLD : INVENTORY_STATUSES.AVAILABLE);

  const isPurchasable = Boolean(product && invStatus.isPurchasable && product.stock > 0);

  const extractedMeasurements = useMemo(() => {
    if (product?.sizeCategory === 'none') return undefined;
    if (typeof product?.measurements === 'string' && product.measurements.trim().length > 0 && product.measurements.trim() !== '-') {
      return product.measurements.trim();
    }
    if (product?.measurements && typeof product.measurements === 'object') {
      const formatted = Object.entries(product.measurements as Record<string, unknown>)
        .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
        .map(([key, val]) => `${key}: ${String(val).trim()}`)
        .join(' · ');
      if (formatted) return formatted;
    }
    if (product?.measurementsData && typeof product.measurementsData === 'object') {
      const formatted = Object.entries(product.measurementsData)
        .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
        .map(([key, val]) => `${key}: ${val.trim()}`)
        .join(' · ');
      if (formatted) return formatted;
    }
    if (product?.sizes && product.sizes.length > 0) {
      for (const sz of product.sizes) {
        const extracted = extractMeasurementsFromSizeString(sz);
        if (extracted) return extracted;
      }
    }
    return undefined;
  }, [product]);

  const availableVariants: ProductVariant[] = useMemo(() => {
    if (product && Array.isArray(product.variants) && product.variants.length > 0) {
      return product.variants.filter((v) => v && cleanOptionalSizeLabel(v.size || v.label) !== null);
    }
    const cleanSizes = product ? normalizeExplicitSizeList(product.sizes) : [];
    const stock = product?.stock ?? 0;
    return cleanSizes.map((sz, idx) => ({
      id: `${product?.serialNumber || product?.id || 'var'}-${idx}-${sz.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      label: sz,
      size: sz,
      stock: Math.floor(stock / cleanSizes.length) + (idx < stock % cleanSizes.length ? 1 : 0),
    }));
  }, [product]);

  useEffect(() => {
    setActiveImageIdx(0);
    setQuantity(1);
    setValidationError('');
    setAddedFeedback(false);
    const firstAvailable = availableVariants.find((v) => v.stock > 0);
    if (availableVariants.length === 1 && firstAvailable) {
      setSelectedVariantId(firstAvailable.id);
    } else {
      setSelectedVariantId('');
    }
  }, [slug, availableVariants]);

  useEffect(() => {
    if (product) {
      document.title = `${product.name} — CircleUp`;
      const descMeta = document.querySelector('meta[name="description"]');
      if (descMeta) {
        descMeta.setAttribute(
          'content',
          product.description || `Buy ${product.name} on CircleUp.`,
        );
      }
    }
  }, [product]);

  const productJsonLd = useMemo(() => {
    if (!product) return null;
    const priceInRupees = (product.price / 100).toFixed(2);
    const imageUrl = product.images?.[0]
      ? product.images[0].startsWith('http')
        ? product.images[0]
        : `https://circleuponline.com${product.images[0]}`
      : 'https://circleuponline.com/og-circleup.png';

    return {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: product.name,
      description: product.description || `${product.name} from CircleUp curated catalog.`,
      image: product.images?.map((img) =>
        img.startsWith('http') ? img : `https://circleuponline.com${img}`
      ) || [imageUrl],
      sku: formatDisplaySerial(product.serialNumber, product.id),
      brand: {
        '@type': 'Brand',
        name: 'CircleUp',
      },
      offers: {
        '@type': 'Offer',
        price: priceInRupees,
        priceCurrency: 'INR',
        availability: isPurchasable ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        url: `https://circleuponline.com/product/${product.slug}`,
        itemCondition:
          product.condition === 'Brand New' ||
          product.condition === 'New With Tags' ||
          product.condition === 'New Without Tags' ||
          product.productType === 'Fresh Find'
            ? 'https://schema.org/NewCondition'
            : 'https://schema.org/UsedCondition',
      },
    };
  }, [product, isPurchasable]);
  const serializedProductJsonLd = productJsonLd
    ? JSON.stringify(productJsonLd).replace(/[<>&]/g, (character) => ({
        '<': '\\u003c',
        '>': '\\u003e',
        '&': '\\u0026',
      })[character]!)
    : null;

  const selectedVariant = availableVariants.find((v) => v.id === selectedVariantId);
  const measurementConfig = resolveMeasurementConfig({
    sizeCategory: product?.sizeCategory,
    categoryCode: catCode,
    categorySlug: product?.category,
    subcategory: product?.subcategory,
  });
  const activeMeasurementsData = useMemo(() => {
    if (!product || product.sizeCategory === 'none') return undefined;
    const base = sanitizeMeasurementsData(product.measurementsData);
    const variantMeas = sanitizeMeasurementsData(selectedVariant?.measurements);
    const merged = { ...base, ...variantMeas };
    return Object.keys(merged).length > 0 ? merged : undefined;
  }, [product, selectedVariant?.measurements]);
  const measurementSections = useMemo(() => {
    if (!product || product.sizeCategory === 'none') return [];
    const fallbackText =
      typeof product.measurements === 'string' ? product.measurements : extractedMeasurements;
    return buildMeasurementDisplaySections(activeMeasurementsData, measurementConfig, fallbackText);
  }, [product, activeMeasurementsData, measurementConfig, extractedMeasurements]);
  const measurementSummaryLine = useMemo(() => {
    if (!product || product.sizeCategory === 'none') return undefined;
    if (activeMeasurementsData && Object.keys(activeMeasurementsData).length > 0) {
      return Object.entries(activeMeasurementsData)
        .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
        .map(([key, val]) => `${key}: ${val.trim()}`)
        .join(' · ');
    }
    return extractedMeasurements;
  }, [product, activeMeasurementsData, extractedMeasurements]);

  if (!product) {
    if (isFetchingProduct) {
      return (
        <div className="max-w-7xl mx-auto px-4 py-12 animate-pulse space-y-8">
          <div className="h-6 w-32 bg-foreground/10 rounded-full" />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            <div className="aspect-[4/5] bg-foreground/10 rounded-3xl" />
            <div className="space-y-4">
              <div className="h-8 w-3/4 bg-foreground/10 rounded-xl" />
              <div className="h-6 w-1/4 bg-foreground/10 rounded-xl" />
              <div className="h-24 w-full bg-foreground/10 rounded-2xl" />
            </div>
          </div>
        </div>
      );
    }
    if (fetchError) {
      return (
        <div
          role="alert"
          className="max-w-lg mx-auto my-12 rounded-2xl border-2 border-foreground/20 bg-card p-8 text-center space-y-4 shadow-sm"
        >
          <p className="text-xs font-bold uppercase tracking-widest text-terracotta">CircleUp</p>
          <h1 className="font-display text-2xl text-forest-deep">Something went wrong</h1>
          <p className="text-sm text-foreground/75">
            We couldn&apos;t load this piece right now. Please try again.
          </p>
          <div className="pt-2 flex justify-center gap-3">
            <button
              type="button"
              onClick={() => setFetchAttempt((n) => n + 1)}
              className="rounded-full bg-forest-deep px-5 py-2 text-xs font-bold text-white hover:bg-forest transition-colors"
            >
              Try Again
            </button>
            <Link
              to="/"
              className="rounded-full border border-forest/30 px-5 py-2 text-xs font-bold text-forest hover:bg-forest/5 transition-colors"
            >
              Go Home
            </Link>
          </div>
        </div>
      );
    }
    return (
      <EmptyState
        title="This piece could not be found"
        description="It may have moved or the URL slug is mistyped. Explore freshly curated pieces instead."
        actionLabel="Browse New Arrivals"
        actionTo="/new-arrivals"
      />
    );
  }

  const activeImage = product.images[activeImageIdx] ?? product.images[0];
  const activeImageDetails = product.imageDetails?.find((detail) => detail.url === activeImage);
  const activePrice = selectedVariant?.priceOverride ?? product.price;
  const maxStock = selectedVariant ? selectedVariant.stock : product.stock;
  const stockIndicator = getCustomerStockIndicator({
    stock: maxStock,
    status: product.status,
    productType: product.productType,
    condition: product.condition,
  });
  const visibleTags = getCustomerVisibleProductTags({
    tags: product.tags,
    serialNumber: product.serialNumber,
    categoryCode: catCode,
  });
  const saved = isWishlisted(product.id);
  const related = productService.getRelatedProducts(product, 4);

  const selectedSizeForEnquiry = selectedVariant?.size || product.sizes[0] || '';
  const whatsappEnquiryUrl = cartService.buildProductWhatsAppUrl(
    product,
    selectedVariant?.label,
    whatsappNumber,
    { size: selectedSizeForEnquiry, quantity, unitPrice: activePrice },
  );

  const handleAddToBag = () => {
    if (!isPurchasable) {
      setValidationError(`This piece is marked as ${invStatus.badgeText} and is not available for standard purchase.`);
      return;
    }
    if (availableVariants.length > 0 && !selectedVariant) {
      setValidationError('Please select an available size or option before adding to bag.');
      return;
    }
    const targetVariant: ProductVariant = selectedVariant ?? {
      id: `${product.id}-default`,
      label: 'Standard',
      size: '',
      stock: product.stock,
      priceOverride: product.price,
    };
    if (targetVariant.stock <= 0) {
      setValidationError('This size/option is currently out of stock.');
      return;
    }

    setValidationError('');
    const result = addToCart(product, targetVariant, quantity);
    if (!result.ok && result.error) {
      setValidationError(result.error);
      return;
    }
    setAddedFeedback(true);
  };

  return (
    <div className="space-y-16">
      {serializedProductJsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializedProductJsonLd }}
        />
      )}
      {/* Breadcrumb navigation */}
      <nav aria-label="Breadcrumb" className="text-xs text-terracotta flex flex-wrap items-center gap-2">
        <Link to="/" className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center hover:text-primary">
          Home
        </Link>
        <span>/</span>
        <Link to={`/${product.category}`} className="inline-flex min-h-[44px] items-center hover:text-primary">
          {product.categoryLabel}
        </Link>
        <span>/</span>
        <span className="text-cocoa font-medium">{product.name}</span>
      </nav>

      {/* Main image-led split */}
      <section className="grid gap-10 lg:grid-cols-[1.08fr_0.92fr] items-start">
        {/* Image gallery */}
        <div className="space-y-4">
          {(() => {
            const isThriftedTreasure = product.category === 'thrifted-treasure';
            return (
              <>
                <ProductImageFrame
                  src={activeImage}
                  alt={`${product.name} view ${activeImageIdx + 1}`}
                  ratio={isThriftedTreasure ? 'square' : '4/5'}
                  framing={activeImageDetails}
                  focus={isThriftedTreasure ? 'center' : 'top'}
                  rounded="2xl"
                  priority
                  className="border border-foreground/15 shadow-xs"
                  imageClassName={cn(
                    'transition-transform duration-300 ease-out',
                    isThriftedTreasure && isGalleryZoomed && 'scale-125 object-[50%_62%]',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setIsImageViewerOpen(true)}
                    aria-label={`Open full-size view of ${product.name}`}
                    className="absolute inset-0 z-[5] cursor-zoom-in bg-transparent"
                  />
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      setIsImageViewerOpen(true);
                    }}
                    aria-label="View full-size product image"
                    className="absolute bottom-3 left-3 z-10 inline-flex min-h-10 items-center gap-1.5 rounded-full border border-foreground/15 bg-card/90 px-3 py-2 text-xs font-semibold text-cocoa shadow-xs backdrop-blur-xs transition hover:bg-card"
                  >
                    <ZoomIn className="size-4" />
                    <span>View full image</span>
                  </button>
                  {isThriftedTreasure && (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setIsGalleryZoomed((z) => !z);
                      }}
                      aria-label={isGalleryZoomed ? 'Reset image zoom' : 'Zoom in on product'}
                      aria-pressed={isGalleryZoomed}
                      className="absolute bottom-3 right-3 z-10 inline-flex items-center gap-1 rounded-full border border-foreground/15 bg-card/90 px-2.5 py-1.5 text-[0.7rem] font-semibold text-cocoa shadow-xs backdrop-blur-xs transition hover:bg-card"
                    >
                      {isGalleryZoomed ? <ZoomOut className="size-3.5" /> : <ZoomIn className="size-3.5" />}
                      <span>{isGalleryZoomed ? '1×' : 'Zoom'}</span>
                    </button>
                  )}
                </ProductImageFrame>

                {product.images.length > 1 && (
                  <div className="flex gap-3 overflow-x-auto pb-1">
                    {product.images.map((imgSrc, idx) => (
                      <button
                        key={`${product.id}-thumb-${idx}`}
                        type="button"
                        onClick={() => setActiveImageIdx(idx)}
                        aria-label={`View image ${idx + 1}`}
                        className={cn(
                          'w-20 shrink-0 overflow-hidden rounded-xl border bg-tile transition-all',
                          activeImageIdx === idx
                            ? 'border-2 border-primary opacity-100 shadow-xs'
                            : 'border-foreground/15 opacity-70 hover:opacity-100',
                        )}
                      >
                        <ProductImageFrame
                          src={imgSrc}
                          alt=""
                          ratio={isThriftedTreasure ? 'square' : '4/5'}
                          framing={product.imageDetails?.find((detail) => detail.url === imgSrc)}
                          focus={isThriftedTreasure ? 'center' : 'top'}
                          rounded="lg"
                        />
                      </button>
                    ))}
                  </div>
                )}
              </>
            );
          })()}
        </div>

        {/* Product storytelling & controls */}
        <div className="lg:pl-4 space-y-6">
          <div className="space-y-2 border-b border-foreground/15 pb-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <p className="text-[0.72rem] font-semibold uppercase tracking-[0.2em] text-terracotta">
                  {product.categoryLabel}{product.subcategory ? ` · ${product.subcategory}` : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isBrandNewProduct(product) ? (
                  <span aria-label="Brand New product" className="rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[0.7rem] font-semibold tracking-wide text-primary">
                    Brand New
                  </span>
                ) : (
                  <span className="rounded-full border border-foreground/20 bg-card px-2.5 py-0.5 text-[0.7rem] font-semibold tracking-wide text-cocoa">
                    {product.productType || 'Pre-Loved'}
                  </span>
                )}
                {product.badge && (
                  <span className="rounded-full border border-[#8b5a3e]/30 bg-[#f0ebd9] px-2.5 py-0.5 text-[0.7rem] font-semibold tracking-wide text-[#8b5a3e]">
                    {product.badge}
                  </span>
                )}
                <span
                  style={{
                    backgroundColor: invStatus.bgColor,
                    color: invStatus.textColor,
                    borderColor: invStatus.borderColor,
                  }}
                  className="font-medium text-[0.7rem] px-2.5 py-0.5 border shadow-2xs uppercase tracking-wider rounded-full"
                >
                  {invStatus.badgeText}
                </span>
              </div>
            </div>

            <h1 className="font-display text-3xl sm:text-4xl text-cocoa leading-tight">
              {product.name}
            </h1>

            {visibleTags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1" aria-label="Product tags">
                {visibleTags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full border border-foreground/15 bg-card/70 px-2.5 py-0.5 text-[0.68rem] font-medium text-cocoa/80"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            )}

            <div className="pt-2 flex flex-wrap items-center gap-4">
              <span className="text-2xl font-bold text-destructive tabular-nums">
                {formatPrice(activePrice)}
              </span>
              {product.originalPrice && product.originalPrice > activePrice && (
                <span className="text-sm text-muted-foreground line-through tabular-nums">
                  {formatPrice(product.originalPrice)}
                </span>
              )}
              <span
                role="status"
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold',
                  stockIndicator.tone === 'green' && 'border-emerald-300 bg-emerald-50 text-emerald-800',
                  stockIndicator.tone === 'amber' && 'border-amber-300 bg-amber-50 text-amber-800',
                  stockIndicator.tone === 'red' && 'border-red-300 bg-red-50 text-red-700',
                  stockIndicator.tone === 'neutral' && 'border-stone-300 bg-stone-100 text-stone-700',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-1.5 rounded-full',
                    stockIndicator.tone === 'green' && 'bg-emerald-600',
                    stockIndicator.tone === 'amber' && 'bg-amber-600',
                    stockIndicator.tone === 'red' && 'bg-red-600',
                    stockIndicator.tone === 'neutral' && 'bg-stone-500',
                  )}
                />
                {stockIndicator.label}
              </span>
            </div>
          </div>

          <p className="text-sm leading-relaxed text-foreground/85">{product.description}</p>

          <dl className="grid grid-cols-2 gap-y-2 text-xs border-y border-foreground/15 py-4">
            <dt className="uppercase tracking-wider text-terracotta">Availability</dt>
            <dd className="font-medium text-cocoa">{stockIndicator.label}</dd>

            <dt className="uppercase tracking-wider text-terracotta">Condition</dt>
            <dd className="font-medium text-cocoa">
              {product.condition}
              {product.condition === 'Minor Defects' && (
                <span className="ml-1.5 text-xs font-normal text-foreground/70">(Minor imperfections)</span>
              )}
            </dd>

            {measurementSummaryLine && (
              <>
                <dt className="uppercase tracking-wider text-terracotta">Measurements</dt>
                <dd className="font-medium text-cocoa">{measurementSummaryLine}</dd>
              </>
            )}

            <dt className="uppercase tracking-wider text-terracotta">Curation</dt>
            <dd className="font-medium text-cocoa">{product.productType}</dd>
          </dl>

          {measurementSections.length > 0 && (
            <section
              aria-label="Actual Garment Measurements"
              className="rounded-xl border border-foreground/15 bg-card/60 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-bold uppercase tracking-wider text-cocoa flex items-center gap-1.5">
                  <Ruler className="size-3.5 text-terracotta" />
                  <span>
                    Actual {measurementConfig?.id === 'footwear' ? 'Footwear' : 'Garment'} Measurements
                    {selectedVariant ? ` (${selectedVariant.label})` : ''}
                  </span>
                </h2>
                <span className="text-[0.68rem] text-terracotta">Measured directly on this piece</span>
              </div>
              <div className="space-y-3">
                {measurementSections.map((section) => (
                  <div key={section.id} className="space-y-1.5">
                    {section.title && (
                      <p className="text-[0.68rem] font-bold uppercase tracking-wider text-terracotta">
                        {section.title}
                      </p>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {section.entries.map((entry) => (
                        <div
                          key={entry.key}
                          className="rounded-lg border border-foreground/10 bg-background/80 px-2.5 py-2 flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="text-foreground/75">{entry.label}</span>
                          <span className="font-mono font-semibold text-cocoa">{entry.formattedValue}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Special Barter or Rental Notification */}
          {invStatus.code === 'EXCHANGE_BARTER' && (
            <div className="rounded-xl border border-[#9ec5fe] bg-[#cfe2ff]/40 p-3.5 text-xs text-[#084298] space-y-1">
              <span className="font-bold uppercase tracking-wider block">Circular Barter &amp; Wardrobe Swap</span>
              <p>This item is open for direct wardrobe barter or circular exchange. Send photos and measurements of your trade piece via WhatsApp!</p>
            </div>
          )}

          {invStatus.code === 'RENT' && (
            <div className="rounded-xl border border-[#e8a7d5] bg-[#f8d7da]/40 p-3.5 text-xs text-[#6f195d] space-y-1">
              <span className="font-bold uppercase tracking-wider block">CircleUp Rental Archive</span>
              <p>Submit a booking request from the rental listing or contact us on WhatsApp with questions. Requests are subject to availability and confirmation, with in-store pickup and return.</p>
            </div>
          )}

          {product.makerNote && (
            <p className="border-l-2 border-primary pl-4 text-xs italic text-steel">
              {product.makerNote}
            </p>
          )}

          {/* Size / Variant selector + General Size Guide Trigger */}
          {(availableVariants.length > 0 || (
            product.sizeCategory !== 'none' &&
            measurementConfig?.id !== 'item-dimensions' &&
            !(product.category === 'thrifted-treasure' && !product.sizeCategory)
          )) && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs flex-wrap gap-2">
                {availableVariants.length > 0 ? (
                  <span className="font-semibold uppercase tracking-wider text-cocoa">
                    Select Size / Option
                  </span>
                ) : (
                  <span />
                )}

                {product.sizeCategory !== 'none' &&
                  measurementConfig?.id !== 'item-dimensions' &&
                  !(product.category === 'thrifted-treasure' && !product.sizeCategory) && (
                  <button
                    type="button"
                    onClick={() => setIsSizeGuideOpen(true)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:text-forest-deep underline underline-offset-4 transition-colors"
                  >
                    <Ruler className="size-3.5" />
                    <span>View General Size Guide</span>
                  </button>
                )}
              </div>

              {availableVariants.length > 0 && (
                <div className="flex flex-wrap gap-2.5">
                  {availableVariants.map((variant) => {
                    const isSelected = variant.id === selectedVariantId;
                    const soldOut = variant.stock <= 0;
                    return (
                      <button
                        key={variant.id}
                        type="button"
                        disabled={soldOut}
                        onClick={() => {
                          setSelectedVariantId(variant.id);
                          setQuantity(1);
                          setValidationError('');
                          setAddedFeedback(false);
                        }}
                        className={cn(
                          'organic-control px-4 py-2 text-xs font-medium border transition-colors',
                          soldOut && 'opacity-40 line-through cursor-not-allowed border-foreground/20',
                          !soldOut &&
                          isSelected &&
                          'bg-primary text-primary-foreground border-primary',
                          !soldOut &&
                          !isSelected &&
                          'border-foreground/30 text-cocoa hover:border-primary',
                        )}
                      >
                        {variant.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Quantity selector */}
          <div className="flex items-center gap-6">
            <span className="text-xs font-semibold uppercase tracking-wider text-cocoa">
              Quantity
            </span>
            <div className="organic-control inline-flex items-center border border-foreground/30">
              <button
                type="button"
                aria-label="Decrease quantity"
                disabled={quantity <= 1}
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                className="min-h-[44px] min-w-[44px] p-2 text-cocoa disabled:opacity-35 hover:text-primary"
              >
                <Minus className="size-3.5" />
              </button>
              <span className="px-4 text-sm font-medium tabular-nums">{quantity}</span>
              <button
                type="button"
                aria-label="Increase quantity"
                disabled={(availableVariants.length > 0 && !selectedVariant) || quantity >= maxStock}
                onClick={() => setQuantity((q) => Math.min(maxStock, q + 1))}
                className="min-h-[44px] min-w-[44px] p-2 text-cocoa disabled:opacity-35 hover:text-primary"
              >
                <Plus className="size-3.5" />
              </button>
            </div>
          </div>

          {validationError && (
            <p role="alert" className="text-xs font-medium text-destructive">
              {validationError}
            </p>
          )}

          {/* Action buttons - 2 clean options: Enquire on WhatsApp (WhatsApp Green) & Add to Cart */}
          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            {whatsappEnquiryUrl && <a
              href={whatsappEnquiryUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 inline-flex items-center justify-center gap-2 bg-[#25D366] hover:bg-[#20bd5a] text-white px-6 py-3.5 text-xs font-bold uppercase tracking-widest transition-colors shadow-xs"
            >
              <WhatsAppIcon className="size-4" />
              <span>Enquire on WhatsApp</span>
            </a>}

            <button
              type="button"
              disabled={!isPurchasable}
              onClick={handleAddToBag}
              className="flex-1 bg-primary px-7 py-3.5 text-xs font-semibold uppercase tracking-widest text-primary-foreground transition-colors hover:bg-forest-deep disabled:opacity-45"
            >
              {!isPurchasable
                ? invStatus.code === 'BOOKED'
                  ? 'Reserved / Booked'
                  : invStatus.code === 'RENT'
                    ? 'Rental Piece (Enquire)'
                    : 'Sold Out'
                : 'Add to Cart'}
            </button>

            <button
              type="button"
              aria-label={saved ? `Remove ${product.name} from wishlist` : `Save ${product.name} to wishlist`}
              onClick={() => toggleWishlist(product.id, product.name)}
              className={cn(
                'inline-flex items-center justify-center gap-2 border px-4 py-3.5 text-xs font-semibold uppercase tracking-widest transition-colors shrink-0',
                saved
                  ? 'border-primary bg-accent text-primary'
                  : 'border-foreground/30 text-cocoa hover:border-primary',
              )}
            >
              <Heart className={cn('size-4', saved && 'fill-primary text-primary')} />
            </button>
          </div>

          {addedFeedback && (
            <div className="flex items-center justify-between border border-primary/30 bg-accent/50 px-4 py-3 text-xs">
              <span className="text-cocoa font-medium">Item added to your shopping bag.</span>
              <Link to="/cart" className="inline-flex min-h-[44px] items-center font-semibold text-primary underline underline-offset-4">
                View Bag &amp; WhatsApp Checkout →
              </Link>
            </div>
          )}
        </div>
      </section>

      <FullImageViewerModal
        isOpen={isImageViewerOpen}
        onClose={() => setIsImageViewerOpen(false)}
        title={product.name}
        images={product.images.map((imgUrl, idx) => {
          const detail = product.imageDetails?.find((item) => item.url === imgUrl);
          return {
            url: detail?.originalUrl ?? imgUrl,
            alt:
              idx === activeImageIdx
                ? `${product.name} full-size view`
                : `${product.name} full-size view ${idx + 1}`,
          };
        })}
        activeIndex={activeImageIdx}
        onChangeIndex={setActiveImageIdx}
      />

      {/* Related products */}
      {related.length > 0 && (
        <section className="pt-8 border-t border-foreground/15 space-y-6">
          <div className="flex items-baseline justify-between">
            <h2 className="font-display text-2xl text-cocoa">You Might Also Like</h2>
            <Link to={`/${product.category}`} className="inline-flex min-h-[44px] items-center text-xs text-terracotta hover:text-primary">
              Explore {product.categoryLabel} →
            </Link>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-5">
            {related.map((item) => (
              <ProductCard
                key={item.id}
                product={item}
                aspectClass={
                  item.category === 'thrifted-treasure' ||
                  item.category === 'footwear' ||
                  item.category === 'accessories'
                    ? 'aspect-square'
                    : 'aspect-[4/5]'
                }
                imageShape="rect"
              />
            ))}
          </div>
        </section>
      )}

      {/* Size Guide Modal with Canonical 6 Garment Silhouettes */}
      <SizeGuideModal
        isOpen={isSizeGuideOpen}
        onClose={() => setIsSizeGuideOpen(false)}
        categoryCode={catCode}
        categorySlug={product.category}
        subcategory={product.subcategory}
        sizeCategory={product.sizeCategory}
        productName={product.name}
        measurementsData={product.measurementsData}
        measurementsText={extractedMeasurements}
        selectedVariantLabel={selectedVariant?.label}
        variantMeasurements={selectedVariant?.measurements as Record<string, string> | undefined}
      />
    </div>
  );
}
