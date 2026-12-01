import { moneyPaiseSchema, rentalDateRangeSchema } from '@circleup/shared';
import type { RentalProduct } from '@/types/storefront';

export function mapApiRentalToProduct(raw: unknown): RentalProduct {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const threeDays = moneyPaiseSchema.safeParse(item.rentalPrice3Days);
  const sevenDays = moneyPaiseSchema.safeParse(item.rentalPrice7Days);
  const fourteenDays = moneyPaiseSchema.safeParse(item.rentalPrice14Days);
  const dailyRatePaise = threeDays.success
    ? Math.round(threeDays.data / 3)
    : moneyPaiseSchema.catch(40000).parse(item.dailyRate);
  const securityDepositPaise = moneyPaiseSchema.catch(150000).parse(item.securityDeposit);

  const images =
    Array.isArray(item.images) && item.images.length > 0
      ? item.images.map(String).filter(Boolean)
      : item.image
        ? [String(item.image)]
        : ['/assets/rtw-3.jpg'];

  return {
    id: String(item.id || item.slug || 'rental-item'),
    name: String(item.name || 'Rental Piece'),
    slug: String(item.slug || 'rental-piece'),
    description: String(item.description || ''),
    images,
    categoryLabel: String(item.categoryLabel || 'Editorial Rental'),
    condition: (item.condition as RentalProduct['condition']) || 'Mint',
    sizes:
      Array.isArray(item.sizes) && item.sizes.length > 0
        ? item.sizes.map(String).filter(Boolean)
        : item.size
          ? [String(item.size)]
          : ['One Size'],
    dailyRate: dailyRatePaise,
    durationRates: {
      3: threeDays.data,
      7: sevenDays.data,
      14: fourteenDays.data,
    },
    securityDeposit: securityDepositPaise,
    minDays: typeof item.minDays === 'number' ? item.minDays : 3,
    maxDays: typeof item.maxDays === 'number' ? item.maxDays : 14,
    unavailableDates: Array.isArray(item.unavailableDates)
      ? item.unavailableDates.map(String)
      : [],
    unavailableRanges: rentalDateRangeSchema.array().catch([]).parse(item.unavailableRanges),
    terms: Array.isArray(item.terms)
      ? item.terms.map(String)
      : [
          'Rentals are available exclusively through WhatsApp enquiries',
          'All rental items must be picked up from and returned to the store',
          'Rental duration, charges, security deposit (if applicable), and return dates will be confirmed over WhatsApp before the booking is finalised',
        ],
    availabilityLabel:
      (item.availabilityLabel as RentalProduct['availabilityLabel']) ||
      (item.isAvailable !== false ? 'Available' : 'Limited Dates'),
    isAvailable: item.isAvailable !== false,
    categoryCode: typeof item.categoryCode === 'string' && item.categoryCode.trim() ? item.categoryCode.trim() : undefined,
    serialNumber: typeof item.serialNumber === 'string' && item.serialNumber.trim() ? item.serialNumber.trim() : undefined,
    measurements: typeof item.measurements === 'string' && item.measurements.trim() ? item.measurements.trim() : undefined,
    measurementsData:
      item.measurementsData && typeof item.measurementsData === 'object'
        ? (item.measurementsData as Record<string, string>)
        : undefined,
  };
}
