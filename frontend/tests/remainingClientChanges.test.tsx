import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SIZE_CHARTS, eventEntryLabel, eventTypeLabels, resolveSizeChartForCategory } from '@circleup/shared';
import { HomePage } from '../src/features/public/HomePage';
import { EventsPage } from '../src/features/public/EventsPage';
import { AboutPage } from '../src/features/public/AboutPage';
import { RentalsPage } from '../src/features/public/RentalsPage';
import { RentalDetailPage } from '../src/features/public/RentalDetailPage';
import CollectionsPage from '../src/admin/pages/CollectionsPage';
import RentalsEventsPage from '../src/admin/pages/RentalsEventsPage';
import { AdminToastProvider } from '../src/admin/context/AdminToastContext';
import { adminApi } from '../src/admin/services/adminApi';
import { parseEventDateAndTime, formatEventDateLabel, storefrontApi } from '../src/services/storefrontApi';
import { thriftCrewPhotos } from '../src/data/thriftCrewPhotos';
import { getRentalPackageTiers } from '../src/services/rentalService';

vi.mock('../src/admin/context/AdminAuthContext', () => ({
  useAdminAuth: () => ({
    isOwner: true,
    hasPermission: () => true,
  }),
}));

vi.mock('../src/context/StoreContext', () => ({
  useStore: () => ({
    isWishlisted: () => false,
    toggleWishlist: vi.fn(),
    addToCart: vi.fn(),
    totals: { itemCount: 0, subtotal: 0 },
    wishlistIds: [],
    openSearch: vi.fn(),
  }),
}));

describe('Remaining client requirements regression coverage', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders updated Homepage community copy, crew people photos, and propagates custom category tile images without worldSocial srcSet', async () => {
    vi.spyOn(storefrontApi, 'getHomepage').mockResolvedValue({
      chestPicks: [],
      collections: { readyToWear: [], handbags: [], freshFinds: [], curatedThrifted: [], winter: [] },
      categoryTiles: [
        { to: '/rentals', title: 'Rentals', note: 'Wear for an occasion', img: 'https://cdn.example.com/custom-rentals.webp', alt: 'Custom Rentals Photo' },
        { to: '/thrifted-treasure', title: 'Small Finds', note: 'Archive finds', img: '/assets/hero-detail-1.webp', alt: 'Small Finds' },
        { to: '/accessories', title: 'Accessories', note: 'Bags and scarves', img: 'https://cdn.example.com/custom-acc.webp', alt: 'Custom Accessories Photo' },
        { to: '/events', title: 'Social Circle', note: 'Store sales and community days', img: 'https://cdn.example.com/custom-social.webp', alt: 'Custom Social Photo' },
      ],
      marqueePhrases: ['Circular fashion'],
      announcementText: '',
      siteSettings: {
        storeAddress: 'CircleUp Studio',
        contactEmail: 'hello@circleup.in',
        contactPhone: '+91 9876543210',
        whatsappNumber: '919876543210',
        contentVersion: 1,
      },
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <HomePage />
        </MemoryRouter>,
      );
    });

    const community = host.querySelector('#community');
    expect(community?.textContent).toContain('Join Our Community and Store Events');
    expect(community?.textContent).not.toContain('Offline');

    const communityImgs = Array.from(community?.querySelectorAll('img') ?? []);
    expect(communityImgs.length).toBe(2);
    expect(communityImgs.some((img) => img.getAttribute('src')?.includes('community-store-browsing'))).toBe(true);
    expect(communityImgs.some((img) => img.getAttribute('src')?.includes('community-rooftop-crew'))).toBe(true);
    expect(thriftCrewPhotos[0]?.preview).toContain('community-store-browsing');
    expect(thriftCrewPhotos[1]?.preview).toContain('community-rooftop-crew');

    const worlds = host.querySelector('#worlds');
    const socialImg = worlds?.querySelector('img[alt="Custom Social Photo"]');
    expect(socialImg?.getAttribute('src')).toBe('https://cdn.example.com/custom-social.webp');
    expect(socialImg?.getAttribute('srcset')).toBeNull();

    await act(async () => root.unmount());
    host.remove();
  });

  it('parses and formats edited event date timings consistently and supports Sale + Free Event labels', async () => {
    expect(eventTypeLabels.COMMUNITY_EVENT).toBe('Community Event');
    expect(eventTypeLabels.SALE).toBe('Sale');
    expect(eventEntryLabel(true, null)).toBe('Free Event');

    expect(parseEventDateAndTime('Saturday, 28 Nov 2026 · 11:00 AM - 6:00 PM')).toEqual({
      date: 'Saturday, 28 Nov 2026',
      time: '11:00 AM - 6:00 PM',
    });
    expect(parseEventDateAndTime('Sunday, 6 Dec 2026 - 2:00 PM - 5:00 PM')).toEqual({
      date: 'Sunday, 6 Dec 2026',
      time: '2:00 PM - 5:00 PM',
    });
    expect(formatEventDateLabel('Sunday, 6 Dec 2026', '2:00 PM - 5:00 PM')).toBe(
      'Sunday, 6 Dec 2026 · 2:00 PM - 5:00 PM',
    );

    vi.spyOn(storefrontApi, 'getEvents').mockResolvedValue([
      {
        id: 'evt-sale-1',
        title: 'Studio Pop-Up Sale',
        description: 'Seasonal archive sale.',
        fullDetails: 'Shop online and in-studio.',
        date: 'Sunday, 6 Dec 2026',
        time: '2:00 PM - 5:00 PM',
        location: 'CircleUp Studio',
        image: '/assets/lookbook.webp',
        spotsLabel: 'Sale · Free Event · 30 Spots',
        highlights: [],
      },
    ]);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <EventsPage />
        </MemoryRouter>,
      );
    });

    expect(host.textContent).toContain('Sale · Free Event · 30 Spots');
    expect(host.textContent).toContain('Sunday, 6 Dec 2026');
    expect(host.textContent).toContain('2:00 PM - 5:00 PM');

    await act(async () => root.unmount());
    host.remove();
  });

  it('keeps New Arrivals and Fresh Finds links separated and updates AboutPage Fresh Finds link to /brand-new', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <AboutPage />
        </MemoryRouter>,
      );
    });

    const freshFindsLink = Array.from(host.querySelectorAll('a')).find((a) =>
      a.textContent?.includes('Browse Fresh Finds'),
    );
    expect(freshFindsLink?.getAttribute('href')).toBe('/brand-new');

    await act(async () => root.unmount());
    host.remove();
  });

  it('includes Length on tops, blazers, skirts, dresses and Hip on dresses and bodysuits', () => {
    expect(SIZE_CHARTS['top-bralette']?.dimensions).toContain('Length');
    expect(SIZE_CHARTS['women-blazer']?.dimensions).toContain('Length');
    expect(SIZE_CHARTS['skirt']?.dimensions).toContain('Length');
    expect(SIZE_CHARTS['skirt']?.dimensions).toContain('Hip');
    expect(SIZE_CHARTS['mens-pants']?.dimensions).toContain('Length');
    expect(SIZE_CHARTS['dress']?.dimensions).toContain('Length');
    expect(SIZE_CHARTS['dress']?.dimensions).toContain('Hip');

    expect(resolveSizeChartForCategory('bodysuit')?.id).toBe('dress');
    expect(resolveSizeChartForCategory('bodysuit')?.dimensions).toEqual(
      expect.arrayContaining(['Hip', 'Length']),
    );
    expect(resolveSizeChartForCategory('womens-bottomwear')?.dimensions).toEqual(
      expect.arrayContaining(['Waist', 'Hip', 'Length']),
    );
  });

  it('removes per-day rate labels from RentalsPage and RentalDetailPage while keeping package pricing', async () => {
    const mockRentalApiRow = {
      id: 'rent-pkg-1',
      name: 'Silk Evening Gown',
      slug: 'silk-evening-gown',
      category: 'Dresses',
      image: '/assets/rtw-3.webp',
      images: ['/assets/rtw-3.webp'],
      rentalPrice3Days: 80000,
      rentalPrice7Days: 140000,
      rentalPrice14Days: 220000,
      securityDeposit: 150000,
      condition: 'Mint',
      size: 'M',
      isAvailable: true,
      description: 'Formal silk gown.',
      unavailableDates: [],
    };

    expect(
      getRentalPackageTiers({
        durationRates: { 3: 80000, 7: 140000, 14: 220000 },
        dailyRate: 80000,
        minDays: 3,
      }),
    ).toEqual([
      { days: 3, amount: 80000 },
      { days: 7, amount: 140000 },
      { days: 14, amount: 220000 },
    ]);

    vi.spyOn(storefrontApi, 'getRentals').mockResolvedValue([mockRentalApiRow]);

    const listHost = document.createElement('div');
    document.body.appendChild(listHost);
    const listRoot = createRoot(listHost);

    await act(async () => {
      listRoot.render(
        <MemoryRouter>
          <RentalsPage />
        </MemoryRouter>,
      );
    });

    expect(listHost.textContent).toContain('From ₹800 / 3 days');
    expect(listHost.textContent).not.toContain('/ day');

    await act(async () => listRoot.unmount());
    listHost.remove();

    vi.spyOn(storefrontApi, 'getRentalByIdentifier').mockResolvedValue(mockRentalApiRow);

    const detailHost = document.createElement('div');
    document.body.appendChild(detailHost);
    const detailRoot = createRoot(detailHost);

    await act(async () => {
      detailRoot.render(
        <MemoryRouter initialEntries={['/rentals/silk-evening-gown']}>
          <Routes>
            <Route path="/rentals/:slug" element={<RentalDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    expect(detailHost.textContent).toContain('₹800');
    expect(detailHost.textContent).toContain('/ 3 days');
    expect(detailHost.textContent).toContain('/ 7 days');
    expect(detailHost.textContent).toContain('/ 14 days');
    expect(detailHost.textContent).not.toContain('/ day');

    await act(async () => detailRoot.unmount());
    detailHost.remove();
  });

  it('supports independent image uploads and persistent save per category tile in CollectionsPage', async () => {
    vi.spyOn(adminApi, 'getSettings').mockResolvedValue({
      categoryTiles: [
        { to: '/rentals', title: 'Rentals', note: 'Wear for an occasion', img: '/assets/rtw-3.webp', alt: 'Rentals alt' },
        { to: '/thrifted-treasure', title: 'Small Finds', note: 'Archive finds', img: '/assets/hero-detail-1.webp', alt: 'Small Finds alt' },
        { to: '/accessories', title: 'Accessories', note: 'Bags and scarves', img: '/assets/bag-3.webp', alt: 'Accessories alt' },
        { to: '/events', title: 'Social Circle', note: 'Store sales and community days', img: '/assets/world-social-circle.webp', alt: 'Social alt' },
      ],
    } as Awaited<ReturnType<typeof adminApi.getSettings>>);
    const uploadSpy = vi.spyOn(adminApi, 'uploadMedia').mockResolvedValue([
      {
        original: 'https://cdn.example.com/social-orig.webp',
        w1600: 'https://cdn.example.com/social-1600.webp',
        w800: 'https://cdn.example.com/social-800.webp',
        w400: 'https://cdn.example.com/social-400.webp',
        hash: 'mock-hash',
      },
    ]);
    const updateSpy = vi.spyOn(adminApi, 'updateSettings').mockResolvedValue({} as never);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <AdminToastProvider>
          <CollectionsPage />
        </AdminToastProvider>,
      );
    });

    const uploadInput = host.querySelector('#tile-img-upload-3') as HTMLInputElement;
    expect(uploadInput).not.toBeNull();
    const file = new File(['mock'], 'social.webp', { type: 'image/webp' });
    Object.defineProperty(uploadInput, 'files', { value: [file], configurable: true });
    await act(async () => {
      uploadInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(uploadSpy).toHaveBeenCalledWith([file], 'general');
    const urlInput3 = host.querySelector('#tile-img-url-3') as HTMLInputElement;
    expect(urlInput3.value).toBe('https://cdn.example.com/social-800.webp');
    expect((host.querySelector('#tile-img-url-0') as HTMLInputElement).value).toBe('/assets/rtw-3.webp');

    const saveBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Save All Tiles'),
    );
    await act(async () => {
      saveBtn?.click();
    });

    expect(updateSpy).toHaveBeenCalledWith({
      categoryTiles: expect.arrayContaining([
        expect.objectContaining({ to: '/events', img: 'https://cdn.example.com/social-800.webp' }),
      ]),
    });

    await act(async () => root.unmount());
    host.remove();
  });

  it('edits events with separate Event Date & Timing, Sale type, and Free Event / Paid Event validation', async () => {
    vi.spyOn(adminApi, 'getRentals').mockResolvedValue([]);
    vi.spyOn(adminApi, 'getRentalBookings').mockResolvedValue({ data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 1 } });
    vi.spyOn(adminApi, 'getEvents').mockResolvedValue([
      {
        id: 'evt-1',
        title: 'Holiday Rack',
        date: 'Saturday, 28 Nov 2026 · 11:00 AM - 6:00 PM',
        location: 'CircleUp Studio',
        description: 'Open studio event',
        type: 'OFFLINE_SALE',
        isFreeEntry: true,
        entryFeePaise: null,
        capacity: 50,
        registeredCount: 2,
        isRegistrationOpen: true,
      },
    ]);
    const updateEventSpy = vi.spyOn(adminApi, 'updateEvent').mockImplementation(async (id, payload) => ({
      id,
      title: payload.title,
      date: payload.date,
      location: payload.location,
      description: payload.description,
      type: payload.type ?? 'SALE',
      isFreeEntry: payload.isFreeEntry,
      entryFeePaise: payload.entryFeePaise,
      capacity: payload.capacity ?? undefined,
      registeredCount: 2,
      isRegistrationOpen: payload.isRegistrationOpen ?? true,
    }));

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <AdminToastProvider>
          <RentalsEventsPage />
        </AdminToastProvider>,
      );
    });

    const eventsTab = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Community Events'),
    );
    await act(async () => {
      eventsTab?.click();
    });

    const editBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Edit'),
    );
    await act(async () => {
      editBtn?.click();
    });

    const dateInput = host.querySelector('#event-date-input') as HTMLInputElement;
    const timeInput = host.querySelector('#event-time-input') as HTMLInputElement;
    const typeSelect = host.querySelector('#event-type') as HTMLSelectElement;
    const feeSelect = host.querySelector('select[aria-label="Event Fee"]') as HTMLSelectElement;

    expect(dateInput.value).toBe('Saturday, 28 Nov 2026');
    expect(timeInput.value).toBe('11:00 AM - 6:00 PM');
    expect(typeSelect.value).toBe('SALE');
    expect(Array.from(typeSelect.options).map((o) => o.text)).toEqual(
      expect.arrayContaining(['Community Event', 'Sale']),
    );
    expect(Array.from(typeSelect.options).map((o) => o.text).join(' ')).not.toContain('Offline');
    expect(Array.from(feeSelect.options).map((o) => o.text)).toEqual(['Free Event', 'Paid Event']);

    const setInput = (el: HTMLInputElement, val: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    await act(async () => {
      setInput(timeInput, '12:00 PM - 7:30 PM');
    });

    await act(async () => {
      const form = host.querySelector('form') as HTMLFormElement;
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(updateEventSpy).toHaveBeenCalledWith(
      'evt-1',
      expect.objectContaining({
        date: 'Saturday, 28 Nov 2026 · 12:00 PM - 7:30 PM',
        type: 'SALE',
        isFreeEntry: true,
        entryFeePaise: null,
      }),
    );

    await act(async () => root.unmount());
    host.remove();
  });
});
