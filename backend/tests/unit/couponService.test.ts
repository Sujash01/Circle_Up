import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  coupon: null as Record<string, unknown> | null,
  promotions: [] as Array<Record<string, unknown>>,
  quote: vi.fn(),
  settings: {
    announcementText: 'Free plastic-free packaging',
    announcementLink: '/new-arrivals',
    isAnnouncementActive: true,
    announcementCouponCode: '',
    announcementStartsAt: null as string | null,
    announcementEndsAt: null as string | null,
    isWhatsappVerified: false,
    whatsappNumber: '',
  },
  failure: null as Error | null,
}));
vi.mock('../../src/repositories/coupon.repository.js', () => ({
  couponRepository: {
    findByCode: async () => {
      if (state.failure) throw state.failure;
      return state.coupon;
    },
    listPromotions: async () => {
      if (state.failure) throw state.failure;
      return state.promotions;
    },
    quote: state.quote,
  },
}));
vi.mock('../../src/repositories/settings.repository.js', () => ({
  getConfiguredWhatsappNumber: () => '',
  settingsRepository: {
    getSettings: async () => state.settings,
  },
}));

import { couponService } from '../../src/services/coupon.service.js';

const activeCoupon = (values: Record<string, unknown> = {}) => ({
  code: 'SAVE10', discountType: 'PERCENTAGE', value: 10, minOrderAmount: 0,
  maxDiscountAmount: undefined, usageCount: 0, usageLimit: undefined, isActive: true,
  perCustomerLimit: 1, targetTier: 'ALL', appliesTo: 'ALL', applicableProductIds: [],
  targetPages: ['all'], cooldownHours: 24, showInHeader: false, showInExitIntent: false,
  autoApply: false, headerCtaLabel: 'Copy Code',
  startsAt: undefined, expiresAt: undefined, ...values,
});

describe('Supabase-backed coupon validation rules', () => {
  beforeEach(() => {
    state.coupon = activeCoupon();
    state.promotions = [];
    state.quote.mockReset();
    state.settings = {
      announcementText: 'Free plastic-free packaging',
      announcementLink: '/new-arrivals',
      isAnnouncementActive: true,
      announcementCouponCode: '',
      announcementStartsAt: null,
      announcementEndsAt: null,
      isWhatsappVerified: false,
      whatsappNumber: '',
    };
    state.failure = null;
  });

  it('forwards catalog lines and verified identity to the authoritative quote', async () => {
    const payload = { code: 'save10', items: [{ serialNumber: 'CU-001', quantity: 2 }] };
    const customerId = '11111111-1111-4111-8111-111111111111';
    state.quote.mockResolvedValue({ valid: true, code: 'SAVE10', discountInPaise: 2000, message: 'Applied' });
    await expect(couponService.validateCoupon(payload, customerId)).resolves.toMatchObject({ discountInPaise: 2000 });
    expect(state.quote).toHaveBeenCalledWith(payload, customerId);
  });

  it('passes an ineligible quote through with the authoritative reason', async () => {
    state.quote.mockResolvedValue({ valid: false, code: 'SAVE10', discountInPaise: 0, message: 'Usage limit reached' });
    const payload = { code: 'SAVE10', items: [{ serialNumber: 'CU-001', quantity: 1 }] };
    await expect(couponService.validateCoupon(payload)).resolves.toMatchObject({ valid: false, message: 'Usage limit reached' });
    expect(state.quote).toHaveBeenCalledWith(payload, undefined);
  });

  it('does not report validity when the quote RPC is unavailable', async () => {
    state.quote.mockRejectedValue(new Error('storage offline'));
    await expect(couponService.validateCoupon({ code: 'SAVE10', items: [{ serialNumber: 'CU-001', quantity: 1 }] }))
      .rejects.toThrow('storage offline');
  });

  it('never advertises customer-restricted, disabled, expired, or exhausted coupons in the announcement bar', async () => {
    state.promotions = [
      activeCoupon({
        code: 'SORRY250',
        assignedCustomerId: '11111111-1111-4111-8111-111111111111',
        assignedCustomerEmail: 'asha@example.com',
        showInHeader: true,
        showInExitIntent: true,
        autoApply: true,
        headerBannerText: 'Personal apology',
      }),
    ];
    state.settings.announcementCouponCode = 'EXPIRED10';
    state.coupon = activeCoupon({ code: 'EXPIRED10', expiresAt: '2020-01-01T00:00:00.000Z' });

    const storefront = await couponService.getStorefrontSettings();
    expect(storefront.header.code).toBeUndefined();
    expect(storefront.header.isActive).toBe(false);
    expect(storefront.exitOffer).toBeNull();
    expect(storefront.automaticCodes).toEqual([]);
  });

  it('advertises an active public coupon linked in announcement bar settings', async () => {
    state.settings.announcementText = 'Weekend Archive Sale — 15% off!';
    state.settings.announcementCouponCode = 'WEEKEND15';
    state.coupon = activeCoupon({ code: 'WEEKEND15', discountType: 'PERCENTAGE', value: 15 });

    const storefront = await couponService.getStorefrontSettings();
    expect(storefront.header).toMatchObject({
      text: 'Weekend Archive Sale — 15% off!',
      code: 'WEEKEND15',
      ctaLabel: 'Copy Code',
      isActive: true,
    });
  });
});
