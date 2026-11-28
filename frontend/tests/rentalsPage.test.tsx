import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { storefrontApi } from '../src/services/storefrontApi';
import { RentalsPage } from '../src/features/public/RentalsPage';

describe('RentalsPage (Rental Rail) Storefront Rendering', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('renders available rental items returned from the API instead of the empty state', async () => {
    vi.spyOn(storefrontApi, 'getRentals').mockResolvedValue([
      {
        id: 'rental-1',
        name: 'Emerald Velvet Co-Ord',
        slug: 'emerald-velvet-co-ord',
        category: 'rentals',
        image: '/assets/rtw-3.jpg',
        rentalPrice3Days: 150000,
        rentalPrice7Days: 270000,
        rentalPrice14Days: 450000,
        securityDeposit: 75000,
        condition: 'Mint',
        size: 'M',
        isAvailable: true,
        description: 'Editorial occasion co-ord set.',
        unavailableDates: [],
      },
    ]);

    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <RentalsPage />
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    expect(host.textContent).toContain('Emerald Velvet Co-Ord');
    expect(host.textContent).not.toContain('No rental items available');
    root.unmount();
  });

  it('renders the empty state only when the API genuinely returns zero rental items', async () => {
    vi.spyOn(storefrontApi, 'getRentals').mockResolvedValue([]);

    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <RentalsPage />
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    expect(host.textContent).toContain('No rental items available');
    root.unmount();
  });

  it('distinguishes API fetch failure from an empty catalog', async () => {
    vi.spyOn(storefrontApi, 'getRentals').mockRejectedValue(new Error('Service unavailable'));

    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <RentalsPage />
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    expect(host.textContent).not.toContain('No rental items available');
    expect(host.textContent).toContain('rental items');
    root.unmount();
  });
});
