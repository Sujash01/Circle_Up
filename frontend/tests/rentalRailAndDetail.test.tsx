import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { storefrontApi } from '../src/services/storefrontApi';
import { ApiClientError } from '../src/services/apiClient';
import { rentalService } from '../src/services/rentalService';
import { mapApiRentalToProduct } from '../src/services/rentalMappers';
import { rentalBusinessDate } from '@circleup/shared';
import * as storefrontSettings from '../src/services/storefrontSettingsService';
import { RentalsPage } from '../src/features/public/RentalsPage';
import { RentalDetailPage } from '../src/features/public/RentalDetailPage';

const sampleApiRental = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Archival Wool Blazer',
  slug: 'archival-wool-blazer',
  category: 'rentals',
  categoryCode: '1704(DB)',
  serialNumber: 'R-001',
  image: 'https://example.com/blazer-1.jpg',
  images: [
    'https://example.com/blazer-1.jpg',
    'https://example.com/blazer-2.jpg',
    'https://example.com/blazer-3.jpg',
    'https://example.com/blazer-4.jpg',
  ],
  rentalPrice3Days: 120000,
  rentalPrice7Days: 210000,
  rentalPrice14Days: 360000,
  securityDeposit: 150000,
  condition: 'Mint',
  size: 'M',
  sizes: ['S', 'M'],
  isAvailable: true,
  description: 'Tailored archival blazer for shoots and events.',
  unavailableDates: [],
};

describe('Rental Rail & Rental Detail UX', () => {
  it('quotes inclusive dates, exact package paise, and blocks server ranges outside the displayed calendar', () => {
    const product = mapApiRentalToProduct({
      ...sampleApiRental, rentalPrice3Days: 4321, rentalPrice7Days: 9123, securityDeposit: 2345,
      unavailableRanges: [{ startDate: '2099-03-07', endDate: '2099-03-10' }],
    });
    expect(rentalBusinessDate(new Date('2026-11-29T18:30:00Z'))).toBe('2026-11-30');
    expect(rentalService.evaluateQuote(product, '2099-02-30', '2099-03-03').valid).toBe(false);
    expect(rentalService.evaluateQuote(product, '2099-02-26', '2099-03-04')).toMatchObject({
      valid: true, durationDays: 7, estimatedRentalFee: 9123, estimatedTotal: 11468,
    });
    expect(rentalService.evaluateQuote(product, '2099-03-03', '2099-03-06')).toMatchObject({
      valid: true, durationDays: 4, estimatedRentalFee: 5760, estimatedTotal: 8105,
    });
    expect(rentalService.evaluateQuote(product, '2099-03-05', '2099-03-07')).toMatchObject({
      valid: false, conflictingDates: ['2099-03-07'],
    });
    expect(rentalService.evaluateQuote(product, '2099-03-01', '2099-05-01').durationDays).toBe(62);
  });
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('RentalsPage renders a clean grid where each card has ONE cover img, non-overlapping code badge, no clipped button, and links to /rentals/:slug', async () => {
    vi.spyOn(storefrontApi, 'getRentals').mockResolvedValue([sampleApiRental as never]);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/rentals']}>
          <RentalsPage />
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const cardLink = container.querySelector('a[href="/rentals/archival-wool-blazer"]') as HTMLAnchorElement | null;
    expect(cardLink).not.toBeNull();

    // Exactly ONE <img> inside the card (no 2x2 collage)
    const cardImages = cardLink!.querySelectorAll('img');
    expect(cardImages.length).toBe(1);
    expect(cardImages[0]!.getAttribute('src')).toBe('https://example.com/blazer-1.jpg');
    expect(cardImages[0]!.className).toContain('object-cover');
    expect(cardImages[0]!.className).not.toContain('object-contain');

    // No master-detail booking form or clipped card <button> on the list page
    expect(container.querySelector('form')).toBeNull();
    expect(cardLink!.closest('button')).toBeNull();

    // Code badge is outside the image frame (not overlapping inside the image container)
    const imgFrame = cardImages[0]!.parentElement!;
    expect(imgFrame.textContent).not.toContain('1704(DB)');
    expect(cardLink!.textContent).toContain('1704(DB)');

    await act(async () => root.unmount());
    container.remove();
  });

  it('RentalDetailPage renders gallery with thumbnails + booking form and validates/submits', async () => {
    vi.spyOn(storefrontApi, 'getRentalByIdentifier').mockResolvedValue(sampleApiRental as never);
    vi.spyOn(storefrontSettings, 'useStorefrontSettings').mockReturnValue({
      whatsappNumber: '+916280746336',
    } as ReturnType<typeof storefrontSettings.useStorefrontSettings>);
    const submitSpy = vi.spyOn(rentalService, 'submitBookingRequest').mockResolvedValue({
      request: {
        id: 'req-1',
        rentalProductId: sampleApiRental.id,
        rentalProductName: sampleApiRental.name,
        size: 'M',
        startDate: '2026-12-01',
        endDate: '2026-12-03',
        durationDays: 3,
        estimatedRentalFee: 120000,
        securityDeposit: 150000,
        estimatedTotal: 270000,
        customerName: 'Asha',
        customerPhone: '+919876543210',
        createdAt: '2026-11-29T00:00:00Z',
      },
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/rentals/archival-wool-blazer']}>
          <Routes>
            <Route path="/rentals/:slug" element={<RentalDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const mainImg = container.querySelector('img[alt="Archival Wool Blazer view 1"]') as HTMLImageElement | null;
    expect(mainImg).not.toBeNull();
    expect(mainImg!.className).toContain('object-cover');

    const thumbButtons = container.querySelectorAll('button[aria-label^="View image "]');
    expect(thumbButtons.length).toBe(4);

    const form = container.querySelector('form') as HTMLFormElement | null;
    expect(form).not.toBeNull();
    expect(form!.querySelector('button[type="submit"]')?.textContent).toContain('Submit Rental Booking Request');
    const whatsappLink = container.querySelector<HTMLAnchorElement>('a[href^="https://wa.me/"]')!;
    expect(whatsappLink.textContent).toContain('Enquire on WhatsApp');
    whatsappLink.addEventListener('click', (event) => event.preventDefault(), { once: true });
    act(() => whatsappLink.click());
    expect(submitSpy).not.toHaveBeenCalled();

    // Validation on empty name
    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(container.textContent).toContain('Please enter your name');
    expect(submitSpy).not.toHaveBeenCalled();

    // Valid submission
    const nameInput = container.querySelector('#rental-name') as HTMLInputElement;
    const phoneInput = container.querySelector('#rental-phone') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(nameInput, 'Asha Rao');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(phoneInput, '+919876543210');
      phoneInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Rental Booking Request Submitted (req-1)');

    await act(async () => root.unmount());
    container.remove();
  });

  it('RentalDetailPage renders 404 state for an unknown slug', async () => {
    vi.spyOn(storefrontApi, 'getRentalByIdentifier').mockRejectedValue(
      new ApiClientError('Rental item not found.', 404, 'RENTAL_NOT_FOUND'),
    );

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/rentals/non-existent-piece']}>
          <Routes>
            <Route path="/rentals/:slug" element={<RentalDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Rental piece not found');
    expect(container.querySelector('a[href="/rentals"]')).not.toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });

  it('F1: detects 404 via ApiClientError.statusCode even when message does not contain "not found"', async () => {
    vi.spyOn(storefrontApi, 'getRentalByIdentifier').mockRejectedValue(
      new ApiClientError('HTTP 404 resource missing', 404, 'HTTP_404'),
    );

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/rentals/missing-slug']}>
          <Routes>
            <Route path="/rentals/:slug" element={<RentalDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Rental piece not found');

    await act(async () => root.unmount());
    container.remove();
  });

  it('F3: resets startDate, endDate, and notes when navigating between rental slugs', async () => {
    const secondRental = {
      ...sampleApiRental,
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Silk Occasion Saree',
      slug: 'silk-occasion-saree',
      sizes: ['Free Size'],
    };

    vi.spyOn(storefrontApi, 'getRentalByIdentifier').mockImplementation(async (id) =>
      id === 'silk-occasion-saree' ? (secondRental as never) : (sampleApiRental as never),
    );

    const { useNavigate } = await import('react-router-dom');
    let navFn: ((to: string) => void) | null = null;
    function NavHelper() {
      navFn = useNavigate();
      return null;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/rentals/archival-wool-blazer']}>
          <NavHelper />
          <Routes>
            <Route path="/rentals/:slug" element={<RentalDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const startInput = container.querySelector('#rental-start') as HTMLInputElement;
    const endInput = container.querySelector('#rental-end') as HTMLInputElement;
    const notesInput = container.querySelector('#rental-notes') as HTMLInputElement;
    const defaultStart = startInput.value;
    const defaultEnd = endInput.value;

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(startInput, '2026-12-20');
      startInput.dispatchEvent(new Event('change', { bubbles: true }));
      setter.call(endInput, '2026-12-24');
      endInput.dispatchEvent(new Event('change', { bubbles: true }));
      setter.call(notesInput, 'Need sleeves pinned');
      notesInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    expect((container.querySelector('#rental-notes') as HTMLInputElement).value).toBe('Need sleeves pinned');

    await act(async () => {
      navFn!('/rentals/silk-occasion-saree');
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Silk Occasion Saree');
    expect((container.querySelector('#rental-start') as HTMLInputElement).value).toBe(defaultStart);
    expect((container.querySelector('#rental-end') as HTMLInputElement).value).toBe(defaultEnd);
    expect((container.querySelector('#rental-notes') as HTMLInputElement).value).toBe('');

    await act(async () => root.unmount());
    container.remove();
  });

  it('blocks submission for unavailable item, ignores stale slug response, and calculates 233.33 x 3 rounding + deposit total', async () => {
    const unavailableRental = { ...sampleApiRental, isAvailable: false };
    vi.spyOn(storefrontApi, 'getRentalByIdentifier').mockResolvedValueOnce(unavailableRental as never);
    const submitSpy = vi.spyOn(rentalService, 'submitBookingRequest');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/rentals/archival-wool-blazer']}>
          <Routes>
            <Route path="/rentals/:slug" element={<RentalDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(submitSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('currently unavailable');
    await act(async () => root.unmount());
    container.remove();

    // Stale-slug response ignored after navigating + 70000 / 3 = 23333/day x 3 = 70000 + 150000 deposit = 220000
    let resolveSlow!: (v: unknown) => void;
    const slowPromise = new Promise((r) => {
      resolveSlow = r;
    });
    const fastRental = {
      ...sampleApiRental,
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Fast Jacket',
      slug: 'fast-jacket',
      rentalPrice3Days: 70000, // 23333 paise/day -> ₹233.33/day, 3-day total ₹700
      securityDeposit: 150000, // ₹1,500
    };

    vi.spyOn(storefrontApi, 'getRentalByIdentifier').mockImplementation((slug) =>
      slug === 'slow-item' ? slowPromise : Promise.resolve(fastRental),
    );

    const { useNavigate } = await import('react-router-dom');
    let navFn: ((to: string) => void) | null = null;
    function NavHelper() {
      navFn = useNavigate();
      return null;
    }

    const raceContainer = document.createElement('div');
    document.body.appendChild(raceContainer);
    const raceRoot = createRoot(raceContainer);

    await act(async () => {
      raceRoot.render(
        <MemoryRouter initialEntries={['/rentals/slow-item']}>
          <NavHelper />
          <Routes>
            <Route path="/rentals/:slug" element={<RentalDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    await act(async () => {
      navFn!('/rentals/fast-jacket');
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(raceContainer.textContent).toContain('Fast Jacket');
    // Resolve stale request after navigation
    await act(async () => {
      resolveSlow(sampleApiRental);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(raceContainer.textContent).toContain('Fast Jacket');
    expect(raceContainer.textContent).not.toContain('Archival Wool Blazer');
    // 3-day fee uses ₹700 (70000 paise) + ₹1,500 deposit = ₹2,200
    expect(raceContainer.textContent).toContain('₹700');
    expect(raceContainer.textContent).toContain('₹1,500');
    expect(raceContainer.textContent).toContain('₹2,200');

    await act(async () => raceRoot.unmount());
    raceContainer.remove();
  });

  it('RentalDetailPage renders light cream storefront surfaces without dark-mode overrides', async () => {
    vi.spyOn(storefrontApi, 'getRentalByIdentifier').mockResolvedValue(sampleApiRental as never);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/rentals/archival-wool-blazer']}>
          <Routes>
            <Route path="/rentals/:slug" element={<RentalDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const selectEl = container.querySelector('#rental-size') as HTMLSelectElement | null;
    expect(selectEl).not.toBeNull();
    expect(selectEl!.className).toContain('bg-card/60');
    expect(selectEl!.className).toContain('text-cocoa');
    expect(container.querySelector('.dark')).toBeNull();
    expect(container.querySelector('.bg-black')).toBeNull();
    expect(container.textContent).toContain('Requests are subject to availability and confirmation');
    expect(container.textContent).toContain('rental items in store');
    expect(container.textContent).not.toContain('prepaid protective garment bag');

    await act(async () => root.unmount());
    container.remove();
  });
});
