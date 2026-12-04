import { Link, useNavigate } from 'react-router-dom';
import { EmptyState } from '@/components/storefront/EmptyState';
import { ProductImageFrame } from '@/components/storefront/ProductImageFrame';
import { StorefrontListStatus } from '@/components/storefront/StorefrontListStatus';
import { formatPrice } from '@circleup/shared';
import { mapApiRentalToProduct } from '@/services/rentalMappers';
import { getRentalPackageTiers } from '@/services/rentalService';
import { storefrontApi } from '@/services/storefrontApi';
import { useStorefrontList } from '@/services/useStorefrontList';

const loadRentals = async (signal: AbortSignal) =>
  (await storefrontApi.getRentals(signal)).map(mapApiRentalToProduct);

export function RentalsPage() {
  const navigate = useNavigate();
  const catalog = useStorefrontList(loadRentals);
  const rentals = catalog.status === 'ready' ? catalog.items : [];

  if (rentals.length === 0) {
    return (
      <div className="space-y-8 max-w-7xl mx-auto py-6">
        <header className="border-b border-foreground/15 pb-6">
          <p className="text-[0.72rem] font-semibold uppercase tracking-[0.2em] text-terracotta">
            CircleUp Rental Rails
          </p>
          <h1 className="mt-2 font-display text-4xl sm:text-5xl text-cocoa">Rental Rail</h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-foreground/80">
            Submit a booking request from a rental listing or contact CircleUp on WhatsApp with
            questions. Requests are subject to availability and confirmation. Pick up and return
            rental items in store.
          </p>
        </header>
        {catalog.status !== 'ready' ? (
          <StorefrontListStatus status={catalog.status} label="rental items" onRetry={catalog.retry} />
        ) : (
          <EmptyState
            title="No rental items available"
            description="Check back soon or browse our ready-to-wear arrivals."
            actionLabel="Browse New Arrivals"
            onAction={() => navigate('/new-arrivals')}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-10 max-w-7xl mx-auto">
      <header className="grid gap-6 md:grid-cols-[1.2fr_0.8fr] items-end border-b border-foreground/15 pb-7">
        <div>
          <p className="text-[0.72rem] uppercase tracking-[0.22em] text-terracotta">
            Borrow Instead of Buying Once
          </p>
          <h1 className="mt-2 font-display text-4xl sm:text-5xl text-cocoa">
            CircleUp Rental Rail
          </h1>
        </div>
        <p className="text-sm leading-relaxed text-foreground/80">
          Submit a booking request from a rental listing or contact CircleUp on WhatsApp with
          questions. Requests are subject to availability and confirmation. Pick up and return
          rental items in store.
        </p>
      </header>

      <main>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-4 sm:gap-x-6 gap-y-8 sm:gap-y-12">
          {rentals.map((item) => {
            const codeBadge = item.categoryCode || item.serialNumber;
            return (
              <article key={item.id} className="product-tile group relative flex flex-col">
                <Link
                  to={`/rentals/${item.slug}`}
                  className="block focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
                >
                  <ProductImageFrame
                    src={item.images[0]}
                    alt={item.name}
                    ratio="4/5"
                    rounded="xl"
                    className="product-image-frame product-image-frame--rect"
                    imageClassName="product-tile-image transition-transform duration-500 group-hover:scale-[1.03]"
                  />

                  <div className="mt-3 space-y-1.5 px-1">
                    {codeBadge && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-block font-mono text-[0.66rem] font-bold px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/20">
                          Code: {codeBadge}
                        </span>
                      </div>
                    )}

                    <div className="flex items-baseline justify-between gap-2">
                      <h2 className="font-medium text-sm text-cocoa group-hover:text-primary line-clamp-1">
                        {item.name}
                      </h2>
                      <span className="text-xs font-bold text-destructive shrink-0 tabular-nums">
                        {(() => {
                          const starting = getRentalPackageTiers(item)[0];
                          return starting
                            ? `From ${formatPrice(starting.amount)} / ${starting.days} days`
                            : '';
                        })()}
                      </span>
                    </div>

                    <p className="text-xs text-terracotta">
                      Deposit: {formatPrice(item.securityDeposit)} · {item.availabilityLabel}
                    </p>
                  </div>
                </Link>
              </article>
            );
          })}
        </div>
      </main>
    </div>
  );
}
