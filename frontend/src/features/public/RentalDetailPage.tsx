import { ArrowLeft, MessageCircle, ZoomIn } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { EmptyState } from '@/components/storefront/EmptyState';
import { FullImageViewerModal } from '@/components/storefront/FullImageViewerModal';
import { ProductImageFrame } from '@/components/storefront/ProductImageFrame';
import { formatPrice, rentalBusinessDate, rentalPhoneSchema } from '@circleup/shared';
import { cartService } from '@/services/cartService';
import { mapApiRentalToProduct } from '@/services/rentalMappers';
import { getRentalPackageTiers, rentalService } from '@/services/rentalService';
import { storefrontApi } from '@/services/storefrontApi';
import { useStorefrontSettings } from '@/services/storefrontSettingsService';
import type { RentalProduct, SimulatedRentalRequest } from '@/types/storefront';

function addDaysIso(startIso: string, deltaDays: number): string {
  const [y, m, d] = startIso.split('-').map(Number);
  if (!y || !m || !d) return startIso;
  const date = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return date.toISOString().slice(0, 10);
}

export function RentalDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const { whatsappNumber } = useStorefrontSettings();

  const [rental, setRental] = useState<RentalProduct | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'not-found' | 'error'>('loading');
  const [reloadTick, setReloadTick] = useState(0);

  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [isViewerOpen, setIsViewerOpen] = useState(false);

  const todayIso = rentalBusinessDate();
  const [sizeChoice, setSize] = useState('');
  const [startDate, setStartDate] = useState<string>(addDaysIso(todayIso, 2));
  const [endDate, setEndDate] = useState<string>(addDaysIso(todayIso, 4));
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submitInFlight = useRef(false);
  const [savedRequests, setSavedRequests] = useState<SimulatedRentalRequest[]>(() =>
    rentalService.loadSubmittedRequests(),
  );
  const [latestRequest, setLatestRequest] = useState<SimulatedRentalRequest | null>(null);

  const retry = useCallback(() => setReloadTick((t) => t + 1), []);

  useEffect(() => {
    setActiveImageIdx(0);
    setIsViewerOpen(false);
    setSize('');
    setStartDate(addDaysIso(todayIso, 2));
    setEndDate(addDaysIso(todayIso, 4));
    setNotes('');
    setFormError('');
    setLatestRequest(null);

    if (!slug?.trim()) {
      setRental(null);
      setStatus('not-found');
      return;
    }

    let active = true;
    const ac = new AbortController();
    setStatus('loading');

    storefrontApi
      .getRentalByIdentifier(slug, ac.signal)
      .then((raw) => {
        if (!active) return;
        const mapped = mapApiRentalToProduct(raw);
        setRental(mapped);
        setSize(mapped.sizes[0] ?? 'One Size');
        setStatus('ready');
      })
      .catch((err: unknown) => {
        if (!active) return;
        const errObj = err as { name?: string; status?: number; statusCode?: number };
        if (errObj?.name === 'CanceledError' || errObj?.name === 'AbortError') return;
        const isNotFound = errObj?.statusCode === 404 || errObj?.status === 404;
        setRental(null);
        setStatus(isNotFound ? 'not-found' : 'error');
      });

    return () => {
      active = false;
      ac.abort();
    };
  }, [slug, reloadTick, todayIso]);

  const size = rental?.sizes.includes(sizeChoice)
    ? sizeChoice
    : rental?.sizes[0] ?? 'One Size';

  const blockedSet = useMemo(
    () => new Set(rental?.unavailableDates ?? []),
    [rental],
  );

  const quote = useMemo(
    () => (rental ? rentalService.evaluateQuote(rental, startDate, endDate, blockedSet) : null),
    [rental, startDate, endDate, blockedSet],
  );

  if (status === 'loading') {
    return (
      <div className="max-w-7xl mx-auto py-12 text-center space-y-3" role="status">
        <p className="font-display text-2xl text-cocoa">Loading rental piece...</p>
        <p className="text-xs text-terracotta">Fetching availability, measurements, and dates.</p>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="max-w-3xl mx-auto py-12 text-center space-y-4">
        <p className="font-display text-2xl text-cocoa">Unable to load rental piece</p>
        <p className="text-sm text-foreground/75">
          Something went wrong while loading this item. Please try again or return to the Rental Rail.
        </p>
        <div className="flex justify-center gap-3">
          <button
            type="button"
            onClick={retry}
            className="rounded-full bg-primary px-5 py-2 text-xs font-semibold uppercase tracking-wider text-primary-foreground"
          >
            Try Again
          </button>
          <Link
            to="/rentals"
            className="rounded-full border border-foreground/25 px-5 py-2 text-xs font-semibold uppercase tracking-wider text-cocoa"
          >
            Back to Rental Rail
          </Link>
        </div>
      </div>
    );
  }

  if (status === 'not-found' || !rental || !quote) {
    return (
      <EmptyState
        title="Rental piece not found"
        description="This rental piece may have been archived or the link is no longer active."
        actionLabel="Back to Rental Rail"
        actionTo="/rentals"
      />
    );
  }

  const applyDurationPreset = (days: number) => {
    const base = startDate >= todayIso ? startDate : addDaysIso(todayIso, 1);
    setStartDate(base);
    setEndDate(addDaysIso(base, Math.max(0, days - 1)));
  };

  const changeStartDate = (date: string) => {
    setStartDate(date);
    if (!date) return;
    const earliestReturn = addDaysIso(date, rental.minDays - 1);
    const latestReturn = addDaysIso(date, rental.maxDays - 1);
    if (endDate < earliestReturn || endDate > latestReturn) setEndDate(earliestReturn);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitInFlight.current) return;
    setFormError('');
    setLatestRequest(null);

    if (rental.isAvailable === false) {
      setFormError('This piece is currently unavailable for new rental bookings.');
      return;
    }

    if (!customerName.trim() || customerName.trim().length < 2) {
      setFormError('Please enter your name (at least 2 characters).');
      return;
    }
    const phone = rentalPhoneSchema.safeParse(customerPhone);
    if (!phone.success) {
      setFormError('Please enter a valid contact phone number.');
      return;
    }

    submitInFlight.current = true;
    setSubmitting(true);
    const res = await rentalService.submitBookingRequest({
      product: rental,
      size,
      startDate,
      endDate,
      customerName,
      customerPhone: phone.data,
      notes,
    });
    submitInFlight.current = false;
    setSubmitting(false);

    if (res.error || !res.request) {
      setFormError(res.error ?? 'Could not evaluate rental dates.');
      if (slug && (res.code === 'RENTAL_DATES_UNAVAILABLE' || res.code === 'RENTAL_NOT_FOUND')) {
        void storefrontApi.getRentalByIdentifier(slug).then((raw) => {
          setRental((current) => current?.id === rental.id ? mapApiRentalToProduct(raw) : current);
        }).catch(() => {});
      }
      return;
    }

    setSavedRequests(rentalService.loadSubmittedRequests());
    setLatestRequest(res.request);
    setNotes('');
  };

  const isUnavailable = rental.isAvailable === false;
  const codeBadge = rental.categoryCode || rental.serialNumber;
  const whatsappEnquiryUrl = cartService.buildRentalWhatsAppUrl(
    {
      name: rental.name,
      slug: rental.slug,
      categoryCode: rental.categoryCode,
      serialNumber: rental.serialNumber,
    },
    whatsappNumber,
    { size, startDate, endDate },
  );

  return (
    <div className="space-y-12 max-w-7xl mx-auto">
      <nav aria-label="Breadcrumb" className="text-xs text-terracotta flex flex-wrap items-center gap-2">
        <Link to="/" className="inline-flex min-h-[44px] items-center hover:text-primary">
          Home
        </Link>
        <span>/</span>
        <Link to="/rentals" className="inline-flex min-h-[44px] items-center gap-1 hover:text-primary">
          <ArrowLeft className="size-3.5" />
          <span>Rental Rail</span>
        </Link>
        <span>/</span>
        <span className="text-cocoa font-medium">{rental.name}</span>
      </nav>

      <section className="grid gap-10 lg:grid-cols-[1.05fr_0.95fr] items-start">
        {/* Gallery */}
        <div className="space-y-4">
          <ProductImageFrame
            src={rental.images[activeImageIdx] ?? rental.images[0]}
            alt={`${rental.name} view ${activeImageIdx + 1}`}
            ratio="4/5"
            rounded="2xl"
            priority
            className="border border-foreground/15 shadow-xs"
          >
            <button
              type="button"
              onClick={() => setIsViewerOpen(true)}
              aria-label={`View full uncropped image of ${rental.name}`}
              className="absolute inset-0 z-[5] cursor-zoom-in bg-transparent"
            />
            <button
              type="button"
              onClick={() => setIsViewerOpen(true)}
              aria-label="Open full-size image viewer"
              className="absolute bottom-3 right-3 z-10 inline-flex items-center gap-1 rounded-full border border-foreground/15 bg-card/90 px-2.5 py-1.5 text-[0.7rem] font-semibold text-cocoa shadow-xs backdrop-blur-xs transition hover:bg-card"
            >
              <ZoomIn className="size-3.5" />
              <span>View full image</span>
            </button>
          </ProductImageFrame>

          {rental.images.length > 1 && (
            <div className="flex gap-3 overflow-x-auto pb-1">
              {rental.images.map((imgSrc, idx) => (
                <button
                  key={`${rental.id}-thumb-${idx}`}
                  type="button"
                  onClick={() => setActiveImageIdx(idx)}
                  aria-label={`View image ${idx + 1}`}
                  className={
                    activeImageIdx === idx
                      ? 'w-20 shrink-0 overflow-hidden rounded-xl border-2 border-primary bg-tile opacity-100 shadow-xs transition-all'
                      : 'w-20 shrink-0 overflow-hidden rounded-xl border border-foreground/15 bg-tile opacity-70 hover:opacity-100 transition-all'
                  }
                >
                  <ProductImageFrame
                    src={imgSrc}
                    alt=""
                    ratio="4/5"
                    rounded="lg"
                  />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Details + Booking Form */}
        <div className="lg:pl-4 space-y-6">
          <div className="space-y-2 border-b border-foreground/15 pb-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[0.7rem] uppercase tracking-[0.2em] text-terracotta">
                {rental.categoryLabel} · {rental.condition}
              </p>
              {codeBadge && (
                <span className="font-mono text-[0.68rem] font-bold px-2 py-0.5 rounded bg-primary/10 text-primary border border-primary/20">
                  CODE: {codeBadge}
                </span>
              )}
            </div>

            <h1 className="font-display text-3xl sm:text-4xl text-cocoa">{rental.name}</h1>

            <div className="space-y-2 pt-1">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                {getRentalPackageTiers(rental).map((tier) => (
                  <span key={tier.days} className="inline-flex items-baseline gap-1 text-base sm:text-lg font-bold text-destructive tabular-nums">
                    <span>{formatPrice(tier.amount)}</span>
                    <span className="text-xs font-semibold text-cocoa/75">/ {tier.days} days</span>
                  </span>
                ))}
              </div>
              <p className="text-xs text-terracotta">
                Security Deposit (if applicable): {formatPrice(rental.securityDeposit)} ·{' '}
                {isUnavailable ? 'Currently Unavailable' : rental.availabilityLabel}
              </p>
            </div>

            <p className="text-sm leading-relaxed text-foreground/85 pt-2">{rental.description}</p>

            {(rental.measurements || (rental.measurementsData && Object.keys(rental.measurementsData).length > 0)) && (
              <div className="pt-2 text-xs text-cocoa space-y-1">
                <p className="font-semibold uppercase tracking-wider text-terracotta">Measurements</p>
                {rental.measurements && <p>{rental.measurements}</p>}
                {rental.measurementsData && Object.keys(rental.measurementsData).length > 0 && (
                  <p>
                    {Object.entries(rental.measurementsData)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join(' · ')}
                  </p>
                )}
              </div>
            )}
          </div>

          {isUnavailable && (
            <div role="status" className="border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
              This rental piece is currently unavailable for booking requests. Browse other pieces on the{' '}
              <Link to="/rentals" className="underline font-semibold">
                Rental Rail
              </Link>
              .
            </div>
          )}

          <div className="border border-primary/25 bg-accent/50 p-4 space-y-2 text-xs">
            <p className="font-semibold uppercase tracking-wider text-forest-deep">
              Booking Requests and WhatsApp Enquiries
            </p>
            <p className="text-cocoa/85 leading-relaxed">
              Use the form below to submit a booking request, or contact CircleUp on WhatsApp with
              questions. Requests are subject to availability and confirmation. Pick up and return
              rental items in store.
            </p>
            {whatsappEnquiryUrl && (
              <a
                href={whatsappEnquiryUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex w-full items-center justify-center gap-2 bg-[#25D366] hover:bg-[#20bd5a] text-white px-5 py-3 text-xs font-bold uppercase tracking-widest transition-colors shadow-xs"
              >
                <MessageCircle className="size-4" />
                <span>Enquire on WhatsApp</span>
              </a>
            )}
          </div>

          <div className="bg-secondary/70 p-4 space-y-2 text-xs">
            <p className="font-semibold uppercase tracking-wider text-cocoa">
              Unavailable Dates
            </p>
            <p className="text-terracotta leading-relaxed">
              {Array.from(blockedSet).sort().join(', ') || 'No blocked dates'}
            </p>
            <p className="text-foreground/75">
              Allowed duration: {rental.minDays} to {rental.maxDays} days.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="rental-size" className="block text-xs font-semibold uppercase tracking-wider text-cocoa mb-1.5">
                  Size
                </label>
                <select
                  id="rental-size"
                  value={size}
                  onChange={(e) => setSize(e.target.value)}
                  className="w-full border-b border-foreground/30 bg-card/60 px-2 py-2 text-sm text-cocoa focus:border-primary focus:outline-none"
                >
                  {rental.sizes.map((s) => (
                    <option key={s} value={s} className="bg-card text-cocoa">
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <span className="block text-xs font-semibold uppercase tracking-wider text-cocoa mb-1.5">
                  Rental Package Duration
                </span>
                <div className="flex flex-wrap gap-2">
                  {[3, 7, 14].map((days) => (
                    <button
                      key={days}
                      type="button"
                      disabled={days < rental.minDays || days > rental.maxDays}
                      onClick={() => applyDurationPreset(days)}
                      className="border border-foreground/30 px-3 py-1.5 text-xs font-medium text-cocoa hover:border-primary disabled:opacity-35"
                    >
                      {days} days
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="rental-start" className="block text-xs font-semibold uppercase tracking-wider text-cocoa mb-1.5">
                  Start Date
                </label>
                <input
                  id="rental-start"
                  type="date"
                  min={todayIso}
                  value={startDate}
                  onChange={(e) => changeStartDate(e.target.value)}
                  required
                  className="w-full border-b border-foreground/30 bg-transparent py-2 text-sm text-cocoa focus:border-primary focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="rental-end" className="block text-xs font-semibold uppercase tracking-wider text-cocoa mb-1.5">
                  Return Date
                </label>
                <input
                  id="rental-end"
                  type="date"
                  min={addDaysIso(startDate || todayIso, rental.minDays - 1)}
                  max={startDate ? addDaysIso(startDate, rental.maxDays - 1) : undefined}
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  required
                  className="w-full border-b border-foreground/30 bg-transparent py-2 text-sm text-cocoa focus:border-primary focus:outline-none"
                />
              </div>
            </div>

            <div className="border-y border-foreground/15 py-4 space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-terracotta">
                  Rental Fee ({quote.durationDays} day{quote.durationDays === 1 ? '' : 's'}
                  {(quote.durationDays === 3 || quote.durationDays === 7 || quote.durationDays === 14)
                    && rental.durationRates?.[quote.durationDays] !== undefined
                    ? ' package'
                    : ''})
                </span>
                <span className="font-medium tabular-nums">
                  {formatPrice(quote.estimatedRentalFee)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-terracotta">Security Deposit (if applicable)</span>
                <span className="font-medium tabular-nums">
                  {formatPrice(quote.securityDeposit)}
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-foreground/10 font-bold text-cocoa">
                <span>Estimated Initial Payable</span>
                <span className="text-primary tabular-nums">{formatPrice(quote.estimatedTotal)}</span>
              </div>

              {!quote.valid && quote.error && (
                <p className="text-xs font-medium text-destructive pt-1">{quote.error}</p>
              )}
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="rental-name" className="block text-xs font-semibold uppercase tracking-wider text-cocoa mb-1">
                  Your Name
                </label>
                <input
                  id="rental-name"
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Full name"
                  required
                  className="w-full border-b border-foreground/30 bg-transparent py-2 text-sm text-cocoa focus:border-primary focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="rental-phone" className="block text-xs font-semibold uppercase tracking-wider text-cocoa mb-1">
                  Phone / WhatsApp
                </label>
                <input
                  id="rental-phone"
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="+91 98XXXXXXXX"
                  required
                  className="w-full border-b border-foreground/30 bg-transparent py-2 text-sm text-cocoa focus:border-primary focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="rental-notes" className="block text-xs font-semibold uppercase tracking-wider text-cocoa mb-1">
                Event / Fitting Notes (Optional)
              </label>
              <input
                id="rental-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Any fit or in-store pickup timing notes"
                className="w-full border-b border-foreground/30 bg-transparent py-2 text-sm text-cocoa focus:border-primary focus:outline-none"
              />
            </div>

            <div className="text-xs text-foreground/80 space-y-1">
              <p className="font-semibold uppercase tracking-wider text-terracotta">
                Rentals Policy
              </p>
              <ul className="list-disc pl-4 space-y-1">
                {rental.terms.map((term) => (
                  <li key={term}>{term}</li>
                ))}
              </ul>
            </div>

            {formError && (
              <p role="alert" className="text-xs font-medium text-destructive">
                {formError}
              </p>
            )}

            <button
              type="submit"
              disabled={isUnavailable || !quote.valid || submitting}
              className="w-full bg-primary py-3.5 text-xs font-semibold uppercase tracking-widest text-primary-foreground transition-colors hover:bg-forest-deep disabled:opacity-45"
            >
              Submit Rental Booking Request
            </button>
          </form>

          {latestRequest && (
            <div className="border border-primary/40 bg-accent/60 p-4 text-xs space-y-1">
              <p className="font-bold text-primary">
                Rental Booking Request Submitted ({latestRequest.id})
              </p>
              <p className="text-cocoa">
                {latestRequest.rentalProductName} ({latestRequest.size}) · {latestRequest.startDate}{' '}
                to {latestRequest.endDate} ({latestRequest.durationDays} days)
              </p>
              <p className="text-terracotta">
                Estimated total: {formatPrice(latestRequest.estimatedTotal)} (incl. deposit if
                applicable). CircleUp will confirm availability, charges, the deposit if applicable,
                and dates before finalising your booking.
              </p>
            </div>
          )}
        </div>
      </section>

      {savedRequests.length > 0 && (
        <section className="pt-8 border-t border-foreground/15 space-y-4">
          <h2 className="font-display text-2xl text-cocoa">Your Rental Requests</h2>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {savedRequests.map((req) => (
              <div key={req.id} className="border border-foreground/15 bg-card/70 p-4 text-xs space-y-1">
                <p className="font-bold text-cocoa">{req.rentalProductName}</p>
                <p className="text-terracotta">
                  Ref: {req.id} · Size {req.size}
                </p>
                <p className="text-cocoa">
                  {req.startDate} → {req.endDate} ({req.durationDays} days)
                </p>
                <p className="font-semibold text-primary tabular-nums">
                  Est. {formatPrice(req.estimatedTotal)}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}
      <FullImageViewerModal
        isOpen={isViewerOpen}
        onClose={() => setIsViewerOpen(false)}
        title={rental.name}
        images={rental.images.map((url, idx) => ({
          url,
          alt: `${rental.name} view ${idx + 1}`,
        }))}
        activeIndex={activeImageIdx}
        onChangeIndex={setActiveImageIdx}
      />
    </div>
  );
}
