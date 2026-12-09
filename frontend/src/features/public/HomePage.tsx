import { useEffect, useMemo, useRef, useState } from 'react';
import type { Product } from '@/types/storefront';
import { Heart } from 'lucide-react';
import { Link } from 'react-router-dom';
import { storefrontApi, type HomepagePayload } from '@/services/storefrontApi';

import bag1 from '@/assets/bag-1.webp';
import handbagFeature from '@/assets/handbag-feature.webp';
import communityRooftopCrew from '@/assets/thriftcrew/community-rooftop-crew.jpg';
import communityStoreBrowsing from '@/assets/thriftcrew/community-store-browsing.jpg';
import crumpledPaper from '@/assets/crumpled-paper.webp';
import lookbook from '@/assets/lookbook.webp';
import rentalsWorld from '@/assets/rentals-world.webp';
import rtw1 from '@/assets/rtw-1.webp';
import rtw3 from '@/assets/rtw-3.webp';
import smallFindsWorld from '@/assets/small-finds-world.webp';
import storyInset from '@/assets/story-inset.webp';
import storyInsetSmall from '@/assets/story-inset-480.webp';
import storyGown from '@/assets/story-gown.webp';
import socialCircleWorld from '@/assets/social-circle-world.webp';
import winterLook1 from '@/assets/winter-look-1.webp';
import winterLook2 from '@/assets/winter-look-2.webp';
import winterLook3 from '@/assets/winter-look-3.webp';
import winterLook4 from '@/assets/winter-look-4.webp';
import { Reveal } from '@/components/landing/Reveal';
import { ScrollIvyBranch } from '@/components/landing/ScrollIvyBranch';
import { TreasureChestHero, type ChestProduct } from '@/components/landing/TreasureChestHero';
import { Blob } from '@/components/ui/Blob';
import { WaveDivider } from '@/components/ui/WaveDivider';
import { NotebookPage } from '@/components/ui/NotebookPage';
import {
  StorefrontFooter,
  StorefrontHeader,
  StorefrontTopBanner,
} from '@/components/storefront/StorefrontChrome';
import { ProductImageFrame } from '@/components/storefront/ProductImageFrame';
import { CATEGORIES } from '@/data/categories';
import { useStore } from '@/context/StoreContext';
import { cn } from '@/lib/utils';
import { subscribeToScrollFrames } from '@/lib/scrollScheduler';
import {
  formatPrice,
  HOMEPAGE_RAILS,
  productMatchesHomepageRail,
  validateHomepageRailConfigs,
} from '@circleup/shared';
import type { ProductImage } from '@circleup/shared';
import { productService, useCatalogVersion } from '@/services/productService';

if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
  validateHomepageRailConfigs(new Set(CATEGORIES.map((c) => c.slug)));
}

interface ProductPreview {
  id: string;
  img: string;
  framing?: Pick<ProductImage, 'focusX' | 'focusY' | 'zoom'>;
  name: string;
  price: string;
  badge?: string;
  width: number;
  height: number;
  aspect: string;
  to: string;
}

const readyToWear: ProductPreview[] = [];

const handbags: ProductPreview[] = [];

const winterLooks = [
  { img: winterLook1, alt: 'Floral quilted coat with black faux-fur trim on a mannequin' },
  { img: winterLook2, alt: 'Tan and black leather moto jacket on a mannequin' },
  { img: winterLook3, alt: 'Plush brown faux-fur collar stole on a mannequin' },
  { img: winterLook4, alt: 'Washed charcoal athletic zip-up hoodie on a mannequin' },
];

const pad = 'px-5 sm:px-10 lg:px-14 xl:px-20 2xl:px-28 max-w-[1680px] mx-auto';

function SeeMore({
  to = '/new-arrivals',
  label = 'see more',
  className,
}: {
  to?: string;
  label?: string;
  className?: string;
}) {
  return (
    <Link
      to={to}
      className={cn(
        'group inline-flex min-h-[44px] shrink-0 items-center gap-3 text-[0.8rem] text-cocoa hover:text-primary',
        className,
      )}
    >
      {label}
      <svg
        viewBox="0 0 28 12"
        aria-hidden
        className="h-3 w-7 transition-transform duration-300 group-hover:translate-x-1"
      >
        <path d="M1 7c8-3 16-3 25-1m-5-5 5 5-6 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </Link>
  );
}

function Pin({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 28 34"
      aria-hidden
      className={cn('absolute z-10 h-8 w-7 drop-shadow-sm', className)}
    >
      <path d="M13 17 L12.2 32 L14 32 Z" fill="#6b7462" />
      <circle cx="14" cy="11" r="9" fill="#2f3e24" />
      <circle cx="11" cy="8" r="3" fill="#7c9367" opacity=".75" />
    </svg>
  );
}

function Clip({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 36 40"
      aria-hidden
      className={cn('absolute z-10 h-9 w-8 drop-shadow-sm', className)}
    >
      <path d="M9 18 V8 a9 9 0 0 1 18 0 V18" fill="none" stroke="#6f7a65" strokeWidth="2" />
      <rect x="3" y="16" width="30" height="20" rx="4" fill="#8fa17b" />
      <rect x="3" y="16" width="30" height="7" rx="3.5" fill="#b4c39f" />
    </svg>
  );
}

function SectionHeading({
  title,
  to = '/new-arrivals',
  eyebrow = 'Curated Finds',
  blurb,
}: {
  title: string;
  to?: string;
  eyebrow?: string;
  blurb?: string;
}) {
  return (
    <div className="flex flex-col gap-4 border-b border-foreground/20 pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="max-w-xl">
        <span className="eyebrow">{eyebrow}</span>
        <h2 className="display-title mt-2">{title}</h2>
        {blurb && <p className="prose-lead mt-2 max-w-lg">{blurb}</p>}
      </div>
      <SeeMore to={to} />
    </div>
  );
}

function ProductCard({
  product,
  badge = product.badge ?? 'Curated Find',
}: {
  product: ProductPreview;
  badge?: string;
}) {
  const { isWishlisted, toggleWishlist } = useStore();
  const saved = isWishlisted(product.id);
  return (
    <article className="home-product-card group relative h-full rounded-[1.4rem] border border-foreground/15 bg-card/95 p-3 shadow-soft backdrop-blur-xs">
      <Link
        to={product.to}
        onMouseEnter={() => {
          const slug = product.to.replace('/product/', '');
          if (slug) storefrontApi.prefetchProduct(slug);
        }}
        onFocus={() => {
          const slug = product.to.replace('/product/', '');
          if (slug) storefrontApi.prefetchProduct(slug);
        }}
        className="block rounded-[1rem] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
      >
        <div className="absolute top-4 left-4 z-10 rounded-full border border-primary/20 bg-primary px-2.5 py-1 text-[0.62rem] font-bold tracking-wider text-primary-foreground uppercase shadow-sm">
          {badge}
        </div>
        <ProductImageFrame
          src={product.img}
          alt={product.name}
          aspectClass={product.aspect}
          framing={product.framing}
          focus={product.aspect === 'aspect-square' ? 'center' : 'top'}
          rounded="xl"
          width={product.width}
          height={product.height}
          className="home-product-media border border-foreground/10"
          imageClassName="home-product-image saturate-[1.02] contrast-[1.02] transition-transform duration-700 ease-out group-hover:scale-[1.05]"
          onLoad={(event) => event.currentTarget.classList.add('is-loaded')}
          onError={(event) => event.currentTarget.classList.add('is-loaded')}
        />

        <div className="mt-3.5 flex min-h-[5.5rem] flex-col justify-between px-1">
          <h3 className="font-body text-[0.88rem] sm:text-[0.94rem] font-bold text-cocoa transition-colors group-hover:text-primary line-clamp-1">
            {product.name}
          </h3>
          <div className="mt-2 flex items-center justify-between">
            <p className="font-body text-[0.88rem] sm:text-[0.98rem] font-black text-destructive tabular-nums">
              {product.price}
            </p>
            <span className="text-[0.72rem] font-bold text-terracotta underline-offset-4 group-hover:underline">
              View piece →
            </span>
          </div>
        </div>
      </Link>
      <button
        type="button"
        aria-label={saved ? `Remove ${product.name} from wishlist` : `Save ${product.name} to wishlist`}
        className={cn(
          'absolute top-4 right-4 z-10 flex size-[44px] items-center justify-center rounded-full border border-foreground/15 bg-background/90 text-cocoa shadow-sm backdrop-blur-xs transition-all duration-200 hover:text-primary',
          saved
            ? 'opacity-100'
            : 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100',
        )}
        onClick={() => toggleWishlist(product.id, product.name)}
      >
        <Heart className={cn('size-4', saved && 'fill-primary text-primary')} strokeWidth={2.2} />
      </button>
    </article>
  );
}

function ProductSection({
  id,
  title,
  products,
  to,
  eyebrow,
  blurb,
  emptyTitle = 'Curating New Arrivals',
  emptyDescription = 'Our curators are currently sourcing and restoring unique pieces for this section. Check back soon or explore our full catalog!',
  loadError = false,
  onRetry,
}: {
  id: string;
  title: string;
  products: ProductPreview[];
  to: string;
  eyebrow?: string;
  blurb?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  loadError?: boolean;
  onRetry?: () => void;
}) {
  return (
    <section id={id} className={cn('home-vine-section scroll-mt-28 py-12 lg:py-16', pad)}>
      <SectionHeading title={title} to={to} eyebrow={eyebrow} blurb={blurb} />
      {products.length === 0 ? (
        loadError ? (
          <div role="alert" className="mt-8 rounded-3xl border-2 border-dashed border-destructive/30 bg-card/40 p-8 sm:p-12 text-center space-y-3">
            <p className="font-serif text-lg font-bold text-cocoa">Unable to load {title}</p>
            <p className="text-xs text-foreground/70 max-w-md mx-auto">
              We could not reach the catalog right now. Please try again or browse the full catalog.
            </p>
            <div className="pt-2 flex justify-center gap-3">
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="inline-flex items-center justify-center px-5 py-2 rounded-full bg-primary text-primary-foreground font-semibold text-xs uppercase tracking-wider transition-all"
                >
                  Retry
                </button>
              )}
              <Link
                to={to}
                className="inline-flex items-center justify-center px-5 py-2 rounded-full border border-primary/40 bg-card hover:bg-primary/5 text-primary font-semibold text-xs uppercase tracking-wider transition-all"
              >
                Browse Catalog
              </Link>
            </div>
          </div>
        ) : (
          <div className="mt-8 rounded-3xl border-2 border-dashed border-foreground/15 bg-card/40 p-8 sm:p-12 text-center space-y-3">
          <p className="font-serif text-lg font-bold text-cocoa">{emptyTitle}</p>
          <p className="text-xs text-foreground/70 max-w-md mx-auto">
            {emptyDescription}
          </p>
            <div className="pt-2">
              <Link
                to={to}
                className="inline-flex items-center justify-center px-5 py-2 rounded-full border border-primary/40 bg-card hover:bg-primary/5 text-primary font-semibold text-xs uppercase tracking-wider transition-all"
              >
                Browse Catalog
              </Link>
            </div>
          </div>
        )
      ) : (
        <div className="mt-6 grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4">
          {products.map((product, idx) => (
            <Reveal key={product.name} delay={idx * 80}>
              <ProductCard product={product} />
            </Reveal>
          ))}
        </div>
      )}
    </section>
  );
}

function StorySection() {
  return (
    <section id="story" className={cn('home-vine-section scroll-mt-28 py-14 lg:py-20', pad)}>
      <Reveal className="grid items-stretch gap-12 lg:grid-cols-[0.94fr_1.06fr] lg:gap-14">
        <div className="relative">
          <NotebookPage className="story-photo-page mx-auto w-full max-w-[34rem] rounded-[1.6rem] p-3 sm:p-4">
            <div className="photo-mat rounded-[1.6rem] p-2 shadow-lift">
              <Blob
                src={storyGown}
                sizes="(min-width: 1024px) 38vw, 100vw"
                alt="Embroidered crimson and gold gown curated for its next chapter"
                width={683}
                height={1024}
                shape="wavy-oval"
                outline
                className="aspect-[4/4.6] w-full"
                imageClassName="object-[50%_80%]"
              />
            </div>
          </NotebookPage>
        </div>

        <div className="flex flex-col lg:pl-4">
          <span className="eyebrow mb-4">Our story</span>
          <h2 className="display-title text-steel">
            Every thrifted
            <br />
            piece carries a story
          </h2>
          <span aria-hidden className="section-rule" />
          <div className="mt-8 grid flex-1 items-end gap-8 sm:grid-cols-[0.82fr_1fr]">
            <div
              style={{ transform: 'translateY(calc(var(--p-story, 0) * -22px))' }}
              className="relative mx-auto w-full max-w-[15rem] pt-4 will-change-transform sm:mx-0"
            >
              <Clip className="top-0 left-1/2 -translate-x-1/2" />
              <div className="rounded-2xl border border-foreground/20 bg-card/80 p-1.5 shadow-[0_14px_30px_-22px_rgb(30_45_20/0.45)]">
                <Blob
                  src={storyInset}
                  srcSet={`${storyInsetSmall} 480w, ${storyInset} 682w`}
                  sizes="(min-width: 640px) 240px, 85vw"
                  alt="CircleUp crew styled in thrifted leather jackets and denim"
                  width={682}
                  height={1024}
                  shape="arch"
                  className="aspect-[4/5] w-full"
                  imageClassName="object-bottom"
                />
              </div>
            </div>
            <p className="prose-lead max-w-[24rem] sm:pb-6">
              A time, a place, a person. Instead of being forgotten, these clothes are given a new
              life, a new chapter, and a new home. Our collection brings together timeless finds,
              curated with care, so you can wear something unique, sustainable, and full of
              character.
            </p>
          </div>
          <SeeMore to="/about" label="Learn more" className="mt-8 self-start lg:self-end" />
        </div>
      </Reveal>
    </section>
  );
}

function WinterSection() {
  return (
    <section id="winter" className={cn('home-vine-section scroll-mt-28 py-14 lg:py-16', pad)}>
      <Reveal className="grid gap-8 lg:grid-cols-[0.36fr_1fr]">
        <div className="flex flex-col lg:items-end">
          <span className="eyebrow mb-4">Seasonal edit</span>
          <h2 className="display-title text-steel lg:text-right">
            winter
            <br />
            collection
          </h2>
          <p className="prose-lead mt-4 max-w-[20rem] lg:text-right">
            Layered knits, cardigan coats and varsity finds for the cold months.
          </p>
          <span aria-hidden className="section-rule lg:ml-auto" />
          <div
            style={{ transform: 'translateY(calc(var(--p-winter, 0) * -20px))' }}
            className="mt-8 w-full max-w-[11rem] will-change-transform lg:mt-auto lg:self-start"
          >
            <p className="mb-2 text-[0.62rem] tracking-[0.18em] text-foreground/80">LOOK</p>
            <div className="relative">
              <Pin className="-top-3 -left-2" />
              <NotebookPage className="rounded-xl p-3">
                <div className="rounded-xl border border-foreground/20 bg-card p-1.5 shadow-[0_14px_30px_-22px_rgb(30_45_20/0.45)]">
                  <Blob
                    src={lookbook}
                    alt="Winter lookbook flat-lay"
                    width={912}
                    height={1104}
                    shape="petal"
                    className="aspect-[4/5] w-full"
                  />
                </div>
              </NotebookPage>
            </div>
            <SeeMore to="/thrifted-treasure" className="mt-4" />
          </div>
        </div>

        <div
          style={{ transform: 'translateY(calc(var(--p-winter, 0) * 14px))' }}
          className="rounded-[1.5rem] border border-foreground/20 bg-card/60 p-2 will-change-transform"
        >
          <div className="grid grid-cols-2 grid-rows-2 overflow-hidden rounded-[1.1rem] lg:h-[31rem] lg:grid-cols-4 lg:grid-rows-1">
            {winterLooks.map((look) => (
              <img
                key={look.alt}
                src={look.img}
                alt={look.alt}
                width={571}
                height={1024}
                loading="lazy"
                decoding="async"
                className="aspect-[3/4] w-full object-cover object-[50%_22%] lg:aspect-auto lg:h-full lg:object-center"
              />
            ))}
          </div>
        </div>
      </Reveal>
    </section>
  );
}

function CommunitySection() {
  return (
    <section id="community" className={cn('home-vine-section scroll-mt-28 pt-14 pb-14 lg:pt-16 lg:pb-20', pad)}>
      <Reveal className="grid gap-8 lg:grid-cols-[1.08fr_0.92fr] lg:gap-8">
        <NotebookPage className="community-photo-page mx-auto w-full max-w-[31rem] justify-self-center rounded-[2rem] p-3 sm:p-4">
          <Blob
            src={communityStoreBrowsing}
            alt="CircleUp shoppers browsing curated clothing rails under the hanging ivy chandelier"
            width={581}
            height={1024}
            shape="arch"
            outline
            style={{ transform: 'translateY(calc(var(--p-comm, 0) * -16px))' }}
            className="aspect-[4/5] w-full !rounded-[1.75rem] will-change-transform"
            imageClassName="object-cover object-[50%_58%]"
          />
        </NotebookPage>
        <div
          style={{ transform: 'translateY(calc(var(--p-comm, 0) * 16px))' }}
          className="flex flex-col justify-between gap-8 will-change-transform"
        >
          <div className="flex flex-col lg:items-end">
            <span className="eyebrow mb-4">The Social Circle</span>
            <h2 className="display-title max-w-[26rem] lg:text-right">
              Join Our Community and Store Events
            </h2>
            <p className="prose-lead mt-5 max-w-[24rem] lg:text-right">
              Good clothes deserve a second story. Come browse the rails, meet our little crew, and
              leave with something that feels like it was waiting for you.
            </p>
            <span aria-hidden className="section-rule lg:ml-auto" />
            <SeeMore to="/events" label="Learn more" className="mt-7 self-start lg:self-end" />
          </div>
          <Blob
            src={communityRooftopCrew}
            alt="CircleUp Thrift Crew and community friends gathered together under warm lights"
            width={1024}
            height={768}
            shape="arch"
            className="community-detail-image ml-auto aspect-[4/3] w-full max-w-[31rem] !rounded-[1.5rem] border border-foreground/15 shadow-soft"
            imageClassName="object-cover object-center"
          />
        </div>
      </Reveal>
    </section>
  );
}

const VALUES = [
  'Thrifted with care',
  'Rentals for every occasion',
  'Handcrafted pieces',
  'Plastic-free packaging',
  'Community sale days',
  'Fashion that lasts',
];

/** Slow looping band of brand values; second copy is hidden from assistive tech. */
function ValuesMarquee({ phrases }: { phrases?: string[] }) {
  const activeValues = phrases && phrases.length > 0 ? phrases : VALUES;
  return (
    <div
      className="values-marquee relative z-20 overflow-hidden border-y border-[#f7f3e1]/15 bg-footer py-3.5 text-[#f8f4e2]"
      role="region"
      aria-label="What CircleUp stands for"
    >
      <div className="values-marquee-track">
        {[false, true].map((duplicate) => (
          <ul
            key={duplicate ? 'duplicate' : 'primary'}
            aria-hidden={duplicate || undefined}
            className="flex w-max shrink-0 items-center"
          >
            {activeValues.map((value) => (
              <li
                key={`${value}-${duplicate ? 'duplicate' : 'primary'}`}
                className="flex items-center gap-8 pr-8 text-[0.78rem] font-semibold tracking-[0.22em] uppercase"
              >
                {value}
                <span aria-hidden className="size-1.5 rounded-full bg-sage-glow" />
              </li>
            ))}
          </ul>
        ))}
      </div>
    </div>
  );
}

const worlds: Array<{
  to: string;
  title: string;
  note: string;
  img: string;
  alt: string;
  srcSet?: string;
  sizes?: string;
}> = [
    { to: '/rentals', title: 'Rentals', note: 'Request a rental · in-store pickup & return', img: rentalsWorld, alt: 'Model wearing feathered sheer lace top, gold fringed corset, and pinstripe trousers' },
    { to: '/thrifted-treasure', title: 'Small Finds', note: 'One-of-one finds', img: smallFindsWorld, alt: 'Green camo handheld radio resting on an antique folded map over weathered wood' },
    { to: '/accessories', title: 'Accessories', note: 'Bags, scarves and small things', img: handbagFeature, alt: 'Embellished golden shoulder bag' },
    {
      to: '/events',
      title: 'Social Circle',
      note: 'Store sales and community days',
      img: socialCircleWorld,
      alt: 'CircleUp community members gathered together on a rooftop evening',
    },
  ];

const DEFAULT_TILE_PLACEHOLDER_ASSETS = new Set([
  '/assets/rtw-3.webp',
  '/assets/rtw-3.jpg',
  '/assets/rentals-world.webp',
  '/assets/hero-detail-1.webp',
  '/assets/hero-detail-1.jpg',
  '/assets/small-finds-world.webp',
  '/assets/bag-3.webp',
  '/assets/bag-3.jpg',
  '/assets/accessories-world.webp',
  '/assets/world-social-circle.webp',
  '/assets/social-circle-world.webp',
]);

function WorldsSection({ tiles }: { tiles?: Array<{ to: string; title: string; note: string; img: string; alt: string }> }) {
  const activeTiles = tiles && tiles.length > 0
    ? tiles.map((t) => {
      // Find matching local asset fallback if available; never override custom uploaded images with worldSocial srcSet
      const local = worlds.find((w) => w.to === t.to);
      const isAccessoriesTile = t.to === '/accessories';
      const isDefaultPlaceholder = !t.img || DEFAULT_TILE_PLACEHOLDER_ASSETS.has(t.img) || isAccessoriesTile;
      return {
        to: t.to,
        title: t.title,
        note: t.note,
        img: isAccessoriesTile ? handbagFeature : isDefaultPlaceholder ? (local?.img || t.img || rtw3) : t.img,
        alt: isAccessoriesTile ? 'Embellished golden shoulder bag' : t.alt || local?.alt || t.title,
        srcSet: isDefaultPlaceholder ? local?.srcSet : undefined,
        sizes: isDefaultPlaceholder ? local?.sizes : undefined,
      };
    })
    : worlds;

  return (
    <section id="worlds" className={cn('home-vine-section scroll-mt-28 py-12 lg:py-16', pad)}>
      <SectionHeading
        eyebrow="Explore the circle"
        title="Find your world"
        blurb="Four ways into CircleUp, whether you want to buy, borrow, browse or meet us."
        to="/new-arrivals"
      />
      <div className="mt-6 grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4">
        {activeTiles.map((w, idx) => (
          <Reveal key={w.to} delay={idx * 80}>
            <Link
              to={w.to}
              className={cn(
                'category-tile tile-zoom group relative block aspect-[4/5] overflow-hidden rounded-[50%_50%_8%_8%/30%_30%_4%_4%] border border-foreground/20 shadow-soft transition-shadow duration-500 hover:shadow-lift focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary',
              )}
            >
              <img
                src={w.img}
                srcSet={w.srcSet}
                sizes={w.sizes}
                alt={w.alt}
                width={w.srcSet ? 768 : 1008}
                height={w.srcSet ? 1024 : 1260}
                loading="lazy"
                decoding="async"
                className="absolute inset-0 size-full object-cover object-top"
              />
              <span className="absolute right-3 top-3 flex size-9 items-center justify-center rounded-full bg-[#f8f4e2]/90 text-forest-deep transition-transform duration-500 ease-out-soft group-hover:-rotate-45 sm:right-4 sm:top-4">
                <svg viewBox="0 0 16 16" aria-hidden className="size-4">
                  <path d="M3 8h10M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" />
                </svg>
              </span>
              <span className="absolute inset-x-3 bottom-3 rounded-[1rem_1.2rem_0.85rem_1.1rem] border border-foreground/10 bg-background/95 p-3 text-cocoa shadow-soft sm:p-4">
                <span className="block font-display text-[clamp(0.95rem,1.15vw,1.35rem)] leading-tight">
                  {w.title}
                </span>
                <span className="mt-1 block text-[0.72rem] leading-snug text-muted-foreground sm:text-[0.78rem]">
                  {w.note}
                </span>
              </span>
            </Link>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

export function HomePage() {
  const belowHeroRef = useRef<HTMLDivElement>(null);
  const vineTrailRef = useRef<HTMLDivElement>(null);
  const catalogVersion = useCatalogVersion();
  const allProducts: Product[] = useMemo(() => {
    void catalogVersion;
    return productService.getCuratedProducts();
  }, [catalogVersion]);

  useEffect(() => {
    const root = belowHeroRef.current;
    if (!root || typeof window === 'undefined') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    const sections: Array<[string, string]> = [
      ['story', '--p-story'],
      ['winter', '--p-winter'],
      ['community', '--p-comm'],
    ];
    const trackedSections = sections
      .map(([id, cssVar]) => {
        const element = document.getElementById(id);
        return element ? { element, cssVar } : null;
      })
      .filter((section): section is { element: HTMLElement; cssVar: string } => section !== null);
    const sectionElements = trackedSections.map(({ element }) => element);
    const positions = new Map<HTMLElement, { top: number; height: number }>();
    const measure = () => {
      sectionElements.forEach((element) => {
        const rect = element.getBoundingClientRect();
        positions.set(element, { top: rect.top + window.scrollY, height: rect.height });
      });
    };
    measure();

    const update = (scrollY: number, _now: number, viewportHeight: number) => {
      trackedSections.forEach(({ element, cssVar }) => {
        const position = positions.get(element);
        if (!position) return;
        const center = position.top + position.height / 2 - scrollY;
        const progress = Math.max(
          -1,
          Math.min(1, (viewportHeight / 2 - center) / (viewportHeight * 0.75)),
        );
        root.style.setProperty(cssVar, progress.toFixed(3));
      });
    };
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    sectionElements.forEach((element) => resizeObserver?.observe(element));

    const activeSections = new Set<Element>();
    let unsubscribe: (() => void) | null = null;
    const start = () => {
      if (unsubscribe) return;
      unsubscribe = subscribeToScrollFrames(update);
    };
    const stop = () => {
      unsubscribe?.();
      unsubscribe = null;
    };
    if (typeof IntersectionObserver === 'undefined') {
      start();
    } else {
      const observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) activeSections.add(entry.target);
            else activeSections.delete(entry.target);
          });
          if (activeSections.size > 0) start();
          else stop();
        },
        { rootMargin: '120px 0px' },
      );
      sectionElements.forEach((element) => observer.observe(element));
      return () => {
        observer.disconnect();
        stop();
        resizeObserver?.disconnect();
      };
    }

    return () => {
      stop();
      resizeObserver?.disconnect();
    };
  }, []);

  const [homepageData, setHomepageData] = useState<HomepagePayload | null>(null);
  const [homepageError, setHomepageError] = useState(false);
  const [homepageReloadTick, setHomepageReloadTick] = useState(0);

  useEffect(() => {
    const invalidateHomepage = () => setHomepageReloadTick((tick) => tick + 1);
    window.addEventListener('circleup:storefront-invalidated', invalidateHomepage);
    return () => window.removeEventListener('circleup:storefront-invalidated', invalidateHomepage);
  }, []);

  useEffect(() => {
    let active = true;
    const ac = new AbortController();
    setHomepageError(false);
    storefrontApi
      .getHomepage(ac.signal)
      .then((data) => {
        if (active) {
          setHomepageData(data);
          setHomepageError(false);
        }
      })
      .catch((err) => {
        if (active && err?.name !== 'CanceledError' && err?.name !== 'AbortError') {
          setHomepageError(true);
        }
      });
    return () => {
      active = false;
      ac.abort();
    };
  }, [homepageReloadTick]);

  const liveChestPicks: ChestProduct[] = useMemo(() => {
    const curatedProducts = allProducts.filter((product) => product.productType === 'Pre-Loved');
    const picked = curatedProducts.filter((p) => Boolean(p.chestPick));
    if (picked.length === 0) return [];
    const backgrounds: Array<[string, string]> = [
      ['#c9d3b0', '#9fae80'],
      ['#e7e1ce', '#c8d3b0'],
      ['#bfd0dc', '#8aa6bc'],
      ['#e7e1ce', '#c8d3b0'],
      ['#e7e1ce', '#c8d3b0'],
      ['#d9cdb5', '#a89572'],
    ];

    let fullList = [...picked];
    if (fullList.length < 6) {
      const pickedIds = new Set(fullList.map((p) => p.id));
      const extra = curatedProducts.filter((p) => !pickedIds.has(p.id) && p.images?.length > 0);
      fullList = [...fullList, ...extra.slice(0, 6 - fullList.length)];
    }

    return fullList.slice(0, 6).map((p, idx) => ({
      name: p.name,
      price: formatPrice(p.price),
      tag: p.sizes?.[0] ? `Size ${p.sizes[0]}` : p.condition || 'Curated find',
      bg: backgrounds[idx % backgrounds.length]!,
      img: p.images[0] || bag1,
      framing: p.imageDetails?.find((detail) => detail.url === p.images[0]),
      to: `/product/${p.slug}`,
    }));
  }, [allProducts]);

  const activeChestPicks =
    liveChestPicks.length > 0
      ? liveChestPicks
      : homepageData?.chestPicks
          ?.filter((product) => product.productType === 'Pre-Loved' && !productService.isInActiveDrop(product.id))
          .slice(0, 6) ?? [];

  const liveReadyToWear: ProductPreview[] = allProducts
    .filter((p) => productMatchesHomepageRail(p, 'readyToWear'))
    .slice(0, 4)
    .map((p) => ({
      id: p.id,
      img: p.images[0] || rtw1,
      framing: p.imageDetails?.find((detail) => detail.url === p.images[0]),
      name: p.name,
      price: formatPrice(p.price),
      width: 912,
      height: 1200,
      aspect: 'aspect-[4/5]',
      to: `/product/${p.slug}`,
    }));

  const liveHandbags: ProductPreview[] = allProducts
    .filter((p) => productMatchesHomepageRail(p, 'handbags'))
    .slice(0, 4)
    .map((p) => ({
      id: p.id,
      img: p.images[0] || bag1,
      framing: p.imageDetails?.find((detail) => detail.url === p.images[0]),
      name: p.name,
      price: formatPrice(p.price),
      width: 1008,
      height: 1008,
      aspect: 'aspect-square',
      to: `/product/${p.slug}`,
    }));

  const apiReadyToWear: ProductPreview[] = homepageData?.collections?.readyToWear
    ? homepageData.collections.readyToWear.filter((p) => !productService.isInActiveDrop(p.id)).map((p) => ({
      id: p.id,
      img: p.img || rtw1,
      framing: p.framing,
      name: p.name,
      price: p.price,
      width: 912,
      height: 1200,
      aspect: 'aspect-[4/5]',
      to: p.to,
    }))
    : [];

  const apiHandbags: ProductPreview[] = homepageData?.collections?.handbags
    ? homepageData.collections.handbags.filter((p) => !productService.isInActiveDrop(p.id)).map((p) => ({
      id: p.id,
      img: p.img || bag1,
      framing: p.framing,
      name: p.name,
      price: p.price,
      width: 1008,
      height: 1008,
      aspect: 'aspect-square',
      to: p.to,
    }))
    : [];

  const activeReadyToWear =
    liveReadyToWear.length > 0
      ? liveReadyToWear
      : apiReadyToWear.length > 0
        ? apiReadyToWear
        : readyToWear;

  const activeHandbags =
    liveHandbags.length > 0
      ? liveHandbags
      : apiHandbags.length > 0
        ? apiHandbags
        : handbags;

  const liveFreshFinds: ProductPreview[] = productService.getFreshFindProducts()
    .slice(0, 4)
    .map((product) => ({
      id: product.id,
      img: product.images[0] || rtw1,
      framing: product.imageDetails?.find((detail) => detail.url === product.images[0]),
      name: product.name,
      price: formatPrice(product.price),
      badge: 'Brand New',
      width: 912,
      height: 1200,
      aspect: 'aspect-[4/5]',
      to: `/product/${product.slug}`,
    }));

  const apiFreshFinds: ProductPreview[] = homepageData?.collections?.freshFinds
    ?.filter((product) => product.productType === 'Fresh Find' && !productService.isInActiveDrop(product.id))
    .map((product) => ({
      id: product.id,
      img: product.img || rtw1,
      framing: product.framing,
      name: product.name,
      price: product.price,
      badge: 'Brand New',
      width: 912,
      height: 1200,
      aspect: 'aspect-[4/5]',
      to: product.to,
    })) ?? [];

  const liveCuratedThrifted: ProductPreview[] = productService.getThriftedProducts()
    .slice(0, 4)
    .map((product) => ({
      id: product.id,
      img: product.images[0] || rtw1,
      framing: product.imageDetails?.find((detail) => detail.url === product.images[0]),
      name: product.name,
      price: formatPrice(product.price),
      width: 912,
      height: 1200,
      aspect: 'aspect-[4/5]',
      to: `/product/${product.slug}`,
    }));

  const apiCuratedThrifted: ProductPreview[] = homepageData?.collections?.curatedThrifted
    ?.filter((product) => product.productType === 'Pre-Loved' && !productService.isInActiveDrop(product.id))
    .map((product) => ({
      id: product.id,
      img: product.img || rtw1,
      framing: product.framing,
      name: product.name,
      price: product.price,
      width: 912,
      height: 1200,
      aspect: 'aspect-[4/5]',
      to: product.to,
    })) ?? [];

  const activeFreshFinds = homepageData ? apiFreshFinds : liveFreshFinds;
  const activeCuratedThrifted = homepageData ? apiCuratedThrifted : liveCuratedThrifted;

  return (
    <div className="relative min-h-screen w-full bg-[#f8f4e2] overflow-x-clip">
      <div className="relative w-full">

        <div className="paper-sheet-3d paper-fullscreen relative w-full min-h-screen overflow-clip text-foreground bg-[#f8f4e2]">
          <div
            aria-hidden
            className="paper-slight-crinkle"
            style={{
              backgroundImage: `url(${crumpledPaper})`,
            }}
          />
          <div aria-hidden className="paper-ambient-sheen" />

          <div className="home-vine-footer relative z-20">
            <StorefrontTopBanner />
            <StorefrontHeader preserveHomeHeader />
            <div className="home-vine-frame relative">
              <main id="main" className="relative z-20">
                <TreasureChestHero picks={activeChestPicks} />
                <div ref={belowHeroRef} className="relative">
                  <div className="relative z-20">
                    <ValuesMarquee phrases={homepageData?.marqueePhrases} />
                    <WaveDivider className="relative z-20 -mb-px bg-background text-sage-tint" />
                  </div>
                  <div ref={vineTrailRef} className="relative">
                    <ScrollIvyBranch containerRef={vineTrailRef} />
                    <div className="relative z-20">
                      <ProductSection
                        id="ready-to-wear"
                        title="Ready-To-Wear"
                        eyebrow="Ready to wear"
                        blurb="Co-ords, one-pieces and everyday tops, each one thrifted, checked and ready for a second life."
                        products={activeReadyToWear}
                        to="/womens-one-piece"
                        emptyTitle={HOMEPAGE_RAILS.readyToWear.emptyTitle}
                        emptyDescription={HOMEPAGE_RAILS.readyToWear.emptyDescription}
                        loadError={homepageError && !productService.isDatabaseLive()}
                        onRetry={() => setHomepageReloadTick((t) => t + 1)}
                      />
                      <ProductSection
                        id="handbags"
                        title="Handbags Collection"
                        eyebrow="Carry it well"
                        blurb="Structured satchels, slings and handhelds with plenty of life left in them."
                        products={activeHandbags}
                        to="/accessories"
                        emptyTitle={HOMEPAGE_RAILS.handbags.emptyTitle}
                        emptyDescription={HOMEPAGE_RAILS.handbags.emptyDescription}
                        loadError={homepageError && !productService.isDatabaseLive()}
                        onRetry={() => setHomepageReloadTick((t) => t + 1)}
                      />
                      <ProductSection
                        id="fresh-finds"
                        title="Fresh Finds"
                        eyebrow="Brand New"
                        blurb="Newly published pieces, classified as Fresh Find and ready for their first story."
                        products={activeFreshFinds}
                        to="/brand-new"
                        emptyTitle="Fresh Finds are being added"
                        emptyDescription="Newly published Brand New pieces will appear here."
                        loadError={homepageError && !productService.isDatabaseLive()}
                        onRetry={() => setHomepageReloadTick((t) => t + 1)}
                      />
                      <ProductSection
                        id="curated-thrifted"
                        title="Curated Thrifted"
                        eyebrow="Pre-Loved"
                        blurb="One-of-a-kind pre-loved pieces, curated with care for another chapter."
                        products={activeCuratedThrifted}
                        to="/thrifted"
                        emptyTitle="Curated Thrifted is being restocked"
                        emptyDescription="Published Pre-Loved pieces will appear here."
                        loadError={homepageError && !productService.isDatabaseLive()}
                        onRetry={() => setHomepageReloadTick((t) => t + 1)}
                      />
                      <WorldsSection tiles={homepageData?.categoryTiles} />
                      <StorySection />
                      <WinterSection />
                      <CommunitySection />
                    </div>
                  </div>
                </div>
              </main>
              <div className="relative z-20">
                <StorefrontFooter />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

