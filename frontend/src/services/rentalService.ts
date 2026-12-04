import { RENTAL_PRODUCTS } from '@/data/rentalProducts';
import { rentalBusinessDate } from '@circleup/shared';
import { storefrontApi } from './storefrontApi';
import { ApiClientError } from './apiClient';
import type { RentalProduct, SimulatedRentalRequest } from '@/types/storefront';
import { readStorage, writeStorage } from './storage';

const RENTAL_REQUESTS_KEY = 'circleup_rental_requests_v1';

function parseIsoDay(dayStr: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayStr)) return null;
  const date = new Date(`${dayStr}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === dayStr ? date : null;
}

export interface RentalQuoteResult {
  valid: boolean;
  error?: string;
  durationDays: number;
  estimatedRentalFee: number;
  securityDeposit: number;
  estimatedTotal: number;
  conflictingDates: string[];
}

export interface RentalPackageTier {
  days: number;
  amount: number;
}

export function getRentalPackageTiers(
  product: Pick<RentalProduct, 'durationRates' | 'dailyRate' | 'minDays'>,
): RentalPackageTier[] {
  const configured: RentalPackageTier[] = [];
  for (const days of [3, 7, 14] as const) {
    const amount = product.durationRates?.[days];
    if (typeof amount === 'number' && amount > 0) {
      configured.push({ days, amount });
    }
  }
  if (configured.length > 0) return configured;
  const minDays = Math.max(product.minDays || 3, 1);
  return [{ days: minDays, amount: product.dailyRate * minDays }];
}

let rentalCache: RentalProduct[] = [...RENTAL_PRODUCTS];

export const rentalService = {
  getAllRentalProducts(): RentalProduct[] {
    return rentalCache;
  },

  setRentalProducts(products: RentalProduct[]): void {
    rentalCache = [...products];
  },

  clearCatalog(): void {
    rentalCache = [];
  },

  loadSubmittedRequests(): SimulatedRentalRequest[] {
    const data = readStorage<SimulatedRentalRequest[]>(RENTAL_REQUESTS_KEY, []);
    return Array.isArray(data) ? data : [];
  },

  evaluateQuote(
    product: RentalProduct,
    startDate: string,
    endDate: string,
    blockedOverride?: Set<string>,
  ): RentalQuoteResult {
    const start = parseIsoDay(startDate);
    const end = parseIsoDay(endDate);
    const todayIso = rentalBusinessDate();

    if (!start || !end) {
      return {
        valid: false,
        error: 'Select both a valid start date and return date.',
        durationDays: 0,
        estimatedRentalFee: 0,
        securityDeposit: product.securityDeposit,
        estimatedTotal: 0,
        conflictingDates: [],
      };
    }

    if (startDate < todayIso) {
      return {
        valid: false,
        error: 'Start date cannot be in the past.',
        durationDays: 0,
        estimatedRentalFee: 0,
        securityDeposit: product.securityDeposit,
        estimatedTotal: 0,
        conflictingDates: [],
      };
    }

    if (end < start) {
      return {
        valid: false,
        error: 'Return date must be on or after the start date.',
        durationDays: 0,
        estimatedRentalFee: 0,
        securityDeposit: product.securityDeposit,
        estimatedTotal: 0,
        conflictingDates: [],
      };
    }

    const durationDays = (end.getTime() - start.getTime()) / 86_400_000 + 1;

    if (durationDays < product.minDays) {
      return {
        valid: false,
        error: `Minimum rental duration for this piece is ${product.minDays} days.`,
        durationDays,
        estimatedRentalFee: durationDays * product.dailyRate,
        securityDeposit: product.securityDeposit,
        estimatedTotal: durationDays * product.dailyRate + product.securityDeposit,
        conflictingDates: [],
      };
    }

    if (durationDays > product.maxDays) {
      return {
        valid: false,
        error: `Maximum rental duration for this piece is ${product.maxDays} days.`,
        durationDays,
        estimatedRentalFee: durationDays * product.dailyRate,
        securityDeposit: product.securityDeposit,
        estimatedTotal: durationDays * product.dailyRate + product.securityDeposit,
        conflictingDates: [],
      };
    }

    const blocked = blockedOverride ?? new Set(product.unavailableDates);
    const days = Array.from({ length: durationDays }, (_, index) =>
      new Date(start.getTime() + index * 86_400_000).toISOString().slice(0, 10));
    const conflictingDates = days.filter((day) => blocked.has(day)
      || product.unavailableRanges?.some(({ startDate, endDate }) => startDate <= day && day <= endDate));
    const estimatedRentalFee = durationDays === 3 || durationDays === 7 || durationDays === 14
      ? product.durationRates?.[durationDays] ?? durationDays * product.dailyRate
      : durationDays * product.dailyRate;
    const estimatedTotal = estimatedRentalFee + product.securityDeposit;

    if (conflictingDates.length > 0) {
      return {
        valid: false,
        error: `Selected range includes unavailable dates: ${conflictingDates.join(', ')}.`,
        durationDays,
        estimatedRentalFee,
        securityDeposit: product.securityDeposit,
        estimatedTotal,
        conflictingDates,
      };
    }

    return {
      valid: true,
      durationDays,
      estimatedRentalFee,
      securityDeposit: product.securityDeposit,
      estimatedTotal,
      conflictingDates: [],
    };
  },

  async submitBookingRequest(params: {
    product: RentalProduct;
    size: string;
    startDate: string;
    endDate: string;
    customerName: string;
    customerPhone: string;
    notes?: string;
  }): Promise<{ request?: SimulatedRentalRequest; error?: string; code?: string }> {
    const quote = this.evaluateQuote(params.product, params.startDate, params.endDate);
    if (!quote.valid) {
      return { error: quote.error || 'Invalid rental dates.' };
    }

    try {
      const persisted = await storefrontApi.submitRentalRequest({
          rentalProductId: params.product.id,
          rentalProductName: params.product.name,
          size: params.size,
          startDate: params.startDate,
          endDate: params.endDate,
          durationDays: quote.durationDays,
          estimatedRentalFee: quote.estimatedRentalFee,
          securityDeposit: quote.securityDeposit,
          estimatedTotal: quote.estimatedTotal,
          customerName: params.customerName,
          customerPhone: params.customerPhone,
          notes: params.notes,
      });
      writeStorage(RENTAL_REQUESTS_KEY, [persisted, ...this.loadSubmittedRequests().filter((request) => request.id !== persisted.id)]);
      return { request: persisted };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : 'Could not submit your rental request.',
        code: error instanceof ApiClientError ? error.code : undefined,
      };
    }
  },
};

